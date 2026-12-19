"""Local browser host. The browser supplies its own extension origin."""
import sys,os,struct,time,json,uuid,re
from pathlib import Path
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import daily

def receive(stream):
    header=stream.read(4)
    if not header:return None
    n,=struct.unpack('<I',header)
    if n>850000 or n<2:raise ValueError()
    payload=stream.read(n)
    if len(payload)!=n:raise ValueError()
    return json.loads(payload.decode('utf-8'))

def send(stream,kind):
    b=json.dumps(dict(type=kind)).encode('ascii')
    stream.write(struct.pack('<I',len(b))+b)
    stream.flush()

def session(home):
    p=home/'.private'/'browser.json'
    if not daily.safe_path(p):raise ValueError()
    d=json.loads(p.read_text(encoding='utf8'))
    if abs(time.time()-d['at'])>9 or not d['run']:raise ValueError()
    return d['run']

def serve(home,source,dest):
    grant=receive(source)
    if not grant or grant.get('type')!='start' or grant.get('mode') not in ('metadata','masked'):raise ValueError()
    token=session(home)
    def live():
        try:return token==session(home)
        except Exception:return False
    send(dest,'ready')
    while True:
        item=receive(source)
        if item is None:return
        if not live():raise ValueError()
        if item.get('type')=='ping':
            send(dest,'pong')
            continue
        if item.get('type')!='pair':raise ValueError()
        q,a=item['q'],item['a']
        if not all(isinstance(v,str) and v.strip() for v in (q,a)):raise ValueError()
        uid=uuid.UUID(item['id']).hex[:24]
        daily.retain(home,'Copilot Chat',uid,q,a,grant['mode'],live)
        if not live():raise ValueError()
        send(dest,'saved')

if __name__=='__main__':
    import msvcrt
    msvcrt.setmode(sys.stdin.fileno(),os.O_BINARY)
    msvcrt.setmode(sys.stdout.fileno(),os.O_BINARY)
    output=sys.stdout.buffer
    sys.stdout=sys.stderr
    try:
        origin=sys.argv[1]
        if not re.fullmatch(r'chrome-extension://[a-p]{32}/',origin):raise ValueError()
        config=json.loads((ROOT/'host.json').read_text(encoding='utf8'))
        if origin not in config['allowed_origins']:raise ValueError()
        serve(Path(os.environ['LOCALAPPDATA'])/'AuditCenterWin52',sys.stdin.buffer,output)
    except Exception:
        try:send(output,'error')
        except Exception:pass
