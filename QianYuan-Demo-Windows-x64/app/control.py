"""Offline single-user Windows launcher. No external package manager."""
import os,sys,time,subprocess as sp,secrets,socket,json,ctypes,ctypes.wintypes as wt
from pathlib import Path
from urllib.request import build_opener,ProxyHandler
from getpass import getpass
import msvcrt
ROOT=Path(__file__).resolve().parents[1]
os.chdir(ROOT)
ROOTSTR=str(ROOT)
DB,CACHE,API,WEB=13316,16389,18787,18788
HOST='127.0.0.1'
DATA=ROOT/'state'
DATA.mkdir(exist_ok=True)
JAVA=ROOT/'java/bin/java.exe'
MYSQL=ROOT/'mysql/bin/mysql.exe'
DAEMON=ROOT/'mysql/bin/mysqld.exe'
REDIS=ROOT/'redis/redis-server.exe'
PORTAL=ROOT/'app/portal.py'
PY=Path(sys.executable)
PROGS={'mysql':DAEMON,'redis':REDIS,'api':JAVA,'site':PY}
PORTS={'mysql':DB,'redis':CACHE,'api':API,'site':WEB}
WEBURL=f'http://{HOST}:{WEB}'
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('QY_','SPRING_','MYSQL_','REDIS_','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','PYTHON'))}
env['PATH']=str(ROOT/'java/bin')+';'+str(ROOT/'mysql/bin')+';'+os.environ['SystemRoot']+'\\System32;'+os.environ['SystemRoot']+';'+os.environ['SystemRoot']+'\\System32\\WindowsPowerShell\\v1.0'
def atomic(path,data):
    tmp=path.with_suffix('.writing')
    tmp.write_bytes(data);tmp.replace(path)
class Blob(ctypes.Structure):
    _fields_=[('size',wt.DWORD),('data',ctypes.c_void_p)]
def protect(data,seal):
    buf=ctypes.create_string_buffer(data)
    a,b=Blob(len(data),ctypes.addressof(buf)),Blob()
    fn=ctypes.windll.crypt32.CryptProtectData if seal else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(a),None,None,None,None,1,ctypes.byref(b)):
        raise RuntimeError('请使用首次初始化时的 Windows 账号。')
    try:return ctypes.string_at(b.data,b.size)
    finally:ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(b.data))
def settings():
    f=DATA/'settings.dpapi'
    if not f.exists():
        if (DATA/'db').exists():raise RuntimeError('缺少原配置，请恢复 state 备份。')
        obj={key:secrets.token_hex(24) for key in ['db','root','cache','jwt']}
        obj['admin']='Qy7!'+secrets.token_hex(7)
        atomic(f,protect(json.dumps(obj).encode(),True))
    return json.loads(protect(f.read_bytes(),False))
def run(cmd,stdin=b'',extra=None,timeout=100):
    r=sp.run(list(map(str,cmd)),input=stdin,stdout=sp.PIPE,stderr=sp.PIPE,env={**env,**(extra or {})},timeout=timeout,creationflags=sp.CREATE_NO_WINDOW)
    if r.returncode: raise RuntimeError(Path(cmd[0]).name+' 启动或初始化失败，返回码 '+str(r.returncode)+'。请查看 state 下的日志。')
    return r.stdout
def online(port):
    try:
        with socket.create_connection((HOST,port),.6):return True
    except OSError:return False
def owner(name):
    pidfile=DATA/(name+'.pid.json')
    if not pidfile.exists():return None
    obj=json.loads(pidfile.read_text())
    api=ctypes.windll.kernel32
    api.OpenProcess.restype=wt.HANDLE
    handle=api.OpenProcess(0x1000,False,obj['pid'])
    if not handle:return None
    try:
        path=ctypes.create_unicode_buffer(32768);size=wt.DWORD(len(path))
        if not api.QueryFullProcessImageNameW(wt.HANDLE(handle),0,path,ctypes.byref(size)):return None
        if Path(path.value).resolve()!=PROGS[name].resolve():return None
        times=[wt.FILETIME() for i in range(4)]
        if not api.GetProcessTimes(wt.HANDLE(handle),*[ctypes.byref(x) for x in times]):return None
        stamp=(times[0].dwHighDateTime<<32)+times[0].dwLowDateTime
        if 'stamp' not in obj:
            obj['stamp']=stamp;atomic(pidfile,json.dumps(obj).encode())
        return obj['pid'] if obj['stamp']==stamp else None
    finally:api.CloseHandle(wt.HANDLE(handle))
def launch(name,args,extra=None,folder=DATA):
    log=DATA/(name+'.log')
    with log.open('ab') as out:
        proc=sp.Popen([str(PROGS[name]),*map(str,args)],cwd=folder,stdin=sp.DEVNULL,stdout=out,stderr=out,creationflags=sp.CREATE_NO_WINDOW,env={**env,**(extra or {})})
    atomic(DATA/(name+'.pid.json'),json.dumps({'pid':proc.pid}).encode())
    owner(name)
    for _ in range(390):
        if proc.poll() is not None:raise RuntimeError(name+' 已退出，请查看 '+str(log))
        if online(PORTS[name]):return
        time.sleep(.3)
    raise RuntimeError(name+' 启动超时')
def sql(s,query):
    return run([MYSQL,'--no-defaults','--protocol=TCP','--host=127.0.0.1','--port='+str(DB),'--user=root','--default-character-set=utf8mb4','--ssl-mode=REQUIRED','--batch','--skip-column-names'],query.encode('utf-8'),{'MYSQL_PWD':s['root']})
def mysql(s):
    db=DATA/'db'
    args=['--no-defaults','--basedir='+str(ROOT/'mysql'),'--datadir='+str(db),'--port='+str(DB),'--bind-address=127.0.0.1','--mysqlx=OFF','--skip-log-bin','--innodb-buffer-pool-size=64M','--performance-schema=OFF','--max-connections=50','--secure-file-priv=NULL','--log-error='+str(DATA/'database.log')]
    first=not (DATA/'ready').exists()
    if not db.exists():
        print('首次创建本机专用数据库…',flush=True)
        run([DAEMON,*args,'--initialize-insecure'],timeout=180)
    init=DATA/'bootstrap.sql'
    if first:
        init.write_text("ALTER USER 'root'@'localhost' IDENTIFIED BY '"+s['root']+"';\n",encoding='ascii')
        args.append('--init-file='+str(init))
    try:launch('mysql',args)
    finally:
        if init.exists():init.unlink()
    if first:
        print('导入空库结构及权限…',flush=True)
        digest=run([JAVA,'-cp',str(ROOT/'app')+';'+str(ROOT/'app/spring-security-crypto.jar'),'HashAdmin'],(s['admin']+'\n').encode()).decode().strip()
        assert len(digest)==60 and digest.startswith('$2')
        schema='CREATE DATABASE IF NOT EXISTS qy_offline CHARACTER SET utf8mb4;\nUSE qy_offline;\n'
        for file in ['ry_20261117.sql','quartz.sql','qianyuan.sql','qianyuan-menu.sql','qianyuan-dept-brand.sql']:
            schema+=(ROOT/'sql'/file).read_text(encoding='utf-8-sig')+'\n'
        schema+="""
UPDATE sys_user SET password='%s',user_name='qyadmin',nick_name='乾元管理员',email='',phonenumber='',pwd_update_date=NOW() WHERE user_id=1;
UPDATE sys_user SET status='1',user_name='qy_sample',nick_name='停用示例',email='',phonenumber='' WHERE user_id=2;
UPDATE sys_dept SET leader='',phone='',email='';
DELETE FROM sys_notice;
UPDATE sys_config SET config_value='%s' WHERE config_key='sys.user.initPassword';
CREATE USER IF NOT EXISTS 'qy_app'@'127.0.0.1' IDENTIFIED BY '%s';
GRANT SELECT,INSERT,UPDATE,DELETE ON qy_offline.* TO 'qy_app'@'127.0.0.1';
"""%(digest,secrets.token_hex(9),s['db'])
        sql(s,schema)
        if sql(s,"SELECT COUNT(*) FROM qy_offline.sys_user WHERE user_name='qyadmin';").strip()!=b'1':raise RuntimeError('账号初始化未完成')
        atomic(DATA/'ready',b'1')
def status():
    ok=True
    for name,port in PORTS.items():
        healthy=bool(owner(name)) and online(port)
        print(name,port,'运行中' if healthy else '未启动或端口由其他程序使用')
        ok=ok and healthy
    if ok:
        opener=build_opener(ProxyHandler({}))
        with opener.open(WEBURL+'/prod-api/captchaImage',timeout=7) as response:
            info=json.load(response)
            ok=info.get('code')==200 and info.get('captchaEnabled') and len(info.get('img',''))>70
        with opener.open(WEBURL+'/login',timeout=7) as response:
            ok=ok and b'id="app"' in response.read()
        ok=ok and b'Work redaction ready (TMX).' in (DATA/'api.log').read_bytes()
    return ok
def stop():
    s=settings() if (DATA/'settings.dpapi').exists() else None
    for name in ('site','api','redis','mysql'):
        pid=owner(name)
        if not pid:continue
        print('停止',name,flush=True)
        if name=='mysql':
            run([ROOT/'mysql/bin/mysqladmin.exe','--no-defaults','-h',HOST,'-P',str(DB),'-u','root','--ssl-mode=REQUIRED','shutdown'],extra={'MYSQL_PWD':s['root']})
        elif name=='redis':
            run([ROOT/'redis/redis-cli.exe','-h',HOST,'-p',str(CACHE),'shutdown','nosave'],extra={'REDISCLI_AUTH':s['cache']})
        else:
            if owner(name)==pid:os.kill(pid,15)
        for _ in range(100):
            if not owner(name):break
            time.sleep(.15)
        if owner(name):raise RuntimeError('进程仍在运行 '+name)
def start():
    if all(owner(k) for k in PORTS) and status():return
    for name,port in PORTS.items():
        if online(port) or owner(name):raise RuntimeError('端口或实例已占用 '+str(port)+'，请先检查原有程序。')
    s=settings()
    try:
        mysql(s)
        print('启动缓存和脱敏服务…',flush=True)
        launch('redis',['--bind',HOST,'--protected-mode','yes','--port',CACHE,'--appendonly','no','--save','','--requirepass',s['cache']])
        api_env=dict(QY_DB_URL=f'jdbc:mysql://127.0.0.1:{DB}/qy_offline?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia%2FShanghai&sslMode=REQUIRED',QY_DB_USER='qy_app',QY_DB_PASSWORD=s['db'],QY_REDIS_HOST=HOST,QY_REDIS_PORT=str(CACHE),QY_REDIS_PASSWORD=s['cache'],QY_TMX_ROOT=ROOTSTR,QY_LOG_DIR=str(DATA/'logs'),QY_UPLOAD=str(DATA/'uploads'),QY_JWT_SECRET=s['jwt'],QY_BIND=HOST,QY_PORT=str(API))
        launch('api',['-Xms96m','-Xmx480m','-Dfile.encoding=UTF-8','-jar',ROOT/'app/ruoyi-admin.jar','--spring.quartz.auto-startup=false','--spring.devtools.restart.enabled=false'],api_env)
        launch('site',['-I','-B','-X','utf8',PORTAL,WEB,API])
        for _ in range(40):
            try:
                if status():return
            except OSError:pass
            time.sleep(.5)
        raise RuntimeError('后台或模型未就绪，请检查 state/api.log')
    except BaseException:
        stop();raise
def main():
    action=sys.argv[1]
    if action=='check':return 0 if status() else 1
    if action=='stop':stop();print('本包的服务已停止。');return 0
    if action!='start':return 2
    start()
    print('本机管理页',WEBURL,'  管理员 qyadmin')
    if '--test' not in sys.argv:
        if not (DATA/'shown').exists():
            print('首次登录密码',settings()['admin'],'  登录后请修改并自行保管。')
            input('请先记下密码，按回车打开管理页。')
            atomic(DATA/'shown',b'1')
        os.startfile(WEBURL+'/login')
    return 0
if __name__=='__main__':
    try:
        with (DATA/'launch.lock').open('a+b') as lock:
            lock.seek(0);msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            sys.exit(main())
    except Exception as e:
        print('启动器提示',str(e) if isinstance(e,RuntimeError) else type(e).__name__+' '+str(getattr(e,'winerror','')))
        sys.exit(1)
