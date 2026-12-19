"""Session-only permissions. No raw prompt, file cursor or grant is persisted."""
import sys, os, json, re, time, stat, sqlite3, hashlib, select, datetime, contextlib
from pathlib import Path
HERE=Path(__file__).resolve().parent
if __name__=='__main__':
    sys.path.insert(0,str(HERE))
from semantic import sanitize_pair
from privacy import load_terms

ROOT=HERE
APPS=('Codex','Copilot Chat')
def key(*fields):
    return hashlib.sha256(json.dumps(fields,ensure_ascii=False).encode()).hexdigest()[:24]

def retain(root,source,uid,q,a,mode,active):
    if source not in APPS or mode not in ('metadata','masked') or not active():
        return
    if not re.fullmatch('[0-9a-f]{24}',uid) or not q.strip() or not a.strip():
        return
    folder=root/'.private'
    target=folder/'daily.sqlite'
    if any(x.is_symlink() or (x.exists() and not safe_path(x)) for x in (folder,target)):
        raise ValueError('path')
    strict=mode=='metadata' or (root/'仅存元数据.enabled').exists()
    q,a=sanitize_pair(q,a,load_terms(root/'本地敏感词.txt'),strict)
    if not active():
        return
    folder.mkdir(mode=0o700,exist_ok=True)
    with contextlib.closing(sqlite3.connect(target,timeout=2)) as db:
        db.execute('PRAGMA temp_store=MEMORY')
        db.execute('PRAGMA secure_delete=ON')
        with db:
            db.execute('CREATE TABLE IF NOT EXISTS daily(id TEXT PRIMARY KEY,app TEXT,stamp TEXT,q TEXT,a TEXT)')
            if not active():
                return
            db.execute("INSERT OR IGNORE INTO daily VALUES(?,?,datetime('now','localtime'),?,?)",(uid,source,q,a))
            if not active():
                db.rollback()

def read_rows(folder):
    target=folder/'daily.sqlite'
    if not target.exists():
        return []
    if target.is_symlink():
        raise ValueError('path')
    with contextlib.closing(sqlite3.connect(target.resolve().as_uri()+'?mode=ro',uri=True)) as db:
        return [dict(key=k,daily=app,stamp=t,q=q,a=a) for k,app,t,q,a in db.execute('SELECT * FROM daily') if app in APPS and re.fullmatch('[a-f0-9]{24}',k)]

def seconds(raw):
    if not isinstance(raw,str):
        return 0
    dt=datetime.datetime.fromisoformat(raw.replace('Z','+00:00'))
    return dt.timestamp() if dt.tzinfo else 0

def same_project(a,b):
    if not isinstance(a,str) or not a:
        return False
    def canonical(x):
        if os.name=='nt':
            x=x.removeprefix('\\\\?\\')
        return os.path.normcase(os.path.normpath(x))
    return canonical(a)==canonical(b)

def safe_path(p):
    if not p.is_absolute() or p.resolve()!=p:
        return False
    for part in (p,*p.parents):
        st=part.lstat()
        if stat.S_ISLNK(st.st_mode) or getattr(st,'st_file_attributes',0)&0x400:
            return False
    return True

class Desktop:
    def __init__(self,base,project,since):
        self.base=base
        if not safe_path(base) or not base.is_dir():
            raise ValueError('invalid session directory')
        self.all_projects=project=='*'
        self.project=None if self.all_projects else str(Path(project).resolve(strict=True))
        if not self.all_projects and (not Path(self.project).is_dir() or Path(self.project) in (Path(self.project).parent,Path.home())):
            raise ValueError('invalid project')
        self.since=since
        self.offset={}
        self.turns={}
        self.meta={}
        for p,st in self.files():
            self.offset[p]=(st.st_ino,st.st_size)
    def files(self):
        if not self.base.is_dir() or not safe_path(self.base):
            raise ValueError("invalid log directory")
        for p in self.base.glob('????/??/??/rollout-*.jsonl'):
            try:
                st=p.lstat()
                if stat.S_ISREG(st.st_mode) and (os.name=='nt' or st.st_uid==os.getuid()) and st.st_nlink==1 and safe_path(p) and st.st_mtime>=self.since-172800:
                    yield p,st
            except OSError:
                continue
    def consume(self,p,d):
        e=d.get('payload') or {}
        typ=e.get('type')
        if d.get('type')=='event_msg':
            if typ=='task_started':
                self.turns.pop(p,None)
                if seconds(d.get('timestamp'))>=self.since and e.get('turn_id') and float(e.get('started_at',self.since))>=int(self.since):
                    self.turns[p]=[e['turn_id'],[]]
            elif typ in ('turn_aborted','task_failed'):
                self.turns.pop(p,None)
            elif typ=='task_complete':
                task=self.turns.pop(p,None)
                answer=e.get('last_agent_message')
                if task and e.get('turn_id')==task[0] and task[1] and isinstance(answer,str) and answer.strip():
                    return key('Codex',self.meta[p],task[0]),'\n'.join(task[1]),answer
        elif d.get('type')=='turn_context' and not self.all_projects and e.get('cwd') and not same_project(e.get('cwd'),self.project):
            self.turns.pop(p,None)
        elif p in self.turns and d.get('type')=='response_item' and typ=='message' and e.get('role')=='user':
            fields=[i.get('text','') for i in e.get('content',[]) if i.get('type')=='input_text']
            for s in fields:
                if s.strip() and not s.lstrip().startswith(('<environment_context>','<permissions instructions>','<turn_aborted>','<skill>','<app-context>','# AGENTS.md','<local-command')):
                    self.turns[p][1].append(s)
    def poll(self):
        for p,st in self.files():
            old=self.offset.get(p)
            if old==(st.st_ino,st.st_size):
                continue
            if old and (old[0]!=st.st_ino or old[1]>st.st_size):
                self.meta.pop(p,None)
                self.turns.pop(p,None)
                self.offset[p]=(st.st_ino,st.st_size)
                continue
            try:
                with os.fdopen(os.open(p,os.O_RDONLY|getattr(os,'O_BINARY',0)|getattr(os,'O_NOFOLLOW',0)),'rb') as f:
                    if not os.path.samestat(os.fstat(f.fileno()),st) or not safe_path(p):
                        continue
                    if p not in self.meta:
                        header=f.readline(8*1024*1024)
                        if not header.endswith(b'\n'):
                            continue
                        d=json.loads(header)
                        e=d['payload']
                        ok=(d['type']=='session_meta' and e.get('originator')=='Codex Desktop'
                            and e.get('source')=='vscode' and (self.all_projects or same_project(e.get('cwd'),self.project)))
                        self.meta[p]=e.get('id') if ok else None
                    if not self.meta[p]:
                        self.offset[p]=(st.st_ino,st.st_size)
                        continue
                    if old:
                        f.seek(old[1])
                    while f.tell()<st.st_size:
                        pos=f.tell()
                        line=f.readline(8*1024*1024)
                        if not line.endswith(b'\n'):
                            if len(line)>=8*1024*1024:
                                self.turns.pop(p,None)
                                self.offset[p]=(st.st_ino,st.st_size)
                            else:
                                self.offset[p]=(st.st_ino,pos)
                            break
                        self.offset[p]=(st.st_ino,f.tell())
                        try:
                            result=self.consume(p,json.loads(line))
                        except (ValueError,TypeError,AttributeError,KeyError):
                            self.turns.pop(p,None)
                            continue
                        if result:
                            yield result
            except (FileNotFoundError,PermissionError,ValueError,TypeError,AttributeError,KeyError):
                self.turns.pop(p,None)

