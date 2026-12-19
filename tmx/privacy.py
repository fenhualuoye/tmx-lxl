"""Local rules for Copilot free text. No third-party runtime or network requests."""
import datetime
from bisect import bisect_right
import ipaddress
import re
from pathlib import Path

# Detect on a shadow string, and replace spans in the original so that layout survives.
WIDTH = {i: i-0xfee0 for i in range(0xff01,0xff5f)}
WIDTH[0x3000]=32
INVISIBLE = re.compile('[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]')
FLAGS = re.I | re.ASCII
def rx(pattern):
    return re.compile(pattern, FLAGS)


def fold(text):
    return INVISIBLE.sub('', text.translate(WIDTH))


def dictionary(terms):
    words={fold(t.strip()) for t in terms if t.strip() and not t.lstrip().startswith('#')}
    if len(words)>500 or any(len(w)>128 or len(w)<2 for w in words):
        raise ValueError('敏感词限 500 项，每项 2 至 128 个字符')
    if not words:
        return None
    # Literal matches only. Capture overlapping words, longest first.
    return rx('(?=('+'|'.join(re.escape(w) for w in sorted(words,key=lambda w:(-len(w),w)))+'))')


def load_terms(path):
    path=Path(path)
    if path.is_symlink():
        raise ValueError('敏感词表不支持符号链接')
    try:
        with path.open(encoding='utf-8-sig') as f:
            data=f.read(256001)
    except FileNotFoundError:
        return None
    if len(data)>256000:
        raise ValueError('敏感词表太大')
    return dictionary(data.splitlines())


def cn_id(s):
    if not re.fullmatch(r'[1-9][0-9]{16}[0-9Xx]',s):
        return False
    try:
        datetime.date(int(s[6:10]),int(s[10:12]),int(s[12:14]))
    except ValueError:
        return False
    weights=(7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2)
    return '10X98765432'[sum(int(c)*w for c,w in zip(s,weights))%11]==s[-1].upper()


def luhn(s):
    if not (13<=len(s)<=19 and s.isascii() and s.isdigit() and len(set(s))>1):
        return False
    total=0
    for i,c in enumerate(reversed(s)):
        v=int(c)*(1+i%2)
        total+=v-9 if v>9 else v
    return total%10==0


# Aliases are grouped by what must be removed. A label alone does not trigger replacement.
CRED=r'(?:(?:[a-z][a-z0-9]{0,30}[_-]){0,6}(?:authorization|password|passwd|pwd|api[ _-]?key|apikey|token|secret|clientsecret|accesstoken|refreshtoken|idtoken|accesskey(?:id|secret)?|secretaccesskey|sessionid|session[_-]?(?:key|id)|private[_-]?key|connectionstring|accountkey|sharedaccesssignature|access[_-]?key|auth|credential|credentials)|密码|口令|密钥|令牌|秘钥)'
PERSON=r'(?:姓名|收件人|联系人|患者姓名|监护人|真实姓名|客户名(?:称)?|full[ _-]?name|recipient)'
ADDRESS=r'(?:地址|住址|收货地址|联系地址|家庭住址|邮寄地址|(?:shipping[ _-]?|home[ _-]?)address)'
IDENTITY=r'(?:身份证(?:件)?(?:号(?:码)?)?|证件号(?:码)?|护照(?:号(?:码)?)?|员工号|工号|学号|社保号|纳税人识别号|税号|统一社会信用代码|TFN|tax[ _-]?file[ _-]?number|passport(?:[ _-]?(?:no|number))?|id[ _-]?card|national[ _-]?id|employee[ _-]?id|student[ _-]?id)'
CARD=r'(?:银行卡(?:号)?|卡号|信用卡(?:号)?|银行账号|收款账号|支付账号|card[ _-]?(?:no|number)|bank[ _-]?account|IBAN|BSB)'
OTP=r'(?:验证码|动态码|一次性密码|OTP|verification[ _-]?code)'
PHONE=r'(?:电话|座机|手机(?:号(?:码)?)?|联系方式|联系电话|mobile|phone(?:[ _-]?number)?)'
FIELD_LABELS=[(CRED,'凭证'),(PERSON,'姓名'),(ADDRESS,'地址'),(IDENTITY,'证件'),(CARD,'账户'),(OTP,'验证码'),(PHONE,'电话')]
LABELS=[(rx('(?:'+expr+')'),label) for expr,label in FIELD_LABELS]
ASSIGN=rx('(?P<key>'+'|'.join(x for x,_ in FIELD_LABELS)+r''')["']?[ ]{0,8}(?:[:=]|是|为)[ ]{0,8}''')
QUOTED=rx(r""""(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'""")
COUNT=rx(r'[0-9]{1,3}(?:,[0-9]{3})+(?:[ 。]|$)')
PLAIN=rx(r'[^,;，；。\r\n\t|}]+')
HEADER=rx(r'(?<![\w-])(?:set-cookie|cookie|proxy-authorization|authorization)[ ]*:[ ]*([^\r\n]+)')
PEM=rx(r'-----BEGIN (?:[A-Z0-9 ]{0,32}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{0,32}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|\Z)')
URL_PARAM=rx(r"""[?&](?:sig(?:nature)?|x-amz-(?:signature|security-token|credential)|access[_-]?token|refresh[_-]?token|api[_-]?key|token|key|auth|code_verifier|client_secret)=([^&#\s"'<>]+)""")
CLI_FLAG=rx(r"""--(?:password|passwd|token|api-key|client-secret|access-token)[ \t]+("[^"\n]*"|'[^'\n]*'|[^\s]+)""")
RULES=[
 (rx(r"""(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|mssql|amqps?|sqlserver|oracle|r2dbc)://[^\s"'<>，。；]+"""),'数据库地址'),
 (rx(r"""(?:https?|s?ftp|ssh)://[^\s/@]+:[^\s/@]+@[^\s"'<>，。；]+"""),'连接地址'),
 (rx(r'(?<![a-z])(?:Bearer|Basic)[ \t]+[a-z0-9._~+/=-]+'),'凭证'),
 (rx(r'(?:sk-|gh[pousr]_|github_pat_|AIza|glpat-|xox[baprs]-|npm_|pypi-|hf_|(?:sk|rk)_(?:test|live)_|whsec_|SG\.)[a-z0-9._=-]{8,}'),'密钥'),
 (rx(r'(?:AKIA|ASIA|AIDA|LTAI)[A-Z0-9]{16,}'),'密钥'),
 (rx(r'eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*'),'令牌'),
 (rx(r'(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,128}@[a-z0-9.-]{1,253}\.[a-z]{2,63}'),'邮箱'),
 (rx(r'(?<![a-z0-9.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d|\.\d)'),'IP'),
 (rx(r'(?<!\d)(?:(?:(?:\+?86|0086)[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}|(?:\+?61[ -]?|0)4\d{2}[ -]?\d{3}[ -]?\d{3}|\+\d(?:[ -]?\d){8,14})(?!\d)'),'电话')
]
V6=rx(r'(?<![0-9a-f:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-f:])')
ID=rx(r'(?<!\d)\d{6}[ -]?\d{8}[ -]?\d{3}[\dX](?!\d)')
PAN=rx(r'(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)')
ORDER=rx(r'(?:订单号|工单号|物流单号|order[ _-]?id|tracking[ _-]?id)\s*[:=#]?\s*$')


def label_for(key):
    for pattern,label in LABELS:
        if pattern.fullmatch(key):
            return label
    return None


def value_spans(s):
    end=0
    for m in ASSIGN.finditer(s):
        if m.start()<end:
            continue
        key=m['key']
        label=label_for(key)
        if key.isascii() and m.start() and s[m.start()-1] in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789':
            # CamelCase and compound credential names still need masking.
            if label!='凭证':
                continue
        start=m.end()
        if key.lower()=='token' and COUNT.match(s,start):
            continue
        v=QUOTED.match(s,start) or PLAIN.match(s,start)
        if v:
            end=v.end()
            yield start,end,label


# Identify name columns by header, independent of model segmentation.
NAME_HEADER=re.compile(r'(?:代表人物|人物(?:姓名|名称)?|知名人物|主要人物|名人(?:姓名)?|人名|姓名|中文名|英文名|外文名|名字|员工姓名|联系人(?:姓名)?|代表人物(?:及英文名)?|中英文姓名|中英文名|成员姓名|负责人|选手姓名|员工名字|首席执行官|employee name|contact name|嘉宾姓名|获奖人|获奖者|作者姓名|姓名及英文名|person(?:s)?|people|representative (?:people|figures?|persons?)|notable (?:people|figures?)|full name|personal name|chinese name|english name|name)',re.I)

def name_header(cell):
    h=re.sub(r'[*_~\x60]','',cell).strip()
    h=re.sub(r'^(?:审计测试|[0-9]+[.、])\s*','',h)
    h=re.sub(r'\s*[(](?:中英文|中英|中文|英文|中英对照|中英文名|中英文姓名|英文名|姓名|name)[)]\s*$','',h,flags=re.I)
    return bool(NAME_HEADER.fullmatch(h))

def cells_for(line,sep):
    bounds=[]
    if sep=='|':
        cuts=[m.start() for m in re.finditer(r'(?<!\\)\|',line)]
        if not cuts:
            return []
    elif sep==',' and '"' in line:
        quoted=False
        cuts=[]
        for i,c in enumerate(line):
            if c=='"':
                quoted=not quoted
            if c==',' and not quoted:
                cuts.append(i)
    else:
        cuts=[i for i,c in enumerate(line) if c==sep]
    start=0
    for end in cuts+[len(line)]:
        value=line[start:end]
        head=len(value)-len(value.lstrip())
        bounds.append((start+head,max(start+head,end-(len(value)-len(value.rstrip()))),value.strip()))
        start=end+1
    if sep=='|':
        if line.lstrip().startswith('|') and bounds and not bounds[0][2]:
            bounds.pop(0)
        if line.rstrip().endswith('|') and bounds and not bounds[-1][2]:
            bounds.pop()
    return bounds

NONPERSON=re.compile(r'(?:产品(?:名|编号|型号)?|文件(?:名|大小|类型)?|公司(?:名|名称)?|品牌|商品|型号|价格|版本|项目名|软件包|SKU|price|product|file(?: size| type)?|extension|size|version|package|ticker|company name)',re.I)
EMPTY={'','-','—','暂无','无','N/A','[姓名已隐藏]'}

def structured_names(s,ambiguous=None):
    offset=0
    header=None
    for row in s.splitlines(True):
        line=row.rstrip('\r\n')
        start=offset
        offset+=len(row)
        sep='|' if '|' in line else '\t' if '\t' in line else ',' if ',' in line else None
        if header and header[0] in line:
            sep=header[0]
        if not sep:
            header=None
            continue
        cells=cells_for(line,sep)
        if header and sep!=header[0]:
            header=None
        if not header:
            if len(cells)<2:
                continue
            nonperson=any(NONPERSON.fullmatch(c.strip(' *"')) for _,_,c in cells)
            cols=[i for i,(_,_,c) in enumerate(cells) if name_header(c) and not
                  (nonperson and c.strip(' *"').lower() in ('name','名字','中文名','英文名','外文名','english name','chinese name'))]
            if cols:
                header=(sep,len(cells),cols)
            continue
        if all(re.fullmatch(r':?-+:?',c) for _,_,c in cells):
            continue
        _,width,cols=header
        if len(cells)!=width:
            # Ambiguous cell boundaries. Retain separators so later rows stay protected.
            for a,b,c in cells:
                if c and c!='[姓名已隐藏]':
                    if ambiguous is not None:
                        ambiguous.add(start+a)
                    yield start+a,start+b,'姓名'
            continue
        for i in cols:
            a,b,c=cells[i]
            if c not in EMPTY:
                yield start+a,start+b,'姓名'

def mask_name_columns(raw,aliases=None):
    if not raw or not any(c in raw for c in '|\t,｜，'):
        return raw
    normalized=fold(raw)
    ambiguous=set()
    spans=list(structured_names(normalized,ambiguous))
    if not spans:
        return raw
    mapping=None
    if len(normalized)!=len(raw):
        mapping=[i for i,c in enumerate(raw) if not INVISIBLE.fullmatch(c)]+[len(raw)]
    result=[]
    pos=0
    for a,b,_ in spans:
        if aliases is not None and a not in ambiguous and len(aliases)<=128:
            for value in re.split(r'[\[\]、,;/()]+|(?<=[\u3400-\u9fff]) +(?=[A-Za-z])',normalized[a:b]):
                value=value.strip(' *"')
                if value.endswith('已隐藏') or value in EMPTY:
                    continue
                if re.fullmatch(r'[\u3400-\u9fff·•]{2,24}|[A-Za-z][A-Za-z.\x27-]{0,23}(?: +[A-Za-z.\x27-]{1,24}){1,5}',value):
                    aliases.add(value)
        if mapping:
            a,b=mapping[a],mapping[b]
        result.extend((raw[pos:a],'[姓名已隐藏]'))
        pos=b
    result.append(raw[pos:])
    return ''.join(result)


def table_spans(s):
    columns={}
    offset=0
    for row in s.splitlines(True):
        line=row.rstrip('\r\n')
        sep='\t' if '\t' in line else '|' if '|' in line else ',' if ',' in line and '"' not in line else None
        if not sep:
            columns={}
        else:
            cells=line.split(sep)
            found={i:label_for(x.strip(' *"')) for i,x in enumerate(cells)}
            if not found.get(0):
                first=re.sub(r'^审计测试[ :]*','',cells[0].strip())
                found[0]=label_for(first.strip(' *"'))
            labels={i:v for i,v in found.items() if v}
            if labels:
                columns=labels
            elif columns:
                pos=offset
                for i,x in enumerate(cells):
                    if i in columns and x.strip() and not re.fullmatch(r'[ :\-]+',x):
                        yield pos,pos+len(x),columns[i]
                    pos+=len(x)+1
        offset+=len(row)


def spans(s,terms):
    for m in PEM.finditer(s):
        yield *m.span(),'私钥'
    for pattern in (HEADER,URL_PARAM,CLI_FLAG):
        for m in pattern.finditer(s):
            yield *m.span(1),'凭证'
    yield from value_spans(s)
    yield from table_spans(s)
    for pattern,label in RULES:
        for m in pattern.finditer(s):
            yield *m.span(),label
    for m in V6.finditer(s):
        try:
            ipaddress.IPv6Address(m[0])
        except ValueError:
            continue
        yield *m.span(),'IP'
    for m in ID.finditer(s):
        if cn_id(m[0].replace('-','').replace(' ','')):
            yield *m.span(),'证件'
    for m in PAN.finditer(s):
        digits=m[0].replace('-','').replace(' ','')
        if digits[0] in '23456' and luhn(digits) and not ORDER.search(s[max(0,m.start()-24):m.start()]):
            yield *m.span(),'银行卡'
    if terms:
        for m in terms.finditer(s):
            yield *m.span(1),'内部词'


def redact(text,terms=None,*,extra=()):
    if not text:
        return text
    if len(text)>512000:
        return '[超长文本已隐藏]'
    s=fold(text)
    mapping=None
    if len(s)!=len(text):
        mapping=[i for i,c in enumerate(text) if not INVISIBLE.fullmatch(c)]+[len(text)]
    merged=[]
    # Avoid splitting existing placeholders on a second pass.
    guards=[m.span() for m in re.finditer(r'\[(?:姓名|地址|电话|证件|内部词|IP|凭证|账户|邮箱|密钥|令牌|验证码|银行卡|商业敏感内容|多人信息|私钥|超长文本|连接地址|数据库地址)已隐藏\]',s)]
    ends=[b for a,b in guards]
    for a,b,label in sorted([*structured_names(s),*spans(s,terms),*extra],key=lambda x:(x[0],-x[1])):
        if a>=b:
            continue
        # Snap partial matches to a whole marker without dropping adjacent sensitive text.
        i=bisect_right(ends,a)
        j=bisect_right(ends,b)
        if i<len(guards) and guards[i][0]<=a and b<=ends[i]:
            continue
        if i<len(guards) and guards[i][0]<a:
            a=guards[i][0]
        if j<len(guards) and guards[j][0]<b:
            b=ends[j]
        if merged and a<merged[-1][1]:
            merged[-1][1]=max(merged[-1][1],b)
        else:
            merged.append([a,b,label])
    result=[]
    end=0
    for a,b,label in merged:
        if mapping:
            a,b=mapping[a],mapping[b]
        result.extend((text[end:a],'['+label+'已隐藏]'))
        end=b
    result.append(text[end:])
    return ''.join(result)
