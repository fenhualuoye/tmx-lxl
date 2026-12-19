from privacy import redact, load_terms
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent
PRIVATE = ROOT / '.private'
SOURCE = PRIVATE
ORIGINS = ('local','mock')


def encode(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(',', ':')).replace('<', r'\u003c')


def digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def atomic(path, content):
    if path.exists() and path.read_text(encoding='utf8') == content:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', encoding='utf8', delete=False) as tmp:
        tmp.write(content)
    try:
        for n in range(5):
            try:
                os.replace(tmp.name,path)
                break
            except PermissionError:
                if n==4:
                    raise
                time.sleep(.06)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def connect(path):
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA secure_delete=ON")
    if db.execute('pragma user_version').fetchone()[0] not in (0, 3):
        raise ValueError('不兼容的数据库版本')
    db.executescript((ROOT / 'schema.sql').read_text(encoding='utf8'))
    return db


def normalize(origin, raw, terms=None):
    if origin == 'mock':
        return dict(raw)
    if origin=='local' and raw.get('daily') in ('Codex','Copilot Chat'):
        q,a=(redact(raw[f],terms) for f in ('q','a'))
        return dict(key=raw['key'],stamp=raw['stamp'],app=raw['daily'],actor='本机授权',team='日常会话',
                    device='Windows',title=q[:54],label='日常会话',resource=raw['key'][:10].upper(),q=q,a=a)
    raise ValueError('unsupported source')


def write_session(db, origin, item, fingerprint):
    args = (origin,item['app'],item['key'],item.get('actor'),item.get('team'),item.get('device'),
            item['stamp'],item['title'],item.get('resource'),item.get('label'),int(origin=='mock'),fingerprint)
    sid = db.execute('''INSERT INTO sessions(origin,app,source_key,actor,team,device,stamp,title,
                       resource,label,evaluated,fingerprint) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''', args).lastrowid

    def event(key, kind, text, stamp=None, call=None, result=None, duration=None, tokens=None):
        return db.execute('''INSERT INTO events(session_id,event_key,turn_key,call_key,kind,occurred_at,
                          summary,result,duration_ms,tokens) VALUES(?,?,?,?,?,?,?,?,?,?)''',
                          (sid,key,'1',call,kind,stamp,text,result,duration,tokens)).lastrowid

    question = event('input','agent.input',item['q'],item['stamp'] if origin!='local' else None)
    if item.get('warning'):
        db.execute('INSERT INTO alerts VALUES(?,?,?,?)',
                   (question,item['rule'],item['stamp'],item['warning']))
    for i, (second,name,status,ms,summary) in enumerate(item.get('steps',[])):
        call = str(i+1)
        event('call-'+call,'tool.call',name,item['stamp']+':'+second,call)
        event('result-'+call,'tool.result',summary,None,call,status,ms)
    if item['a']:
        event('reply','llm.response',item['a'],tokens=item.get('tokens'))


def replay(db, origin, raw, terms=None):
    """One transaction per authoritative source. Replace only changed turns, remove superseded pending IDs."""
    if origin not in ORIGINS:
        raise ValueError('未知来源')
    data = [normalize(origin,r,terms) for r in raw]
    fingerprint = digest(data)
    with db:
        previous = db.execute('SELECT digest FROM checkpoints WHERE origin=?',(origin,)).fetchone()
        if previous and previous[0]==fingerprint:
            return False
        existing = {(r['app'],r['source_key']):r for r in
                    db.execute('SELECT * FROM sessions WHERE origin=?',(origin,))}
        for item in data:
            key = (item['app'],item['key'])
            old = existing.pop(key,None)
            mark = digest(item)
            if old:
                if old['fingerprint']==mark:
                    continue
                db.execute('DELETE FROM sessions WHERE id=?',(old['id'],))
            write_session(db, origin, item, mark)
        db.executemany('DELETE FROM sessions WHERE id=?',[(r['id'],) for r in existing.values()])
        actual = db.execute('SELECT COUNT(*) FROM audit_rows WHERE origin=?',(origin,)).fetchone()[0]
        if actual!=len(data):
            raise ValueError('来源对账失败')
        db.execute('INSERT OR REPLACE INTO checkpoints(origin,digest,total) VALUES(?,?,?)',
                   (origin,fingerprint,actual))
    return True


def records(db, origin):
    rows = []
    for row in db.execute('SELECT * FROM audit_rows WHERE origin=? ORDER BY stamp DESC,id DESC',(origin,)):
        item = dict(row)
        sid = item.pop('id')
        item['steps'] = [list(step) for step in db.execute('''
            SELECT c.occurred_at,c.summary,r.result,r.duration_ms,r.summary
            FROM events c JOIN events r ON c.session_id=r.session_id AND c.call_key=r.call_key
            WHERE c.session_id=? AND c.kind='tool.call' AND r.kind='tool.result' ORDER BY c.id''',(sid,))]
        rows.append(item)
    return rows

def publish(db, folder, state, cli_state='就绪'):
    groups = {kind: records(db,kind) for kind in ORIGINS}
    atomic(folder/'records.js', 'window.receive('+encode(groups)+');')
    atomic(folder/'pulse.js', 'window.pulse('+encode(dict(at=time.time(),state=state,cli=cli_state))+');')
    return {k:len(v) for k,v in groups.items()}


