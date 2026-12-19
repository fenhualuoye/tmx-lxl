import winreg,re,json,sys
from pathlib import Path
root=Path(__file__).resolve().parent
config=root/'host.json'
name='local.audit.copilot'
target=input('1 = Edge, 2 = Chrome: ').strip()
vendor={'1':r'Microsoft\Edge','2':r'Google\Chrome'}.get(target)
if not vendor:sys.exit('No browser selected.')
key='Software\\'+vendor+'\\NativeMessagingHosts\\'+name
try:
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,key) as k:
        old=winreg.QueryValueEx(k,'')[0]
except FileNotFoundError:old=None
if old and Path(old)!=config:sys.exit('Another install is registered. Unregister that copy first.')
if '--remove' in sys.argv:
    if old:winreg.DeleteKey(winreg.HKEY_CURRENT_USER,key)
    print('Registration removed.')
else:
    ext=input('Paste the 32-character extension ID: ').strip()
    if not re.fullmatch('[a-p]{32}',ext):sys.exit('Invalid ID.')
    obj=dict(name=name,description='Local Copilot audit',type='stdio',path=str(root/'Host.cmd'),
             allowed_origins=['chrome-extension://'+ext+'/'])
    config.write_text(json.dumps(obj),encoding='utf8')
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,key) as k:
        winreg.SetValueEx(k,'',0,winreg.REG_SZ,str(config))
    print('Registered for this Windows user. Open Start.cmd.')
