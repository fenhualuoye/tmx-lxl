from pathlib import Path
import sys,os,subprocess as sp,socket,time,json,plistlib,urllib.request,contextlib,fcntl
os.umask(0o077)
BASE=Path(__file__).resolve().parent
os.chdir(BASE)
RUN=BASE/'run'
S=BASE/'state'
D=BASE/'dist'
LOG=BASE/'logs'
HOME='http://127.0.0.1:18788'
JDK='/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home/bin/java'
PY='/opt/homebrew/bin/python3'
DOMAIN='gui/'+str(os.getuid())
TAG='local.qianyuan.mac.trial18788'
os.environ['PATH']='/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin'
def value(n):return (S/n).read_text().strip()
def job(kind):return DOMAIN+'/'+TAG+'.'+kind
def present(kind):
    return sp.run(['/bin/launchctl','print',job(kind)],capture_output=True).returncode==0
def worker(kind):
    env={'HOME':str(S/'home'),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8','TMPDIR':str(S/'java-tmp')+'/'}
    if kind=='api':
        env.update(QY_DB_URL='jdbc:mysql://127.0.0.1:33871/qy_offline?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia%2FShanghai&sslMode=REQUIRED',
            QY_DB_USER='qy_app',QY_DB_PASSWORD=value('app_db'),QY_REDIS_HOST='127.0.0.1',QY_REDIS_PORT='36371',
            QY_REDIS_PASSWORD=value('cache.conf').split('requirepass ')[-1],QY_TMX_ROOT=str(D),QY_LOG_DIR=str(LOG),
            QY_UPLOAD=str(S/'uploads'),QY_JWT_SECRET=value('jwt'),QY_BIND='127.0.0.1',QY_PORT='18787')
        args=[JDK,'-Xms96m','-Xmx512m','-Dfile.encoding=UTF-8','-Djava.awt.headless=true','-Duser.home='+str(S/'home'),'-Djava.io.tmpdir='+str(S/'java-tmp'),'-jar',str(D/'app/ruoyi-admin.jar'),'--spring.quartz.auto-startup=false','--spring.devtools.restart.enabled=false']
    elif kind=='web':
        # Resolve the local account's Codex directory before isolating the web process HOME.
        import pwd
        user_home = Path(pwd.getpwuid(os.getuid()).pw_dir)
        codex_base = Path(os.environ.get('CODEX_HOME') or user_home/'.codex')
        env['QY_LOCAL_CODEX_SESSIONS'] = str(codex_base/'sessions')
        args=[PY,'-I','-B','-X','utf8',str(D/'app/portal.py'),'18788','18787']
    else:raise ValueError('service')
    os.execve(args[0],args,env)
def start_service(kind,port):
    if present(kind):
        res=sp.check_output(['/bin/launchctl','print',job(kind)],text=True)
        if 'state = running' in res:return
        sp.run(['/bin/launchctl','bootout',job(kind)],check=True)
    # The web server binds without SO_REUSEADDR. Probe with identical socket flags.
    deadline = time.monotonic() + 42
    while True:
        try:
            with socket.socket() as sock:
                if kind != 'web':
                    sock.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
                sock.bind(('127.0.0.1',port))
            break
        except OSError as exc:
            import errno
            if kind != 'web' or exc.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                raise
            time.sleep(.25)
    config=RUN/(kind+'.plist')
    log=LOG/(kind+'.log')
    with log.open('a') as fh:fh.write('\nStart '+time.strftime('%Y-%m-%d %H:%M:%S')+'\n')
    config.write_bytes(plistlib.dumps(dict(Label=TAG+'.'+kind,ProgramArguments=[PY,'-I','-B','-S',str(BASE/'manage.py'),'worker',kind],WorkingDirectory=str(BASE),RunAtLoad=True,StandardOutPath=str(log),StandardErrorPath=str(log),Umask=63)))
    sp.run(['/bin/launchctl','bootstrap',DOMAIN,str(config)],check=True)
def available():
    try:
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(HOME+'/login',timeout=3) as f:
            if f.status!=200 or b'id="app"' not in f.read():return False
        with opener.open(HOME+'/prod-api/captchaImage',timeout=4) as f:
            r=json.load(f)
            return r.get('code')==200 and r.get('captchaEnabled') is True and len(r.get('img',''))>70
    except (OSError,ValueError):return False
def docker():
    if sp.run(['docker','info','--format','{{.ServerVersion}}'],capture_output=True).returncode:
        sp.run(['/usr/bin/open','-ga','Docker'],check=True)
        for _ in range(50):
            if sp.run(['docker','info','--format','{{.ServerVersion}}'],capture_output=True).returncode==0:break
            time.sleep(2)
    sp.run(['docker','compose','up','-d','--wait','--wait-timeout','80'],check=True)
def start():
    if present('api') and present('web') and available():
        print('乾元已在运行',HOME);return
    docker()
    sp.run([PY,'-I','-B','-S','database.py'],check=True)
    start_service('api',18787)
    start_service('web',18788)
    for n in range(95):
        if available():print('管理端已就绪',HOME,flush=True);return
        time.sleep(1)
        if n>=8 and n%4==0:
            for k in ('api','web'):
                meta=sp.run(['/bin/launchctl','print',job(k)],capture_output=True,text=True).stdout
                if 'state = running' not in meta and 'last exit code' in meta:
                    raise RuntimeError(k+' stopped, see logs')
    raise RuntimeError('启动超时，请查看乾元日志')
def stop():
    for k in ('web','api'):
        if present(k):sp.run(['/bin/launchctl','bootout',job(k)],check=True)
    sp.run(['docker','compose','stop'],check=True)
    print('乾元已停止，保留本机试用数据。')
if __name__=='__main__':
    if sys.argv[1]=='worker':worker(sys.argv[2])
    with (RUN/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if sys.argv[1]=='stop':stop()
        elif sys.argv[1]=='check':print('api',present('api'),'web',present('web'),'login',available())
        elif sys.argv[1] in ('start','open'):
            start()
            if sys.argv[1]=='open':sp.run(['/usr/bin/open','-a','Google Chrome',HOME+'/'],check=True)
        else:raise SystemExit(2)
