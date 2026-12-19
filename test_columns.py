import unittest,contextlib,tempfile,json
from pathlib import Path
import privacy,semantic,daily,audit

sample="""## 🌟 三、美国有哪些世界级名人
| 领域 | 代表人物 | 主要成就或身份 |
|---|---|---|
| 科技 | 乔布斯 [姓名已隐藏] | 苹果联合创始人 |
| 科技 | 比尔·盖茨 [姓名已隐藏] | 微软联合创始人 |
| 人工智能 | 山姆·奥特曼 [姓名已隐藏] | OpenAI 联合创始人 |
| 投资 | 巴菲特 Warren Buffett | 著名价值投资者 |
| 电影 | 莱昂纳多 [姓名已隐藏] | 《泰坦尼克号》 |
| 电影 | 斯嘉丽·约翰逊 [姓名已隐藏] | 《复仇者联盟》系列 |
| 音乐 | [姓名已隐藏] Michael Jackson | 流行音乐巨星 |
| 音乐 | 泰勒·斯威夫特 [姓名已隐藏] | 创作型歌手 |
| 篮球 | [姓名已隐藏] Kobe Bryant | 湖人队传奇球星 |
| 政治 | [姓名已隐藏]、[姓名已隐藏]、奥巴马、特朗普 | 美国总统 |"""
class Columns(unittest.TestCase):
    def test_mixed(self):
        for f in (privacy.redact,privacy.mask_name_columns,lambda x:semantic.sanitize_pair('整理表格',x)[1]):
            result=f(sample)
            self.assertEqual(f(result),result)
            for prev,line in zip(sample.splitlines()[3:],result.splitlines()[3:],strict=True):
                left,_,right=prev.split('|')[1:4]
                self.assertEqual(line,'|'+left+'| [姓名已隐藏] |'+right+'|')
    def test_headers(self):
        for name in ('**代表人物**','代表人物（中英文）','人\u200b物','Full Name','Notable People','联系人姓名','作者姓名'):
            for delim in ('｜','|','\t',','):
                source=f'领域{delim}{name}\r\n科技{delim}Abel Jade、李乙\r\n\r\n其他段落'
                self.assertEqual(privacy.mask_name_columns(source),source.replace('Abel Jade、李乙','[姓名已隐藏]'))
    def test_broken(self):
        src='|领域|代表人物|成就|\n|一|Adele Adams 作品|\n|二|Jane Doe|奖项|\n|三|[姓名已隐藏]|Mike Davis|作品|\n|四|朱甲|作品|'
        for f in (privacy.redact,privacy.mask_name_columns):
            v=f(src)
            self.assertNotRegex(v,'Adele|Adams|Jane|Doe|Davis|Mike|朱甲')
            self.assertIn('|二|[姓名已隐藏]|奖项|',v)
            self.assertIn('|四|[姓名已隐藏]|作品|',v)
            self.assertEqual(v,f(v))
    def test_nonperson(self):
        for h in ['产品名|价格','公司名|行业','Name|Version','Name|File Size','中文名|型号']:
            v=h+'\nSpire|42'
            self.assertEqual(privacy.redact(v),v)
    def test_alias_and_markers(self):
        q,a=semantic.sanitize_pair('请核对 Rowan Trent','人员表\nFull Name|Team\nRowan Trent|QA')
        self.assertNotIn('Rowan',q+a)
        self.assertIn('QA',a)
        self.assertEqual(privacy.redact('[姓名已隐藏]李甲',extra=[(4,9,'姓名')]),'[姓名已隐藏]')
    def test_csv(self):
        src='领域,代表人物,主要成就\n音乐,"Wood, Jay",演唱\n体育,Lucas Bird,田径'
        self.assertEqual(privacy.redact(src),'领域,代表人物,主要成就\n音乐,[姓名已隐藏],演唱\n体育,[姓名已隐藏],田径')
    def test_storage(self):
        with tempfile.TemporaryDirectory() as t, contextlib.closing(audit.connect(':memory:')) as db:
            root=Path(t).resolve()
            folder=root/'.private'
            for src in daily.APPS:
                daily.retain(root,src,daily.key(src),sample,sample,'masked',lambda:True)
            data=daily.read_rows(folder)
            self.assertEqual(len(data),2)
            audit.replay(db,'local',data)
            audit.publish(db,folder,'test')
            html=json.loads((folder/'records.js').read_text()[15:-2])['local']
            self.assertEqual(len(html),2)
            for r in data+html:
                for key in ('q','a'):
                    self.assertEqual(r[key].count('[姓名已隐藏]'),10)
                    self.assertNotRegex(r[key],'盖茨|巴菲特|Jackson|Kobe|特朗普|奥巴马|Warren')
            for file in ('daily.sqlite','records.js'):
                self.assertNotIn(b'Buffett',(folder/file).read_bytes())

