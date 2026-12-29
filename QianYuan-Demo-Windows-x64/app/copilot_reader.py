"""Read only newly committed, already filtered pairs from the authorized Mac pilot."""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time

from codex_reader import digest, now

MAC = 'microsoft-copilot-mac'
BOTH = 'codex+' + MAC
_ALLOWED = {'双端采集中','Copilot 采集中','Codex 开启 · 等待绑定对话','等待绑定对话',
            'Codex 开启 · 等待对话','等待打开对话'}
_BUSY = {'generating','settling'}


def checked(path, directory=False):
    info = path.lstat()
    if (info.st_uid != os.getuid() or info.st_mode & 0o022 or
            (not stat.S_ISDIR(info.st_mode) if directory else
             not stat.S_ISREG(info.st_mode) or info.st_nlink != 1)):
        raise ValueError('unsafe pilot file')
    return info


def small(path):
    if checked(path).st_size > 4096:
        raise ValueError()
    return path.read_text(encoding='utf-8').strip()


def pilot_directory(store):
    # The browser cannot choose the database, SQL or a filesystem path.
    if sys.platform != 'darwin':
        return None
    import pwd
    home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
    cfg = store / 'pilot-location.txt'
    try:
        root = Path(small(cfg)) if cfg.exists() else home/'QianYuan'/'审计中心3'
        if not root.is_absolute() or not root.resolve().is_relative_to(home) or root.resolve()!=root:
            return None
        return root/'.private'
    except (OSError, ValueError, RuntimeError):
        return None


def signal(folder):
    if not folder:
        raise ValueError()
    checked(folder, True)
    if (folder/'stop.request').exists():
        raise ValueError()
    main = json.loads(small(folder/'collector.json'))
    raw = small(folder/'copilot.js')
    prefix = 'window.copilotStatus('
    if not raw.startswith(prefix) or not raw.endswith(');'):
        raise ValueError()
    pulse = json.loads(raw[len(prefix):-2])
    for entry in (main,pulse):
        if not isinstance(entry,dict) or type(entry.get('at')) not in (int,float) or not -2 <= time.time()-entry['at'] <= 15:
            raise ValueError()
    if main.get('state') not in _ALLOWED or pulse.get('state') not in _BUSY | {'baseline','saved','unconfirmed','waiting'}:
        raise ValueError()
    return pulse['state']


class PilotReader:
    def __init__(self, folder, primary=None):
        self.folder, self.primary = folder, primary
        self.since = now()
        self.bad = 0
        self.identity = self.cursor = None
        self.status = 'offline'
        self.block = False
        self.poll(True)

    @property
    def errors(self):
        return self.bad + getattr(self.primary,'errors',0)

    @property
    def issues(self):
        return getattr(self.primary,'issues',{})

    def poll(self, initial=False):
        state = signal(self.folder)
        file = self.folder/'daily.sqlite'
        info = checked(file)
        identity = (info.st_dev,info.st_ino)
        if self.identity and self.identity != identity:
            raise ValueError()
        with closing(sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=.35)) as db:
            db.execute('PRAGMA query_only=ON')
            db.execute('PRAGMA trusted_schema=OFF')
            db.execute('BEGIN')
            if db.execute("SELECT type FROM sqlite_master WHERE name='daily'").fetchone()!=('table',):
                raise ValueError()
            end = db.execute("SELECT COALESCE(MAX(rowid),0) FROM daily").fetchone()[0]
            if self.cursor is not None and end < self.cursor:
                raise ValueError()
            if initial or self.block:
                # Do not forward a reply already in flight when the user opted in.
                self.block = state in _BUSY
                self.identity, self.cursor = identity,end
                self.status = 'baseline' if self.block else state
                return []
            rows = db.execute("""SELECT rowid,id,stamp,q,a FROM daily
                    WHERE rowid>? AND app='Copilot Chat' ORDER BY rowid LIMIT 20""",(self.cursor,)).fetchall()
        self.status=signal(self.folder)
        if len(rows)<20:
            self.cursor=end
        else:
            self.cursor=rows[-1][0]
        return rows

    def batches(self, stopped):
        if self.primary:
            yield from self.primary.batches(stopped)
        if stopped() or self.status=='offline':
            return
        try:
            rows=self.poll()
        except sqlite3.OperationalError as exc:
            if getattr(exc,'sqlite_errorcode',None) in (sqlite3.SQLITE_BUSY,sqlite3.SQLITE_LOCKED):
                return
            self.status='offline'
            return
        except (OSError, ValueError, TypeError, sqlite3.Error):
            self.status='offline'
            return
        for _,uid,stamp,q,a in rows:
            if stopped():
                return
            try:
                signal(self.folder)
                if not isinstance(uid,str) or not re.fullmatch('[0-9a-f]{24}',uid):
                    raise ValueError()
                if not all(isinstance(v,str) and v.strip() and len(v.encode('utf-16-le'))<=131072 for v in (q,a)):
                    raise ValueError()
                if (self.folder.parent/'仅存元数据.enabled').exists() or '[正文未保存]' in (q,a):
                    self.status='metadata'
                    continue
                if not isinstance(stamp,str):
                    raise ValueError()
                at=max(self.since,int(time.mktime(time.strptime(stamp,'%Y-%m-%d %H:%M:%S')))*1000)
                if at>now()+300000:
                    raise ValueError()
            except (ValueError, TypeError, OSError, OverflowError):
                self.bad+=1
                continue
            # Pilot exposes a per-pair ID, not a reliable thread ID. Never merge conversations.
            key=digest(MAC+'/'+uid)
            yield [dict(recordId=key,revision=1,sessionId=digest('session/'+key),turnId=digest('turn/'+key),
                        occurredAt=at,source=MAC,state='complete',question=q,answer=a,risks=[],
                        tokens=None,model=None,tool=None,ok=None,durationMs=None)]

    def active(self):
        pilot=self.status in _BUSY
        if not self.primary:
            return pilot
        return (bool(self.primary.active()),pilot)
