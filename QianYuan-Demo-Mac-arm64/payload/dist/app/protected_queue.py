"""Only sealed blobs reach SQLite. One database per local installation."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import threading


class ProtectionError(Exception):
    pass


class KeychainUnavailable(ProtectionError):
    """No default login keychain for this desktop user."""


class CapacityError(Exception):
    pass


def dpapi(data, entropy, seal):
    import ctypes as c
    from ctypes import wintypes as wt

    class Blob(c.Structure):
        _fields_ = [("size", wt.DWORD), ("data", c.c_void_p)]

    buf, aad = c.create_string_buffer(data), c.create_string_buffer(entropy)
    source, binding = Blob(len(data), c.addressof(buf)), Blob(len(entropy), c.addressof(aad))
    target = Blob()
    fn = c.windll.crypt32.CryptProtectData if seal else c.windll.crypt32.CryptUnprotectData
    if not fn(c.byref(source), None, c.byref(binding), None, None, 1, c.byref(target)):
        raise ProtectionError()
    try:
        return c.string_at(target.data, target.size)
    finally:
        c.windll.kernel32.LocalFree(c.c_void_p(target.data))


class NativeBox:
    def __init__(self, directory, helper=None, testing=False):
        self.account = ("test-" if testing else "") + hashlib.sha256(
            os.fsencode(str(directory.resolve()))).hexdigest()
        self.helper = helper or Path(__file__).with_name("qy-protect")

    def crypt(self, purpose, data, seal):
        try:
            if sys.platform == "win32":
                return dpapi(data, ("qy-v1/" + self.account + "/" + purpose).encode(), seal)
            if sys.platform == "darwin":
                # macOS resolves the default keychain relative to the caller's home.
                # The portal has an isolated profile. Let Security.framework resolve
                # the user via the current uid for this child only.
                native_env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"}
                if seal and purpose == "preflight":
                    probe = subprocess.run(
                        ["/usr/bin/security", "default-keychain", "-d", "user"],
                        stdin=subprocess.DEVNULL, capture_output=True, timeout=4, env=native_env)
                    if probe.returncode or not probe.stdout.strip():
                        raise KeychainUnavailable()
                proc = subprocess.run([self.helper, "seal" if seal else "open", self.account, purpose],
                                      input=data, capture_output=True, timeout=12, env=native_env)
                if proc.returncode == 0 and proc.stdout:
                    return proc.stdout
        except (OSError, subprocess.SubprocessError) as exc:
            raise ProtectionError() from exc
        raise ProtectionError()


class Outbox:
    LIMIT = 4096
    BYTES = 32 * 1024 * 1024

    def __init__(self, folder, box=None):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        file = folder / "pending.sqlite"
        if folder.is_symlink() or file.is_symlink():
            raise ProtectionError()
        self.box = box or NativeBox(folder)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(file, check_same_thread=False, timeout=4)
        if os.name != "nt":
            file.chmod(0o600)
        self.db.executescript("""
            PRAGMA synchronous=FULL;
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY CHECK(id=1), sealed BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS queue (seq INTEGER PRIMARY KEY, nonce TEXT UNIQUE, sealed BLOB NOT NULL,
                  n INTEGER NOT NULL, pos INTEGER DEFAULT 0, attempted INTEGER DEFAULT 0);
        """)
        self.grant = None

    def encode(self, scope, obj):
        return self.box.crypt(scope, json.dumps(obj, ensure_ascii=False, allow_nan=False).encode(), True)

    def decode(self, scope, blob):
        return json.loads(self.box.crypt(scope, blob, False))

    def restore(self):
        with self.lock:
            row = self.db.execute("SELECT sealed FROM identity WHERE id=1").fetchone()
            if row is None:
                if self.size():
                    raise ProtectionError()
                return None
            stored = self.decode("grant", row[0])
            self.grant = stored["device"]["deviceId"]
            return stored

    def save(self, data):
        with self.lock, self.db:
            if self.size():
                raise ProtectionError()
            self.db.execute("INSERT OR REPLACE INTO identity VALUES(1,?)", (self.encode("grant", data),))
            self.grant = data["device"]["deviceId"]

    def clear(self):
        with self.lock, self.db:
            self.db.execute("DELETE FROM queue")
            self.db.execute("DELETE FROM identity")
            self.grant = None

    def size(self):
        with self.lock:
            return self.db.execute("SELECT COALESCE(SUM(n-pos),0) FROM queue").fetchone()[0]

    def reserved(self):
        with self.lock:
            return bool(self.db.execute("SELECT 1 FROM queue WHERE nonce LIKE 'hold-%' LIMIT 1").fetchone())

    def put(self, batch, *, reserve=False):
        # A bounded final slot holds the already-authorized batch that crossed
        # the normal limit. Reuse FIFO, authenticated encryption and receipts.
        nonce = ("hold-" if reserve else "") + secrets.token_hex(16)
        sealed = self.encode(self.grant + "/" + nonce, batch)
        with self.lock, self.db:
            used = self.db.execute("SELECT COALESCE(SUM(length(sealed)),0) FROM queue").fetchone()[0]
            if self.reserved():
                raise CapacityError()
            if reserve:
                if len(batch) > 2049 or len(sealed) > 4 * 1024 * 1024:
                    raise CapacityError()
            elif self.size() + len(batch) > self.LIMIT or used + len(sealed) > self.BYTES:
                raise CapacityError()
            self.db.execute("INSERT INTO queue(nonce,sealed,n) VALUES(?,?,?)", (nonce, sealed, len(batch)))

    def first(self):
        with self.lock:
            row = self.db.execute("SELECT nonce,sealed,pos,attempted,n FROM queue ORDER BY seq LIMIT 1").fetchone()
        if row:
            nonce, data, pos, attempted, n = row
            batch = self.decode(self.grant + "/" + nonce, data)
            if len(batch) != n or not 0 <= pos < n:
                raise ProtectionError()
            return nonce, batch, pos, attempted

    def mark(self, nonce, pos, done):
        with self.lock, self.db:
            if done:
                sql = "UPDATE queue SET attempted=0, pos=pos+1 WHERE nonce=? AND pos=?"
            else:
                sql = "UPDATE queue SET attempted=1 WHERE nonce=? AND pos=?"
            if self.db.execute(sql, (nonce, pos)).rowcount != 1:
                raise ProtectionError()
            if done:
                self.db.execute("DELETE FROM queue WHERE nonce=? AND pos=n", (nonce,))

    def close(self):
        with self.lock:
            self.db.close()
