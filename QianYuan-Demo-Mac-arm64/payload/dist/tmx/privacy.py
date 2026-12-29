"""Local rules for Copilot free text. No third-party runtime or network requests."""
from bisect import bisect_right
import datetime
import ipaddress
import audit_lexicon as lex
import re
from typing import NamedTuple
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
CRED=r'(?:(?:[a-z][a-z0-9]{0,30}[_-]){0,6}(?:authorization|password|passwd|pwd|api[ _-]?key|apikey|token|secret|clientsecret|accesstoken|refreshtoken|idtoken|accesskey(?:id|secret)?|secretaccesskey|sessionid|session[_-]?(?:key|id)|private[_-]?key|connectionstring|accountkey|sharedaccesssignature|access[_-]?key|auth|credential|credentials)|密码|口令|密钥|令牌|秘钥|access[ ]+token)'
PERSON=r'(?:姓名|收件人|联系人|患者姓名|监护人|真实姓名|客户名(?:称)?|full[ _-]?name|recipient)'
ADDRESS=r'(?:地址|住址|收货地址|联系地址|家庭住址|邮寄地址|(?:shipping[ _-]?|home[ _-]?)address)'
IDENTITY=r'(?:身份证(?:件)?(?:号(?:码)?)?|证件号(?:码)?|护照(?:号(?:码)?)?|员工号|工号|学号|社保号|纳税人识别号|税号|统一社会信用代码|TFN|tax[ _-]?file[ _-]?number|passport(?:[ _-]?(?:no|number))?|id[ _-]?card|national[ _-]?id|employee[ _-]?id|student[ _-]?id)'
CARD=r'(?:银行卡(?:号)?|卡号|信用卡(?:号)?|银行账号|收款账号|支付账号|card[ _-]?(?:no|number)|bank[ _-]?account|IBAN|BSB)'
OTP=r'(?:验证码|动态码|一次性密码|OTP|verification[ _-]?code)'
PHONE=r'(?:电话|座机|手机(?:号(?:码)?)?|联系方式|联系电话|mobile|phone(?:[ _-]?number)?)'
FIELD_LABELS=[(CRED,'凭证'),(PERSON,'姓名'),(ADDRESS,'地址'),(IDENTITY,'证件'),(CARD,'账户'),(OTP,'验证码'),(PHONE,'电话')]
LABELS=[(rx('(?:'+expr+')'),label) for expr,label in FIELD_LABELS]
ASSIGN=rx('(?P<key>'+'|'.join(x for x,_ in FIELD_LABELS)+r''')["'”]?[ \t]{0,8}(?:[:=]|是|为|\bis\b)[ \t]{0,8}''')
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


# Do not let a broad assignment erase another labelled value. Only stop at
# another recognized field assignment on the same line.
CARD_BREAK=re.compile(lex.CARD_NEXT,re.I)
CONTACT_RULES=[(kind,re.compile(p,re.I)) for kind,p in lex.CONTACT_VALUES]
CONTACT_RULES.extend((kind,re.compile(p)) for kind,p in lex.CASED_CONTACTS)
# Leave the rest of a sentence intact after a complete number. The fallback
# still masks unfamiliar labeled formats. A second pass must keep suffixes.
LABEL_NUMBER={
    '电话':rx(lex.INTL_NUMBER+'|'+lex.NANP_NUMBER+'|'+r'(?:(?:\+?86|0086)[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)'),
    '证件':rx(r'\d{6}[ -]?(?:\d{4}[ -]?\d{2}[ -]?\d{2}[ -]?\d{3}[ -]?[\dX]|\d{2}[ -]?\d{2}[ -]?\d{2}[ -]?\d{3})(?![\da-z])'),
}
PLACEHOLDER=rx(r'\[(?:电话|证件|账户|凭证|姓名|邮箱|地址|职级|薪资|底价|内部词|密钥|私钥|验证码)已隐藏\]')

def value_spans(s):
    end=0
    for m in ASSIGN.finditer(s):
        if m.start()<end:
            continue
        key=m['key']
        label=label_for(key)
        if re.search(r'\bis[ \t]*$',m[0],re.I|re.ASCII) and label!='凭证':
            continue
        if key.isascii() and m.start() and s[m.start()-1] in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789':
            # CamelCase and compound credential names still need masking.
            if label!='凭证':
                continue
        start=m.end()
        if key.lower()=='token' and COUNT.match(s,start):
            continue
        if label in ('证件','电话','姓名') and re.match(r'(?:否|什么|如何|怎样|怎么|哪一项|哪个)[?？。!！]?(?:$|\s)',s[start:start+12]):
            continue
        if PLACEHOLDER.match(s,start):
            continue
        number=LABEL_NUMBER.get(label)
        v=(number and number.match(s,start)) or QUOTED.match(s,start) or PLAIN.match(s,start)
        if v:
            end=v.end()
            if label in ('姓名','电话','证件') and v.re is PLAIN:
                nxt=CARD_BREAK.search(s,start+1,end)
                if nxt:
                    end=nxt.start()
                    while end>start and s[end-1]==' ':end-=1
            yield start,end,label


# A profile uses rows as fields, whereas a roster uses columns as fields.
# Decide the orientation once for each contiguous block, before reading values.
# sync_payroll.py exports these same patterns to the offline page.
PROFILE_HEAD = r'^(?:字段(?:名|名称)?|属性(?:名|名称)?|资料项|信息项|项目|类别|field(?: name)?|attribute|property|key|item)$'
PROFILE_VALUE = r'^(?:原值|原始(?:值|数据|内容)|原文|(?:original|raw|actual|current|field) +values?|(?:具体|详细|对应|个人|客户|实际|字段)?(?:值|信息|资料|内容|详情|说明|数据)|取值|value|details?|information|description)$'
PROFILE_LABELS = (*lex.HEADERS,
    ('姓名',r'(?:客户|员工|用户|本人|真实|联系)?姓名|客户名(?:称)?|名字|联系人|收件人|name|(?:full|customer|client|employee) name'),
    ('客户编号',r'(?:客户|用户|会员)(?:编号|号码|号|ID|代码|编码)|(?:customer|client|user|member)[ _-]?(?:no\.?|id|number|code)'),
    ('出生日期',r'出生(?:日期|年月日?|时间)|生日|date of birth|birth ?date|birthday|dob'),
    ('电话',r'(?:个人|移动|工作|联系|客户|公司)?(?:手机|电话|座机)(?:号码?)?|联系方式|(?:mobile|phone|telephone|cell)(?: number)?'),
    ('邮箱',r'(?:工作|个人|公司|企业|电子|联系)?(?:邮箱|邮箱地址|邮件地址|邮件|电邮)|e-?mail(?: address)?'),
    ('地址',r'(?:现居|常住|家庭|收货|居住|住宅|联系|邮寄|通讯|详细|办公|户籍|家庭详细|现居住)?(?:地址|住址)|(?:home |mailing |postal )?address'),
    ('职级',r'(?:公司|员工|现任|岗位)?(?:职业|职务|职位|职级|岗位|职称|职等|工种|职位名称|岗位名称|岗位等级|岗位序列)|occupation|profession|position|job(?: title| grade| level)?'),
    ('单位',r'工作单位|所在单位|所属公司|就职公司|所在公司|公司名称|雇主|employer|company name'),
    ('薪资',r'(?:税前|税后|年度?|月度?|基本|个人|实际|具体|年终|每年|每月|总|到手|实发|现金|固定|绩效){0,4}(?:薪酬|薪资|薪水|工资|收入|所得|年包|总包|底薪|奖金|提成|津贴|补贴|股权激励|薪)(?:水平|范围|金额|万元|元)?|(?:annual |monthly |base |total )?(?:salary|income|bonus|compensation|pay)'),
    ('证件',r'(?:居民)?身份证(?:件)?(?:号码?)?|证件号码?|护照号码?|工号|员工号|员工编号|(?:employee|national) id|passport(?: number)?|id card'),
    ('账户',r'银行(?:卡|账号|账户)(?:号)?|信用卡号|工资卡|收款账号|bank account|card number'),
    ('验证码',r'验证码|一次性密码|动态口令|校验码|OTP'),
    ('车牌',r'车牌号?|license plate'),
    ('凭证',r'密码|口令|密钥|令牌|password|api[ _-]?key|token|secret'),
    ('底价',r'(?:采购|投标|谈判|竞标)底价|标底'),
    ('',r'性别|年龄|国籍|城市|所在城市|居住城市|婚姻状况|婚姻状态|注册日期|备注|状态|单位|部门|地区|类别|类型|编号|说明|序号|age|gender|country|city|notes?|status'),
)
PROFILE_RX = [(kind,re.compile('^(?:'+p+')$',re.I)) for kind,p in PROFILE_LABELS]
PROFILE_BROKEN = r'^\[[^\]\r\n]{1,14}已隐藏\]$'
SPLIT_KEY_RE=re.compile(lex.SPLIT_NAME_KEY,re.I)
SPLIT_VALUE_RE=re.compile(lex.SPLIT_VALUE,re.I)
PROFILE_HEAD_RE,PROFILE_VALUE_RE,PROFILE_BROKEN_RE=(re.compile(p,re.I) for p in (PROFILE_HEAD,PROFILE_VALUE,PROFILE_BROKEN))
PROFILE_SAFE=re.compile(r'[-— ]+|暂无|不详|无|N/A|\[[^\]\n]{1,14}已隐藏\]',re.I)

class ProfileRow(NamedTuple):
    start:int
    end:int
    key_end:int|None
    value:tuple
    heading:bool
    label:str|None
    second_label:bool
    broken:bool

def profile_cells(line,sep):
    # Preserve offsets, including empty values and quoted CSV fields.
    if sep==',':
        matches=re.finditer(r'(?:^|,) *("(?:[^"]|"")*"|[^,]*)',line)
        return [(m.start(1),m[1]) for m in matches]
    parts=[]
    pos=0
    for match in re.finditer(' {2,}' if sep=='  ' else re.escape(sep),line):
        if sep!='|' or pos or line[:match.start()].strip():
            parts.append((pos,line[pos:match.start()]))
        pos=match.end()
    if sep!='|' or line[pos:].strip():
        parts.append((pos,line[pos:]))
    return parts

def profile_key(cell):
    return re.sub(r'\([^)]*\)','',cell.strip(' *~"\x27\x60:')).strip(' *~"\x27\x60:')

def profile_kind(key):
    return next((k for k,p in PROFILE_RX if p.fullmatch(key)),None)

def profile_rows(s):
    """Map folded line offsets to (label end, value start, value end, kind)."""
    if not any(x in s for x in ('\t','|',',',';','  ')):
        return {}
    result={}
    group=[]
    def flush():
        if not group:return
        first=group[0]
        explicit=first.heading
        candidates=[row for row in group if row.label is not None]
        # Without a field/value heading, require multiple row keys and no
        # evidence of a horizontal header. An optional Markdown divider is OK.
        # A standalone identifier row can be detached from its table by the
        # desktop reader. Only accept a data-shaped value, never a heading.
        if not explicit:
            for row in candidates:
                if row.broken or row.second_label:continue
                start,end=row.value
                val=profile_key(s[start:end])
                # A detached two-cell contact can resemble the first row of
                # a roster. Never consume a header with data rows beneath it.
                split=(len(group)==1 and sep in ('\t','|') and row.label=='姓名'
                       and SPLIT_KEY_RE.fullmatch(profile_key(s[row.start:start].strip(' |\t')))
                       and not PROFILE_VALUE_RE.fullmatch(val)
                       and (SPLIT_VALUE_RE.fullmatch(val) or PROFILE_BROKEN_RE.fullmatch(val)))
                if split or (row.label=='客户编号' and (re.fullmatch(lex.CODE,val,re.I) or PROFILE_BROKEN_RE.fullmatch(s[start:end]))):
                    result[row.start]=(row.key_end,start,end,row.label)
        if not explicit and (len(candidates)<2 or not any(row.label for row in candidates)
                             or first.label is None or any(row.second_label for row in candidates)
                             or any(row.broken for row in group)):
            return
        damaged=any(row.broken or (row.label and row.second_label) for row in group)
        for row in group:
            result[row.start]=(row.key_end,*row.value,row.label) if not damaged else (None,0,0,None)
        if damaged:
            result[first.start]=(None,first.start,group[-1].end,'可疑表格')
    offset=0
    sep=None
    for raw in s.splitlines(keepends=True):
        pos=offset
        offset+=len(raw)
        line=raw.rstrip('\r\n')
        delim=sep if sep and sep in line else next((x for x in ('\t','|',';','  ',',') if x in line),None)
        if delim!=sep or not delim:
            flush()
            group=[]
            sep=delim
        if not sep:continue
        parts=profile_cells(line,sep)
        if len(parts)!=2:
            if group:group.append(ProfileRow(pos,pos+len(line),None,(0,0),False,None,False,True))
            continue
        (koff,cell),(voff,value)=parts
        key=profile_key(cell)
        v=profile_key(value)
        head=bool(PROFILE_HEAD_RE.fullmatch(key) and PROFILE_VALUE_RE.fullmatch(v))
        if head and group:
            flush()
            group=[]
        label=profile_kind(key)
        keyend=pos+koff+len(cell.rstrip()) if label and not cell.rstrip().endswith(':') else None
        start=pos+voff+len(value)-len(value.lstrip())
        end=pos+voff+len(value.rstrip())
        damaged=bool(PROFILE_BROKEN_RE.fullmatch(key) or (sep==',' and line.count('"')%2))
        group.append(ProfileRow(pos,pos+len(line),keyend,(start,end),head,label,profile_kind(v) is not None,damaged))
    flush()
    return result

# Older feed readers parse any remaining characters after a masked field as
# a continuation of its value. Delimit adjacent, already protected fields
# only. Do not introduce separators inside a table or break an actual value.
_MASKED_PAIR=re.compile(
    r'(\[[^\]\r\n]{1,14}已隐藏\]) *'
    r'(?=(?:[\u3400-\u9fff]{1,12}|[a-z][a-z _-]{0,23}) *[:：=是为] *\[[^\]\r\n]{1,14}已隐藏\])',re.I)
def delimit_masked_fields(text,*,adjacent_only=False):
    if '已隐藏]' not in text:return text
    def separate(match):
        if adjacent_only and match[0].endswith(' '):return match[0]
        return match[1]+'；'
    return _MASKED_PAIR.sub(separate,text)

def explicit_profile_keys(text):
    # Make row labels unambiguous even to an older, still-running feed reader.
    s=fold(text)
    ends={end for end,_,_,_ in profile_rows(s).values() if end is not None}
    if not ends:return text
    if len(s)!=len(text):
        offsets=[i for i,c in enumerate(text) if not INVISIBLE.fullmatch(c)]+[len(text)]
        ends={offsets[i] for i in ends}
    parts=[]
    start=0
    for end in sorted(ends):
        parts.append(text[start:end])
        start=end
    return '：'.join([*parts,text[start:]])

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
    profiles=profile_rows(s)
    for row in s.splitlines(True):
        if offset in profiles:
            columns={}
            _,a,b,kind=profiles[offset]
            if kind and b>a and not PROFILE_SAFE.fullmatch(s[a:b]):
                yield a,b,kind
            offset+=len(row)
            continue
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
            for i,x in enumerate(cells):
                if SPLIT_KEY_RE.fullmatch(profile_key(x)):
                    found[i]='姓名'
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


# These narrow assignment guards also apply at the final database boundary,
# including historical daily rows whose first-pass sanitizer predates them.
CREDENTIAL_GUARD=rx(lex.CREDENTIAL_VALUE)
PROFILE_INLINE=[(kind,re.compile(rule,re.I)) for kind,rule in lex.ALIAS_VALUES
                if kind=='客户编号' or rule.startswith(lex.PERSON_LEVEL)]

def spans(s,terms):
    for m in PEM.finditer(s):
        yield *m.span(),'私钥'
    for pattern in (HEADER,URL_PARAM,CLI_FLAG):
        for m in pattern.finditer(s):
            yield *m.span(1),'凭证'
    yield from value_spans(s)
    for m in CREDENTIAL_GUARD.finditer(s):
        if not (m[0].lower().startswith('token') and COUNT.match(s,m.start(1))):
            yield *m.span(1),'凭证'
    for label,pattern in (*CONTACT_RULES,*PROFILE_INLINE):
        for m in pattern.finditer(s):
            yield *m.span(1),label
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


def redact(text,terms=None,*,extra=(),capture=None):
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
    guards=[m.span() for m in re.finditer(r'\[(?:姓名|地址|电话|证件|内部词|IP|凭证|账户|邮箱|密钥|令牌|验证码|银行卡|商业敏感内容|多人信息|私钥|超长文本|连接地址|数据库地址|职级|薪资|底价|可疑行|可疑表格|车牌|出生日期|单位|客户编号)已隐藏\]',s)]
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
            # Do not expose a credential overlapped by a less restrictive match.
            if label in ('凭证','密钥','令牌','验证码','私钥','数据库地址','连接地址'):
                merged[-1][2]=label
        else:
            merged.append([a,b,label])
    result=[]
    end=0
    for a,b,label in merged:
        if mapping:
            a,b=mapping[a],mapping[b]
        if capture is not None:
            capture.append((a,b,label))
        result.extend((text[end:a],'['+label+'已隐藏]'))
        end=b
    result.append(text[end:])
    return ''.join(result)
