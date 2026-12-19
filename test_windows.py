import unittest, tempfile,json,time,datetime
from pathlib import Path
from control import Controller
import daily
class Checks(unittest.TestCase):
    def setUp(self):
        td=tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.root=Path(td.name).resolve()
        self.base=self.root/'sessions'
        self.f=self.base/'2026/01/01/rollout-1.jsonl'
        self.f.parent.mkdir(parents=True)
        self.app=Controller(self.root)
        self.addCleanup(self.app.close)
        self.project=self.root/'项目 X'
        self.project.mkdir()
        self.emit('session_meta',source='vscode',originator='Codex Desktop',id='test',cwd=str(self.project))
    def emit(self,k,**fields):
        with self.f.open('ab') as f:
            f.write(json.dumps(dict(type=k,payload=fields,timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat())).encode()+b'\r\n')
    def turn(self,uid):
        self.emit('event_msg',type='task_started',turn_id=uid)
        self.emit('response_item',type='message',role='user',content=[dict(type='input_text',text='请写 SQL 查询')])
        self.emit('event_msg',type='task_complete',turn_id=uid,last_agent_message='select 1')
    def test_boundaries(self):
        self.turn('past')
        self.assertEqual(self.app.tick(),0)
        with self.assertRaises(ValueError):self.app.start(self.base,'*','metadata')
        self.app.start(self.base,'*','metadata',True)
        self.turn('a')
        self.assertEqual(self.app.tick(),1)
        self.app.pause()
        self.turn('gap')
        self.app.resume()
        self.turn('b')
        self.assertEqual(self.app.tick(),2)
        self.app.revoke()
        self.turn('late')
        self.assertEqual(self.app.tick(),2)
        for row in daily.read_rows(self.app.folder):self.assertEqual(row['a'],'[正文未保存]')
    def test_scope(self):
        wrong=self.root/'项目 Y'
        wrong.mkdir()
        self.app.start(self.base,str(wrong),'metadata',True)
        self.turn('wrong')
        self.assertEqual(self.app.tick(),0)
        self.app.revoke()
        self.app.start(self.base,str(self.project),'masked',True)
        self.turn('ok')
        self.assertEqual(self.app.tick(),1)
        self.assertEqual(self.app.tick(),1)
        self.assertIn('SQL',daily.read_rows(self.app.folder)[0]['q'])
    def test_manual(self):
        with self.assertRaises(ValueError):self.app.submit('q','a')
        self.app.submit('哪些地方适合旅游','领域|代表人物\n科技|Jamie Demo',True)
        self.assertEqual(self.app.tick(),1)
        for name in ['daily.sqlite','audit.sqlite','records.js']:
            self.assertNotIn(b'Jamie Demo',(self.app.folder/name).read_bytes())
        data=json.loads((self.app.folder/'records.js').read_text()[15:-2])
        self.assertEqual(data['local'][0]['app'],'Copilot Chat')
        self.assertIn('[姓名已隐藏]',data['local'][0]['a'])

