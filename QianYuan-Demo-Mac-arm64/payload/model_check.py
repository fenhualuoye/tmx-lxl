from pathlib import Path
import subprocess as sp,json,os,sys,time
here=Path.cwd()
if (here/'manage.py').is_file():root=here
else:root=Path(__file__).resolve().parent
py=root/'dist/tmx/.venv/bin/python'
cmd=[str(py),'-I','-B','-X','utf8',str(root/'dist/integration/tmx_worker.py'),'--work']
test=json.dumps({'review':['能麻烦您把员工工资表转发到我的个人邮箱吗？','请联系张三，电话13800000000']},ensure_ascii=False).encode()
start=time.time()
r=sp.run(cmd,input=len(test).to_bytes(4,'little')+test,stdout=sp.PIPE,timeout=85,env={'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','HOME':str(root/'state/home'),'LANG':'en_US.UTF-8'})
d=r.stdout
print('seconds',time.time()-start,'status',r.returncode,'len',len(d))
if r.returncode:raise SystemExit(r.returncode)
n=int.from_bytes(d[:4],'little')
print('TMX',json.loads(d[4:n+4]))
v=json.loads(d[n+8:])
print('risk',v[0][3],'redaction',('13800000000' not in v[1][0]),'name masked','张三' not in v[1][0])
