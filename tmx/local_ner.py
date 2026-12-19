"""Run the official Chinese pipeline on-device, before gate.store opens SQLite."""
from pathlib import Path
import sys, re, json, hashlib, functools

HERE=Path(__file__).resolve().parent
RES=HERE
MODEL=RES/'zh_core_web_sm-3.8.0'
HAN=re.compile(r'[\u3400-\u9fff]')
ADDRESS_CONTEXT=re.compile(r'(?:家庭住址|收货地址|住址|寄到|送到|住在|寄往|家住|地址为|配送至|户籍地|住处|现居|搬到|邮寄至|送至|我家在|家在|收件地址)[在是为：: ]{0,4}$')
PLACE_TYPES={'GPE','LOC','FAC'}
ADMIN=re.compile(r'[\u3400-\u9fff]{1,9}?(?:省|市|自治区|自治州|区|县|镇|街道|乡|村|社区|小区|路|街|巷)')
def verify_model():
    checks=json.loads((RES/'model-hashes.json').read_text(encoding='utf8'))
    required={'ner/model','config.cfg','meta.json','tokenizer/pkuseg_model/features.msgpack','tokenizer/pkuseg_model/weights.npz'}
    if not required.issubset(checks):
        raise RuntimeError('incomplete model manifest')
    for name,expected in checks.items():
        f=MODEL/name
        if f.is_symlink() or hashlib.sha256(f.read_bytes()).hexdigest()!=expected:
            raise RuntimeError('model checksum mismatch')

@functools.lru_cache(maxsize=1)
def pipeline():
    verify_model()
    import spacy
    if not spacy.__version__.startswith('3.8.'):
        raise RuntimeError('spaCy version')
    pipe=spacy.load(MODEL,exclude=['tagger','parser','senter','attribute_ruler','tok2vec'])
    if pipe.pipe_names!=['ner'] or 'PERSON' not in pipe.pipe_labels['ner']:
        raise RuntimeError('incomplete NER')
    return pipe

def entities(text):
    if not HAN.search(text):
        return
    nlp=pipeline()
    # Overlap windows to keep the context of names around a split.
    for start in range(0,len(text),960):
        chunk=text[start:start+1024]
        doc=nlp(chunk)
        if doc.text!=chunk:
            raise ValueError('NER offsets')
        for ent in doc.ents:
            a,b=start+ent.start_char,start+ent.end_char
            if not (0<=a<b<=len(text) and ent.text==text[a:b]):
                raise ValueError('invalid NER result')
            yield a,b,ent.label_
        if start+1024>=len(text):
            break

def spans(s):
    for a,b,label in entities(s):
        value=s[a:b]
        if label=='PERSON' and HAN.search(value) and len(value)>=2:
            if re.match(r'(?:女王|国王)?(?:市场|博物馆|景区|车站|公园|大学|广场|美术馆|植物园|动物园|河谷|海滩) *[(（][A-Za-z]',s[b:b+26]):
                continue
            if '·' in value and re.match('核对|确认|负责|联系|通知',s[b-1:b+2]):
                b-=1
            yield a,b,'姓名'
        elif label in PLACE_TYPES and ADDRESS_CONTEXT.search(s[max(0,a-20):a]):
            while True:
                extra=ADMIN.match(s,b)
                if not extra:
                    break
                b=extra.end()
            yield a,b,'地址'

