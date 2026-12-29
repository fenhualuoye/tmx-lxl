"""One explicitly selected, current user's WorkBuddy JSON or JSONL task."""
import json
import os
from pathlib import Path
import re
from codex_reader import allowed_file, digest, now, plain_dir, valid

LIMIT = 4 * 1024 * 1024


def task_dir():
    if os.name == "nt":
        home = Path.home()
    else:
        import pwd
        home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    return home / "QianYuan" / "WorkBuddy"


def check_id(key):
    if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9._:-]{1,256}", key):
        raise ValueError()
    return key


def rows_from(raw):
    if len(raw) > LIMIT:
        raise ValueError()
    if not raw.strip():
        return []
    text = raw.decode("utf-8-sig")
    try:
        rows = json.loads(text)
        if isinstance(rows, dict):
            rows = [rows]
    except json.JSONDecodeError:
        rows = [json.loads(line) for line in text.splitlines() if line.strip()]
    if not isinstance(rows, list):
        raise ValueError()
    return rows


def parse(raw, pending=None):
    rows = rows_from(raw)
    result, known = [], {}
    session = current = None
    for row in rows:
        if row.get("type") != "message":
            continue
        meta = row.get("providerData") or {}
        cancelled = row.get("role") == "assistant" and row.get("status") == "incomplete"
        if meta.get("isCompactInternal") or meta.get("agent") == "compact" or (meta.get("skipRun") and not cancelled):
            continue
        sid, key, at = check_id(row.get("sessionId")), check_id(row.get("id")), row.get("timestamp")
        if session not in (None, sid) or type(at) is not int or at <= 0:
            raise ValueError()
        session = sid
        if key in known:
            if known[key] != row:
                raise ValueError()
            continue
        known[key] = row
        parts = row.get("content", [])
        if row.get("role") == "user":
            found = [v["text"][12:-13] for v in parts if v.get("type") == "input_text"
                     and isinstance(v.get("text"), str) and v["text"].startswith("<user_query>")
                     and v["text"].endswith("</user_query>")]
            if current or len(found) != 1 or not valid(found[0]):
                raise ValueError()
            current = (key, at, found[0])
        elif row.get("role") == "assistant":
            if cancelled:
                current = None
                continue
            if row.get("status") != "completed":
                continue
            if not current or at < current[1]:
                raise ValueError()
            answer = "\n".join(v["text"] for v in parts if v.get("type") == "output_text")
            if not valid(answer):
                raise ValueError()
            result.append((*current, answer))
            current = None
    if pending is not None and current:
        pending.append(current[:2])
    return session, result


class BuddyReader:
    def __init__(self, folder, name):
        if not re.fullmatch(r"[\w -][\w .-]{0,95}\.jsonl?", name, re.I):
            raise ValueError()
        self.folder = folder
        self.file = folder/name
        self.identity = self.modified = self.sid = None
        self.errors = 0
        self.pending_since = None
        self.seen = {}
        self.since = 0
        raw = self.read()
        self.sid, _ = parse(raw)
        # Include every user id, even questions pending at authorization time.
        self.baseline = {r.get("id") for r in rows_from(raw) if r.get("role") == "user"}
        self.since = now()

    def read(self):
        if not plain_dir(self.folder) or not plain_dir(self.folder.parent):
            raise ValueError()
        st = self.file.lstat()
        ident = (st.st_dev, st.st_ino)
        if not allowed_file(st) or self.identity not in (None, ident) or st.st_size > LIMIT:
            raise ValueError()
        version = (st.st_size, st.st_mtime_ns)
        if version == self.modified:
            return None
        with os.fdopen(os.open(self.file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) |
                               getattr(os, "O_BINARY", 0)), "rb") as f:
            fresh = os.fstat(f.fileno())
            if not allowed_file(fresh) or ident != (fresh.st_dev, fresh.st_ino):
                raise ValueError()
            raw = f.read(LIMIT + 1)
        self.identity, self.modified = ident, version
        return raw

    def active(self):
        return self.pending_since is not None and 0 <= now()-self.pending_since <= 120000

    def batches(self, stopped):
        if stopped():
            return
        data = self.read()
        if data is None:
            return
        try:
            self.pending_since = None
            pending = []
            sid, turns = parse(data, pending)
        except (UnicodeDecodeError, json.JSONDecodeError):
            # In-progress writes must never produce partial pairs.
            self.errors += 1
            return
        if self.sid and sid != self.sid:
            raise ValueError()
        if sid is None:
            return
        self.sid = sid
        if pending and pending[0][0] not in self.baseline and pending[0][1] >= self.since:
            self.pending_since = pending[0][1]
        session = digest("workbuddy/" + sid)
        staged = []
        for key, at, q, a in turns:
            if key in self.baseline or at < self.since or at > now() + 300000:
                continue
            signature = digest(json.dumps([at, q, a]))
            if key in self.seen:
                if self.seen[key] != signature:
                    raise ValueError()
                continue
            turn = digest(session + "/" + key)
            staged.append((key, signature, dict(recordId=digest(session + "/" + turn), revision=1,
                sessionId=session, turnId=turn, occurredAt=at, source="workbuddy", state="complete",
                question=q, answer=a, risks=[], tokens=None, model=None, tool=None, ok=None, durationMs=None)))
        for key, signature, parent in staged:
            if stopped():
                return
            self.seen[key] = signature
            yield [parent]
