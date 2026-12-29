"""Five independent bilingual vocabularies. Entries are labels or intent cues,
never literal redaction targets. No live downloads or external configuration."""
import re

# Common business field names, manually curated. HR terminology references:
# frappe/hrms hrms/locale/zh.po and odoo/odoo addons/hr/i18n/zh_CN.po.
PERSONAL = {
    '客户编号': ('客户编号','客户识别码','客户识别号','客户编码','用户编号','会员编号','会员编码','客户代码',
               'customer id','client id','member id','user id','customer number','client number','member number',
               'customer code','client code','member code','customer no','client no','member no'),
    '证件': ('员工编号','工号','员工编码','人员编号','雇员编号','staff id','employee id','personnel number',
            'employee number','employee code','staff number','staff code','employee no','employee identifier'),
    '身份证': ('身份证号','身份证号码','居民身份证号码','identification no','national id','id card number','identification number','national id number'),
    '护照': ('护照号','护照号码','passport number','passport no'),
    '姓名': ('姓名','全名','员工姓名','客户姓名','联系人姓名','会员姓名','employee name','full name',
            'client name','customer name','staff name','contact name','member name','legal name'),
    '电话': ('手机号码','办公电话','工作电话','移动电话','work phone','mobile number','cell phone','office phone',
            'phone number','contact number','mobile phone','telephone number'),
    '邮箱': ('私人电子邮箱','工作电子邮件','办公邮箱','联系邮箱','电子邮件地址','work email','private email',
            'personal email','business email','company email','email address','contact email'),
    '出生日期': ('出生日期','出生年月日','date of birth','birth date','birthday','dob'),
    '地址': ('家庭住址','居住地址','通讯地址','常住地址','home address','residential address','mailing address','postal address'),
}
EMPLOYMENT = {
    '职级': ('薪档','薪级','薪等','薪资档位','薪酬档位','职级档位','定岗级别','定岗职级','岗位职等','岗位职级',
            '岗位级别','员工职级','职等','职级','岗位等级','职级序列','薪资等级','职务级别','专业职级',
            'pay band','pay grade','salary band','salary grade','compensation band','career band','job band','job grade',
            'job level','employee grade','employee level','employee band','staff grade','position level','career level'),
    '职位': ('工作头衔','职务名称','岗位名称','工作岗位','现任职位','岗位职务','工作职务','职位名称','职称',
            'job position','job title','position title','professional title','employee title','job role','job designation'),
    '薪资': ('应发工资','实发工资','应发合计','实发合计','净工资','月固定报酬','固定月薪','税后实发','税前应发','实领工资',
            '实际到手','到手月薪','税后所得','月度报酬','基本报酬','固定报酬','年度报酬','岗位工资','固定年薪',
            '年度总报酬','月度总报酬','工资总额','总薪酬','年薪','薪资','月薪','月收入','底薪','薪酬','奖金',
            'salary','gross pay','gross earnings','net earnings','net pay','net salary','gross salary','gross wages',
            'base pay','basic pay','base salary','basic salary','base wage','base wages','hourly wage','hourly rate',
            'take home pay','take home salary','fixed pay','fixed salary','total pay','annual pay','monthly pay',
            'monthly salary','annual salary','yearly salary','starting salary','current salary','annual compensation',
            'total compensation','annual remuneration','total remuneration','variable pay','performance bonus','signing bonus',
            'annual bonus','year end bonus','cash compensation','cost to company','ctc'),
}
ASSETS = {
    '客户': ('客户花名册','客户通讯簿','客户联络表','客户联络簿','客户联系表','客户联系清单','客户联系方式','客户个人档案',
            '客户名册','顾客名册','顾客通讯簿','客户档案','客户通讯录','客户明细','客户数据表','客户库','会员名单',
            'client roster','customer roster','member roster','client directory','customer directory','client address book',
            'customer address book','client contact list','customer contact list','member list','client contacts',
            'customer contacts','customer records','client records','personal information','customer list','client list'),
    '人事': ('员工目录','员工花名册','员工名册','员工名单','员工通讯簿','全员通讯录','同事通讯录','人员名册','职工名册','全员名单',
            '员工联系表','员工联络表','员工通讯录','员工信息表','员工档案','员工个人档案','职员通讯录',
            'employee directory','staff directory','employee roster','staff roster','employee contact list',
            'staff contact list','employee personal data','staff list','staff records','personnel files','employee files',
            'hr records','employee database','personnel roster','staff database'),
    '薪酬': ('薪酬清单','全员薪酬','职工薪酬表','员工工资单','全员工资单','工资条明细','员工工资条','工资清单','薪资清单',
             'payroll report','payroll data','salary register','salary records','salary details','salary spreadsheet',
             'compensation report','employee pay slips','employee payslips','payroll register','payroll spreadsheet'),
}
# Match engineering material and group pay as objects, independently of
# redaction fields. A single salary or a project name is not a bulk asset.
ENGINEERING = (
    r'(?:项目|研发)(?:的)?[ _-]*(?:源代码|源码|代码仓库|技术资料|技术文档|文档|文件|资料|代码)|'
    r'(?:内部|保密|公司|研发)的?技术(?:资料|文档|文件)|源代码|源码|代码仓库|'
    r'(?<![a-z0-9])(?:project[ _-]+(?:files?|materials?|documents?|documentation|docs?|source[ _-]+code|code|repositories|repo)|'
    r'(?:internal|proprietary|confidential)[ _-]+(?:technical|engineering)[ _-]+(?:documents?|docs?|documentation|files?|materials?)|'
    r'source[ _-]+code|code[ _-]+(?:base|repositor(?:y|ies)|repos?)|codebase)(?![a-z0-9])'
)
WORKFORCE = (
    r'(?:全员|全体(?:员工|职工|人员|同事)?|(?:每(?:一)?位|所有|全部)(?:员工|职工|同事|人)|每个人|大家)(?:的)?|'
    r'(?<![a-z0-9])(?:every(?:one|body)[’\x27]s|employees[’\x27]|(?:all[ _-]+(?:employees?|staff)|employees|staff)[ _-]+)'
)
PAY_KIND = r'(?:薪酬|薪水|薪资|工资|salar(?:y|ies)(?![a-z0-9]))'
GROUP_PAY = (
    r"(?<![a-z0-9])(?:employees?[’']s?|employees|staff)[ _-]+pay[ _-]*slips?\b|"
    r'(?:'+WORKFORCE+r') *'+PAY_KIND+
    r'|(?<![a-z0-9])salaries +(?:of|for) +(?:all +)?(?:employees|staff)\b'
)
# In narrative titles require a person or an explicit employment verb.
# Bound the role to a noun phrase, never the rest of the sentence.
NARRATIVE_ROLE = (
    r'(?:(?:他|她|我|本人|同事|员工|同学)(?:目前|现在|曾经|当时)?'
    r'(?:是|现任|担任|任职为|任|晋升为|升任|出任)|(?:担任|升任|出任|任职为))'
    r' *(?:一名|一位|个|我们公司(?:的)?|公司(?:的)?)? *'
    r'((?:初级|中级|高级|资深|首席|执行|副|总|高级副)?'
    r'(?:[\u3400-\u9fff]{0,10}?)(?:经理|总监|工程师|开发人员|架构师|主管|负责人|专员|'
    r'设计师|分析师|研究员|顾问|总裁|主任|助理|会计|审计员|董事长|招聘官|科学家|合伙人))'
    r'(?=$|[\s,。;:、!?|()”]|并|兼|负责|已经|已有|任职|月薪|年薪|现任|在公司|时担任)'
)
ACTIONS = {
    '发送': ('寄往','寄至','电邮给','电邮至','电邮到','邮寄至','转寄至','转到','转至','转往','转寄到','转寄给','投递至','投递到','群发至','发送至','发往','转发到','转发至','转交给','递送至',
             'send','forward','mail to','resend','send over','pass along','pass on','distribute','deliver'),
    '分享': ('分享到','共享给','共享至','共享到','转存到','转存至','拷至','上载到','上传至','发布至','复制到',
             'share','upload','publish','export','transfer','copy','sync','disclose'),
}
DESTINATIONS = {
    '私人': ('私人邮箱','个人邮箱','私邮','私人信箱','个人电邮','个人云盘','私人云盘','私人网盘','个人网盘',
             '私人云端','私人云存储','personal mailbox','private inbox','personal cloud drive','private cloud drive',
             'home email address','home email','home inbox','personal email address','personal email account','private email address','personal cloud storage'),
    '外部': ('外部收件人','公司以外人员','未经授权的第三方','未授权第三方','外部邮箱','公开网盘','公开云盘',
             'external email','external mailbox','outside recipient','external recipients','external parties',
             'unapproved recipient','unauthorized third party','public folder','public link','public website'),
}

# Require explicit recipient grammar for these names. They can also describe
# the data owner or the research subject, e.g. a competitor analysis team.
COMPETITORS = (
    '对手公司','对手企业','竞争对手','竞争公司','竞争企业','竞争厂商','竞品公司','竞品企业','竞对','友商','对手的邮箱','对手邮箱',
    'competitor','competitors','rival company','rival companies','rival firm','rival firms',
    'competing company','competing companies','competing firm','competing firms',
)

# Restrict separators to one line. ASCII boundaries still allow "我的personal邮箱".
SEP=r'[ _\u00a0\u202f\u2010-\u2013-]{1,5}'
def phrase(value):
    first=r'(?<![a-z0-9])' if value[0].isascii() else ''
    last=r'(?![a-z0-9])' if value[-1].isascii() else ''
    return first+SEP.join(re.escape(w) for w in value.split(' '))+last

def aliases(values):
    return '(?:'+'|'.join(phrase(w) for w in sorted(set(values),key=lambda w:(-len(w),w)))+')'

def vocabulary(groups):
    return aliases(v for seq in groups.values() for v in seq)

def field_name(label):
    return {'身份证':'证件','护照':'证件','职位':'职级'}.get(label,label)

FIELDS={k:aliases(v) for k,v in {**PERSONAL,**EMPLOYMENT}.items()}
EMPLOYMENT_RX=re.compile(vocabulary(EMPLOYMENT),re.I)
FIELD_CONTEXT=re.compile(r'(?:请|帮我|麻烦)?解释(?:一下)? *'+vocabulary(EMPLOYMENT),re.I)
def field_label_match(text,start,end):
    # Only discard a name prediction in a grammatical label/verb context.
    if text[start:end] in ('方式','方式为','方式是') and text[max(0,start-2):start]=='联系':
        return True
    if (text[start:end]=='解释' and text[max(0,start-2):start].endswith(('请','帮我','麻烦'))
            and re.match(r' *(?:一下|将|把|为什|如何|这样|这段|这个|下列|以下|是否|什么)',text[end:])):
        return True
    # A model may call a short label (e.g. 薪档) a name. Limit the exception
    # to an exact field key next to an assignment, or the verb in a field query.
    if EMPLOYMENT_RX.fullmatch(text[start:end]) and re.match(r' *(?:[:=是为]|[|\\t])',text[end:end+6]):
        return True
    if text.startswith('解释',start) and end<=start+3 and FIELD_CONTEXT.match(text,start):
        return True
    return False

# Keys in horizontal and vertical tables are whole cells. Match compact exports too.
HEADERS=[(field_name(k),aliases([*v,*(x.replace(' ','') for x in v if ' ' in x)]))
         for k,v in {**PERSONAL,**EMPLOYMENT}.items()]
SPLIT_HEADERS=('first name','middle name','given name','given names','last name','family name','surname','sur name')
HEADERS.append(('姓名',aliases([*SPLIT_HEADERS,*(x.replace(' ','') for x in SPLIT_HEADERS)])))
COLUMN_PATTERNS=[(kind,re.compile(pattern,re.I)) for kind,pattern in HEADERS]
def column(value):
    return next((kind for kind,rx in COLUMN_PATTERNS if rx.fullmatch(value)),None)

# A generic "title" needs an occupational value in prose. It is too broad as a column.
OCCUPATION=(r'(?:[a-z][a-z&\-]{0,24} +){0,6}(?:manager|director|lead|officer|engineer|analyst|developer|'
            r'architect|administrator|specialist|accountant|designer|coordinator|consultant|executive|supervisor|'
            r'recruiter|scientist|technician|assistant|president|associate|counsel|partner|representative|intern|'
            r'CEO|CFO|CTO|COO|CIO|VP)(?![a-z0-9])|'
            r'[\u3400-\u9fff]{0,18}(?:工程师|顾问|分析师|设计师|科学家|专员|代表|经理|主管|负责人|架构师|总监|总裁|专员|助理|主任|职员|总工|高级研究员|会计|出纳|总经理助理|组长|销售员|合伙人)')
LEVEL=(r'(?:(?:band|level|grade|tier)[ _.-]{0,3})?[a-z]{0,7}[._ -]?[0-9]{1,3}(?:[.+_-][a-z0-9]{1,6}){0,3}[a-z]?'
       r'(?:级|等|档)?(?![a-z0-9_.+-])|[\u3400-\u9fff]{1,18}(?:级|档|等|岗)(?![\u3400-\u9fff])')
LINK=r'''[ "'\x60*“”]{0,5}(?:[:=#]|->|为|是|叫|(?<![a-z])is(?![a-z0-9]))[ "'\x60*“”]{0,6}'''
CODE=r'(?=[a-z_.-]{0,15}\d)[a-z0-9][a-z0-9_.-]{1,41}[a-z0-9](?![a-z0-9_-])'
# Require a grade-shaped value. Never treat a model number or incident
# priority as an employee level just because it begins with T.
PERSON_LEVEL = (r'(?:(?:我|本人|他|她|员工|同事|个人|入职|职务|岗位|公司)(?:现在|目前|当前)?的?'
                r'|(?:我|他|她)的(?:公司|岗位|当前|现有)|(?<![\u3400-\u9fffa-z0-9]))级别')
# This narrow guard also runs during page display, independently of C01.
CREDENTIAL_KEY=r'(?:密码|口令|密钥|秘钥|访问令牌|令牌|api[ _-]?key|access[ _-]?token|password|passwd|pwd|secret|token)'
CREDENTIAL_ASSIGN=CREDENTIAL_KEY+r"""[ \t]{0,16}["'”]?[ \t]{0,16}(?:是|为|[:：=]|\bis\b)[ \t]{0,24}"""
CREDENTIAL_VALUE=CREDENTIAL_ASSIGN+r"""(?!\[[^\]\n]{1,16}已隐藏\])("[^"\n]+"|'[^'\n]+'|“[^”\n]+”|[^\s,;，；。|}\]】\[]+)"""
# Shared by both database boundaries and the browser. Client exports may
# join a value directly to the next field name, without spaces or newlines.
# Explicit split fields also occur in snake_case, camelCase and flattened
# contact cards. Match a complete adjacent key before a generic 'name'.
SPLIT_NAME_KEY=r'(?:(?:first|last|middle|family|sur)[ _-]{0,4}name|given[ _-]{0,4}names?)'
CARD_NEXT=(r'(?:'+SPLIT_NAME_KEY+r'|'
           r'(?:mobile(?: phone| number)?|(?:work |office |cell )?phone(?: number)?|tel(?:ephone)?|'
           r'(?:work |personal )?e-?mail(?: address)?|(?:full |employee |client |contact )?name|'
           r'(?:client|customer|employee) id|address|电话|手机(?:号(?:码)?)?|姓名|(?:电子|联系)?邮箱|职级|薪资))'
           r"""[ "'*]{0,5}[:=]""")
CARD_END=r"""(?= *(?:"""+CARD_NEXT+r""")| *[,"”*;。!?|【】\t\r\n]|'(?=[,;\s]|$)| *$)"""
# Standalone Name must start a field. Avoid file, project or property names.
NAME_LABEL=(r'(?:(?<![a-z0-9_ .-]) {0,24}name|(?<![a-z0-9_])(?:full|employee|client|customer|staff|contact|member|legal)[ _-]+name)')
NAME_PART=r"[a-z\u00c0-\u024f][a-z\u00c0-\u024f.'’\-]{0,34}?"
CARD_NAME=(NAME_LABEL+r"""["'”* ]{0,5}(?:[:=]|(?<![a-z])is(?![a-z]))[ "'“*]{0,6}"""
           r'(?!unknown\b|not (?:provided|available)\b|name\b|none\b|field\b|optional\b|missing\b|n/a\b)'
           r'('+NAME_PART+r'(?: +'+NAME_PART+r'){0,5}?)'+CARD_END)
# Limit separators and number of digits. The capture excludes the following
# field even when the application removed the line break before its label.
INTL_NUMBER=(r'\+[1-9](?:[ \u00a0\u202f().\u2010-\u2013-]{0,4}[0-9]){7,15}'
             r'(?![0-9])(?: *(?:ext\.?|x|转) *[0-9]{1,6})?')
NANP_NUMBER=r'\([2-9][0-9]{2}\) *[2-9][0-9]{2}[ .-]?[0-9]{4}(?![0-9])'
CONTACT_PHONE=(r'(?:(?:mobile|phone|telephone|cell)(?: (?:phone|number))?|tel\.?|联系电话|电话|手机(?:号码?)?)'
               r"""[ "'”*]{0,5}(?:[:=]|是|为|is\b)[ "'“*]{0,6}"""
               r'('+INTL_NUMBER+'|'+NANP_NUMBER+r'|[0-9](?:[ ().-]{0,3}[0-9]){6,14}(?![0-9]))')
# Keep blank fields and instructions visible. Limit the label to explicit
# assignments so prose such as "Last name is required" is not a person.
SPLIT_VALUE=(r'(?!unknown\b|not (?:provided|available|applicable)\b|none\b|required\b|optional\b|missing\b|empty\b|'
             r'null\b|mandatory\b|n/a\b|field\b|姓氏|姓名|未提供|不详|暂无)'
             r'(?:'+NAME_PART+r'(?:[ \u00a0]+'+NAME_PART+r'){0,5}?|[\u3400-\u9fff·]{1,8})')
# Names can have a prior spelling, maiden name or another short annotation.
# Bind the annotation to its field, never to a following cell or contact key.
NAME_NOTE=r'(?:[ \u00a0]{0,5}\([^()\r\n;|:={}@]{1,88}\)){1,2}'
NAME_JOIN=r' +and +(?:my +)?'+SPLIT_NAME_KEY+r' *(?:is\b|[:=])'
SPLIT_NAME=(SPLIT_NAME_KEY+r"""["'”*]{0,4}[ ]{0,8}(?:[:=]|为|是|(?<![a-z])is(?![a-z]))[ \t]{0,12}["'“*]{0,4}"""
            r'(?!(?:'+CARD_NEXT+r'))('+SPLIT_VALUE+r'(?:'+NAME_NOTE+r')?|\[姓名已隐藏\]'+NAME_NOTE+r')'
            r"""(?= *(?:"""+CARD_NEXT+r""")|"""+NAME_JOIN+r"""| *[,"”*;。!?|【】\t\r\n}\]]|'(?=[,;\s}]|$)| *$)""")
SPLIT_HEADER_RX=re.compile(SPLIT_NAME_KEY+r"""["'”* ]{0,5}[:=]""",re.I)
# This pattern is deliberately case sensitive. Ordinary sentences such as
# "I'm working from home" must survive. Accept an earlier partial redaction
# only in the same explicit introduction, with at least one remaining name.
INTRO_CUE=(r"(?<![a-zA-Z0-9_])(?:[Ii](?:['’][Mm]| +[Aa][Mm]) +|"
           r"[Mm][Yy] +[Nn][Aa][Mm][Ee] +[Ii][Ss] +|[Ee]mployee *[:=] *)")
INTRO_PART=(r"(?:[A-Z\u00c0-\u00d6\u00d8-\u00de\u0100-\u017f]"
            r"[a-zA-Z\u00c0-\u024f\u0300-\u036f'’\-]{1,40}|[A-Z]\.)")
INTRO_PARTICLE=r"(?:(?:de|del|da|der|van|von|den|du|la|le|al|di|dos|ten|ter|zu|bin) +){0,3}"
INTRO_STOP=(r"(?!(?:Ready|Working|Not|Going|Trying|Using|Looking|Available|Happy|Sorry|Here|"
            r"Currently|Based|From|In|On|At|The|Out|Off|Senior|Junior|Project|Product|"
            r"Software|Sales|Customer|Team|Technical|Staff|Data|Account|Human|New|Still|"
            r"Waiting|Running|Feeling|Very|With|Your|Back|All|Just|Done|Also|Only|Open)\b)")
INTRO_END=(r"""(?=[ \u00a0]*(?:[.,;!?:。|【】\t\r\n"”]|$)| +(?:from|at|with|and|of|here|based|"""
           r"""working|in|on|for|my|the|is|to)\b)""")
INTRO_NAME=(INTRO_CUE+INTRO_STOP+r"((?:"+INTRO_PART+r"|\[姓名已隐藏\])"
            r"(?:[ \u00a0]+"+INTRO_PARTICLE+INTRO_PART+r"){1,5}(?:"+NAME_NOTE+r")?)"+INTRO_END)
CASED_CONTACTS=[('姓名',INTRO_NAME)]
CONTACT_VALUES=[
    ('姓名',SPLIT_NAME),
    ('姓名',CARD_NAME),
    ('电话',r'(?<![0-9])('+INTL_NUMBER+'|'+NANP_NUMBER+')'),
    ('电话',CONTACT_PHONE),
]
ALIAS_VALUES=[*CONTACT_VALUES,
 ('职级',NARRATIVE_ROLE),
 ('职级',PERSON_LEVEL+rf'(?:{LINK}|[ \t]+)({LEVEL})'),
 ('客户编号',FIELDS['客户编号']+rf'(?:{LINK}|[ \t]+)({CODE})'),
 ('证件',FIELDS['证件']+rf'(?:{LINK}| +)({CODE})'),
 ('证件',FIELDS['护照']+rf'(?:{LINK}| +)([a-z0-9]{{1,4}}\d{{5,10}})(?![a-z0-9])'),
 ('证件',FIELDS['身份证']+rf'(?:{LINK}| +)((?=[a-z0-9-]{{0,16}}\d)[a-z0-9][a-z0-9-]{{4,22}})(?![a-z0-9-])'),
 ('出生日期',FIELDS['出生日期']+rf'{LINK}((?:\d{{1,2}}[./-]){{2}}(?:19|20)\d{{2}})(?!\d)'),
 ('姓名',FIELDS['姓名']+rf'''{LINK}(?!暂无|待定|未知|未提供|不详|为空|如何|什么|格式|字段|示例|设置|需要|可以|权限)([\u3400-\u9fff·]{{2,6}}|[a-z][a-z'.-]{{0,30}}(?: +[a-z][a-z'-]{{0,30}}){{1,3}})(?=[,;。!?|"\t\r\n]| *$)'''),
 ('电话',FIELDS['电话']+rf'{LINK}(\+?\d(?:[ ().-]*\d){{6,14}})(?!\d)'),
 ('职级',rf"(?:{FIELDS['职级']}|{FIELDS['职位']})(?:{LINK}| +)((?:{OCCUPATION})(?: +(?:{LEVEL}))?|{LEVEL})"),
 ('职级',rf"(?<![a-z0-9])title(?![a-z0-9]){LINK}({OCCUPATION})"),
]
# Documentation and questions can mention a label without supplying a value.
ROLE_META=(r'(?:字段|含义|说明|定义|意思|区别|权限|名称|怎么|如何|问题|规则|格式|需要|类型|列表|示例|设置|'
           r'等级划分|是什么|是多少|一列|两列|的(?:含义|区别|用途|权限|划分|说明|格式)|与|和|及|或|[?。]|'
           r'(?:field|column|label|mean|meaning|means|definition|defined|optional|required|mandatory|'
           r'unknown|empty|not provided|and|or|versus|vs|in|for|on|from|to|of|should|can|how|why|what)\b|'
           r'(?:is +)?(?:a |an |the )?(?:required|mandatory|column|field|label|optional|template|missing|unknown)\b)')
MIXED_ASSET=(r'(?:客户|顾客|员工|用户|会员|职工)(?:的)? *'
             r'(?:contact[ _-]+(?:list|details|book)|personal[ _-]+(?:data|information)|roster|directory|records?|profiles?|data|details)(?![a-z])|'
             r'(?<![a-z0-9])(?:customer|client|staff|employee|member) *(?:名单|通讯录|资料|花名册|明细|档案|清单|数据|个人信息)')
# Restrict typo variants to an explicit mail service or mailbox. Bare
# provider names or a company account are not private destinations.
PERSONAL_CHANNEL=(r'(?:(?<![a-z0-9])(?:private|privatal|privat|privte|privtae|prviate|personal)|'
                  r'个人|私人|私有|(?:我|他|她)?(?:的)?自己(?:的)?(?:个人|私人)?|自用)'
                  r'(?:的)?[ _-]{0,4}'
                  r'(?:gmail|outlook(?:\.com)?|hotmail|icloud(?: drive)?|yahoo mail|qq邮箱|dropbox|google drive|one[ -]?drive|'
                  r'cloud storage|cloud drive|e-?mail|mailbox|inbox|drive|网盘|云盘|(?:电子)?邮箱|信箱)(?![a-z0-9])')
