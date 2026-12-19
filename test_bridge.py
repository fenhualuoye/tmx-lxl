import unittest,tempfile,json,uuid,time,struct,io
from pathlib import Path
import bridge,daily
def wire(obj):
    b=json.dumps(obj).encode()
    return struct.pack('<I',len(b))+b
class Bridge(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.home=Path(t.name).resolve()
        self.folder=self.home/'.private'
        self.folder.mkdir()
        self.lease=self.folder/'browser.json'
        self.lease.write_text(json.dumps(dict(run='active',at=time.time())))
        self.pair=wire(dict(type='pair',id=str(uuid.uuid4()),q='请核对名单',a='领域|代表人物\n音乐|Jamie Demo'))
    def test_no_grant_or_expired(self):
        with self.assertRaises(ValueError):bridge.serve(self.home,io.BytesIO(self.pair),io.BytesIO())
        self.lease.write_text(json.dumps(dict(run='active',at=1)))
        with self.assertRaises(ValueError):self.submit('masked')
        self.assertFalse(daily.read_rows(self.folder))
    def submit(self,mode):
        dst=io.BytesIO()
        bridge.serve(self.home,io.BytesIO(wire(dict(type='start',mode=mode))+self.pair*2),dst)
        dst.seek(0)
        self.assertEqual([bridge.receive(dst)['type'] for _ in range(3)],['ready','saved','saved'])
        rows=daily.read_rows(self.folder)
        self.assertEqual(len(rows),1)
        self.assertNotIn(b'Jamie Demo',(self.folder/'daily.sqlite').read_bytes())
        return rows[0]
    def test_metadata(self):self.assertEqual(self.submit('metadata')['q'],'[正文未保存]')
    def test_masked(self):self.assertIn('[姓名已隐藏]',self.submit('masked')['a'])
