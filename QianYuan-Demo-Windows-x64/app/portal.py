"""Loopback-only static front end and same-origin API gateway."""
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlsplit,unquote
import shutil,sys,mimetypes,os
os.umask(0o077)
ROOT=Path(__file__).resolve().parents[1]
SITE=(ROOT/'site').resolve()
HOST='127.0.0.1'
UI,API=int(sys.argv[1]),int(sys.argv[2])
AUTHORITY=f'{HOST}:{UI}'
TYPES={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.json':'application/json','.woff2':'font/woff2','.svg':'image/svg+xml','.ico':'image/x-icon'}
sys.path.insert(0,str(Path(__file__).resolve().parent))
from codex_sync import WorkAPI, Manager, sessions, local_route
from protected_queue import Outbox, NativeBox
from login_item import LoginItem
from copilot_reader import pilot_directory
INSTALL = ROOT.parent if ROOT.name == "local-sync-v2" else ROOT
store = INSTALL / "state" / "local-sync"
try:
    login = LoginItem(INSTALL)
except (KeyError, OSError, ValueError):
    login = None
try:
    box = Outbox(store, NativeBox(store))
    codex = Manager(WorkAPI(API), sessions(), box=box, login=login, pilot=pilot_directory(store), pause_file=store/"pause")
except Exception:
    # A locked credential store should not take down the administration site.
    codex = None
class Portal(BaseHTTPRequestHandler):
    server_version='QianYuan'
    sys_version=''
    def log_message(self,*args): pass
    def do_GET(self): self.handle_route()
    do_HEAD=do_POST=do_PUT=do_DELETE=do_PATCH=do_GET
    def handle_route(self):
        self.connection.settimeout(35)
        if self.headers.get('Host')!=AUTHORITY or self.headers.get('Origin','http://'+AUTHORITY)!='http://'+AUTHORITY:
            self.send_error(403);return
        url=urlsplit(self.path)
        if url.scheme or url.netloc or not url.path.startswith('/') or self.headers.get('Transfer-Encoding'):
            self.send_error(400);return
        if url.path.startswith('/prod-api/audit/work/local-codex/'):
            local_route(self,codex,url.path.rsplit('/',1)[-1],"http://"+AUTHORITY)
            return
        if url.path.startswith('/prod-api/'):
            self.api(self.path[len('/prod-api'):]);return
        if self.command not in ('GET','HEAD'):self.send_error(405);return
        raw=unquote(url.path)
        if any(c in raw for c in ('\\','\x00',':')) or '..' in raw.split('/'):
            self.send_error(400);return
        try:
            file=(SITE/raw.lstrip('/')).resolve()
            if not file.is_relative_to(SITE):self.send_error(403);return
            if not file.is_file():
                if file.suffix or raw.startswith('/static/'):self.send_error(404);return
                file=SITE/'index.html'
            with file.open('rb') as stream:
                self.send_response(200)
                self.send_header('Content-Type',TYPES.get(file.suffix.lower()) or mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
                self.send_header('Cache-Control','no-store' if file.name=='index.html' else 'no-cache')
                self.send_header('X-Content-Type-Options','nosniff')
                self.send_header('Content-Length',str(file.stat().st_size))
                self.end_headers()
                if self.command!='HEAD':shutil.copyfileobj(stream,self.wfile)
        except (OSError,ValueError):self.send_error(404)
    def api(self,path):
        try:
            length=int(self.headers.get('Content-Length','0'))
            if not 0<=length<=24*1024*1024:self.send_error(413);return
        except ValueError:self.send_error(400);return
        h={k:v for k,v in self.headers.items() if k.lower() in ('authorization','content-type','accept','accept-language','origin','x-requested-with','cookie','user-agent','clientid')}
        conn=HTTPConnection(HOST,API,timeout=45)
        try:
            conn.request(self.command,path,body=self.rfile.read(length) if length else None,headers=h)
            response=conn.getresponse()
            self.send_response(response.status)
            for key,value in response.getheaders():
                if key.lower() in ('content-type','content-disposition','download-filename','set-cookie','content-encoding','location','www-authenticate'):
                    self.send_header(key,value)
            self.send_header('Cache-Control','no-store')
            self.end_headers()
            if self.command!='HEAD':shutil.copyfileobj(response,self.wfile)
        except (ConnectionError,OSError): self.send_error(502)
        finally:conn.close()
class LocalHTTP(ThreadingHTTPServer):
    allow_reuse_address=False
with LocalHTTP((HOST,UI),Portal) as http:
    http.serve_forever()
