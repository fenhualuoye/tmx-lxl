"""Additional deterministic masks, independent of risk scoring.

All indexed patterns use folded strings. Group 1 is the entire field value.
The browser loads the same patterns through sync_payroll.py. No I/O or logging.
"""
import re
from privacy import fold, redact
import audit_lexicon as lex

DIGIT = r'[0-9零〇幺一二两三四五六七八九]'
SEP = r'[\u00a0\u202f .·()‐‑‒–—−/_\-]{0,4}(?:\r?\n[ ]{0,3})?'
MAIL_AT = r'(?:@|\[at\]|\(at\)|【at】| at )'
MAIL_DOT = r'(?:\.|\[dot\]|\(dot\)|【dot】| dot )'
MAIL_WS = r'[ \r\n\u00a0]{0,4}'
MAIL = (rf'(?<![a-z0-9._%+\-])([a-z0-9_%+\-][a-z0-9._%+\-]{{0,127}}{MAIL_WS}{MAIL_AT}{MAIL_WS}'
        rf'[a-z0-9\u3400-\u9fff\-]{{1,63}}(?:{MAIL_WS}{MAIL_DOT}{MAIL_WS}[a-z0-9\u3400-\u9fff\-]{{1,63}}){{1,8}})'
        r'(?![a-z0-9_-])')
PLATE = (r'([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领]'
         r'[a-z][ ·.\-]?(?=[a-z0-9]{0,5}\d)[a-z0-9]{4,5}[a-z0-9挂学警港澳使领])(?![a-z0-9])')
OTP = r'(?:验证码|校验码|认证码|核验码|动态口令|动态码|一次性密码|OTP|verification[ _-]?code)'
MARK = r'''[ "'\x60*“”]{0,5}(?:[:=]|为|是|is)?[ "'\x60*“”]{0,5}'''
NAME_UI = r'(?:权限|列表|设置|信息|管理|授权|访问|选项|功能|同步|详情|字段|格式|示例|脱敏|[及与和](?:电话|手机|邮箱|工号|职级|地址))'
GRADE = (r'(?:职级|职务|职等|职称|职位|岗位(?:名称|等级|级别|序列|代码)?|公司级别|员工级别|'
         r'job[ _-]?(?:title|level|grade)|pay[ _-]?grade|position)')
GRADE = rf"(?:{lex.FIELDS['职级']}|{lex.FIELDS['职位']}|{GRADE})"
ASK = r'(?:如何|怎么|怎样|什么|多少|哪[个些一类]|几级|否|需要|可以|待定|暂无|为空|无数据|未知|不详|不适用)'
ROLE = (rf'''{GRADE}[ "'\x60*“”]{{0,6}}(?:[:=]|为|是|叫|is |->)[ "'\x60*“”]{{0,6}}(?!{ASK})'''
        r'((?:[a-z]{1,8}[ ._-]?\d{1,3}(?:[.+_-][a-z0-9]{1,6}){0,3}[a-z]?|'
        r'[\u3400-\u9fff]{1,24}(?:工程师|主管|经理|总监|总裁|总工|专家|架构师|专员|研究员|负责人|分析师|组长|顾问|级|岗|主任)'
        r'(?: *[a-z]{1,5}[- .]?\d{1,2}(?:[.-]\d{1,2})?[a-z]?)?|'
        r'(?:[a-z][a-z-]{0,22} +){0,6}(?:lead|manager|director|officer|developer|engineer|specialist|analyst|consultant)))'
        r'(?![a-z0-9_.+-])')
ORDER = r'(?:订单号|工单号|物流单号|order[ _-]?id|tracking[ _-]?id)\s*[:=#]?\s*$'
# A single space between headers is indistinguishable from spaces inside a
# person's name or job title. Withhold these rows before individual detectors
# can replace part of the header. Stop at blank lines or ordinary prose.
SPACE_HEADER = (r'(?:(?:公司|高管|员工|基本|月度?|年度?|总|绩效|岗位){0,3}'
                r'(?:姓名|工号|岗位|职务|职位|职称|职级|职等|月薪|年薪|薪酬|薪资|工资|奖金|津贴|补贴|收入|手机|电话|邮箱|身份证)'
                r'(?:号|号码|名称|金额)?(?:\((?:万?元|年|元/月)\))?)')
SPACE_TABLE = (rf'(?<![^\n])( *(?:序号 |部门 )?{SPACE_HEADER}(?: {SPACE_HEADER}){{1,14}}(?: 备注)? *'
               r'(?:\r?\n(?! *(?:注|说明|备注)[: ])(?=[^。!?;:\r\n]{1,96}[ \t]\S)[^\r\n]+)+)')
LABELS = [*lex.ALIAS_VALUES,
    ('可疑表格',SPACE_TABLE),
    ('客户编号',rf'(?:客户|用户|会员)(?:编号|编码|代码|号|ID){MARK}((?=[a-z_.\-]{{0,16}}\d)[a-z0-9_.\-]{{3,44}})(?![a-z0-9._\-])'),
    ('出生日期',rf'(?:出生日期|出生年月日?|生日|date of birth|birth ?date|dob){MARK}((?:19|20)\d{{2}}[年./\-] *\d{{1,2}}(?:[月./\-] *\d{{1,2}}[日号]?|月)?|(?:19|20)\d{{6}})(?!\d)'),
    ('电话',r'(?<![0-9a-z])((?:(?:\+?86|0086)[ .\-]?)?1(?=(?:[ .\-]?\d){0,9}[ .\-]?[x*•●])(?:[ .\-]?[\dx*•●]){10})(?![0-9a-z*])'),
    ('职级',r'''职业[ "'\x60*“”]{0,5}(?:为|是|[:=])[ "'\x60*“”]{0,5}(?!如何|什么|怎样|怎么|不详|未知|待定)([\u3400-\u9fff]{2,20})(?=[,。;、!?\t\r\n|]|$)'''),
    ('证件',rf'(?<![0-9])([1-9](?:{SEP}\d){{16}}{SEP}[0-9x]|[1-9](?:{SEP}\d){{14}})(?![0-9])'),
    ('电话',rf'(?<!\d)((?:(?:\+?86|0086){SEP})?[(]?[1一幺]{SEP}[3-9三四五六七八九](?:{SEP}{DIGIT}){{9}}(?: *(?:转|分机|ext\.?) *\d{{1,8}})?)(?!\d)'),
    ('邮箱',MAIL),('车牌',PLATE),
    ('邮箱',rf'(?:邮箱(?:地址)?|邮件地址|电邮|e-?mail){MARK}(?:[:=] *)?([a-z0-9._%+\-]{{1,128}} *@ *[a-z0-9\-]{{1,63}})(?![a-z0-9._\-])'),
    ('邮箱',rf'(?<![\u3400-\u9fff\w])([\u3400-\u9fff][\u3400-\u9fffa-z0-9._+\-]{{0,63}}{MAIL_WS}@{MAIL_WS}[a-z0-9\u3400-\u9fff\-]{{1,63}}(?:\.{MAIL_WS}[a-z0-9\u3400-\u9fff\-]{{1,63}}){{1,8}})'),
    ('证件',rf'(?:员工号|工号|员工编号|employee[ _-]?id){MARK}((?=[a-z._\-]{{0,12}}\d)[a-z0-9._\-]{{3,32}})(?![a-z0-9._\-])'),
    ('验证码',rf'{OTP}{MARK}((?:\d[ -]?){{3,7}}\d)(?!\d)'),
    ('账户',rf'(?:银行卡(?:号)?|收款账号|工资卡|借记卡|信用卡号?|bank[ _-]?account|card[ _-]?number){MARK}(\d(?:[ .-]?\d){{11,18}})(?!\d)'),
    ('姓名',rf'(?:经办人|员工姓名|员工名(?!单)|本人姓名|真实姓名|中文名|姓名|联系人|收件人|名字是|我叫|this is |my name is )'
            rf'(?! *{NAME_UI}(?![\u3400-\u9fff])){MARK}(?![是为]?{ASK}|岗位|职位|职级|薪酬|职称|手机|邮箱|工资|地址|电话|工号|名字|姓名|字段|格式|示例|脱敏)'
            r'([\u3400-\u9fff]{2,4})(?=[ ,。;、!?\t\r\n|]|$)'),
    ('地址',rf'(?:收货地址|住址|家庭住址|寄送地址|联系地址|现住址|居住地址){MARK}([^,;。\r\n\t|]{{1,68}}(?:街道|巷|路|弄|区|街|村|镇|小区|号楼)[^,;。\r\n\t|]{{0,44}}\d{{1,6}}(?:号|栋|幢|层|室|单元)[^,;。\r\n\t|]{{0,16}})'),
    ('职级',ROLE),
    ('薪资',r'(?<!\d)(\d{1,2} *薪)(?![资酬水])'),
]
RULES = [(kind,re.compile(pattern,re.I)) for kind,pattern in LABELS]
RULES.extend((kind,re.compile(p)) for kind,p in lex.CASED_CONTACTS)
ORDER_RE = re.compile(ORDER,re.I)
VIEW_HINT = re.compile(rf'{lex.vocabulary(lex.PERSONAL)}|{GRADE}|{OTP}|邮箱|手机|身份证|电话|经办人|工号|银行卡|车牌|职等|@|\[at\]|\(at\)|\d{{3}}|[一幺][零〇一二三四五六七八九]{{4}}',re.I)

def spans(text):
    for label,pattern in RULES:
        for hit in pattern.finditer(text):
            a,b=hit.span(1)
            if label=='证件' and ORDER_RE.search(text[max(0,a-32):a]):
                continue
            yield a,b,label

# Unfamiliar values, broken tables and partial substitutions must never
# fall back to the original. Keep ordinary definitions, questions and counts.
PLACEHOLDER = r'\[(?:职级|薪资|姓名|手机|电话|地址|证件|身份证|邮箱|账户|银行卡|凭证|验证码|车牌|信息|可疑行|可疑表格|底价|内部词|密钥|私钥|令牌|多人信息|商业敏感内容|客户编号|出生日期|单位)已隐藏\]'
PAY_HINT = (r'(?:薪资|工资|薪酬|奖金|年薪|月薪|年包|总包|底薪|薪水|涨薪|调薪|'
            r'到手|实发|净薪|年收入|月收入|股权(?:奖励|激励)|股票期权|每个?月(?:大概|大约)?(?:赚|领|拿)|'
            r'绩效奖?|年终奖|津贴|提成|补贴|分红|加薪|薪金|薪俸|工资性收入|'
            r'(?:试用期|转正后|入职后)(?:待遇|给到|给|实际|税前|税后|为|是|约|每个?月|每年| ){0,10}(?=[¥￥$人民\d])|'
            r'salary|compensation|base[ _-]pay|bonus|stock[ _-]awards?)')
PAY_HINT = rf"(?:{lex.FIELDS['薪资']}|{PAY_HINT})"
PAY_NUMBER = (r'(?<![a-z0-9.])(?:(?:人民币|RMB|CNY|USD|[¥￥$€£]) *\d+|'
              r'\d{1,12}(?:[., ]\d{1,6}){0,4} *(?:[kw](?![a-z])|万|千|百|元|圆|块|股|薪|美元|人民币)|'
              r'[一二三四五六七八九十两壹贰叁肆伍陆柒捌玖拾][零〇一二两三四五六七八九十百千万亿点壹贰叁肆伍陆柒捌玖拾佰仟萬]{0,14}[千万百仟萬佰元圆块]|'
              r'\d{3,12}(?!\d|[ .]*(?:年|月|期|条|行|人|个|次|项|页|字|%|份|家|组|张|位|毫秒|[a-z]|月)))(?!\d)')
ROLE_UNCLEAR = (rf'''{GRADE}(?:[ "'\x60*“”]{{0,5}}(?:[:=]|为|是|叫|is |->)| +)[ "'\x60*“”「『《【（(]{{0,8}}'''
                rf'(?!{lex.ROLE_META}|(?:是|为|is\b) *#|(?:job|employee) +(?:title|position|grade|level) *[:=] *#|[是为]?{ASK}|[#,;|\[\s]|$|划分|介绍|规则|代码示例|说明|体系|和|与|相关|薪酬|工资|职级|年薪|月薪|薪资|姓名|备注|手机|邮箱|编号)[a-z0-9\u3400-\u9fff]')
PARTIAL = (rf'(?:{GRADE} *(?:为|是|:|=) *\[(?:姓名|地址|账户|电话|手机)已隐藏\]'
           r'|\[职级已隐藏\] *[\u3400-\u9fff]{0,9}(?:代表|合伙人|设计师|专员|科学家|顾问|专家|工程师|架构师|主管|经理|总监|档|岗)'
           r'|(?:市场|销售|运营|开发|财务|法务|工程|技术|产品|执行|人力资源|集团|高级|资深)\[职级已隐藏\]'
           r'|\[(?:薪资|电话|手机|邮箱|证件|身份证)已隐藏\]'
           r'(?:[_.+\-]?[a-z0-9]{1,20}(?![a-z0-9])|[ .\-]{0,3}\d{2,}|[\u3400-\u9fff]{0,8}(?:工程师|主管|经理|总监|专家|架构师|专员|研究员|负责人|分析师))'
           r'|[a-z0-9._+\-]+ *@ *\[|[a-z0-9._+\-]+ *\[(?:邮箱|电话|手机)已隐藏\] *@)')
MALFORMED = (r'(?:手机(?:号码?)?|电话|身份证(?:号码?)?|证件号|邮箱(?:地址)?|电子邮件|动态口令|验证码|核验码)'
             r' *(?:为|是|:|=)? *[+(\-]?(?:[0-9零〇一二三四五六七八九]{3,}[ _./·\-*]*[0-9零〇一二三四五六七八九]{2,}|[a-z0-9._%+\-]{1,90} *@)')
PAY_TABLE = r'(?:薪资|工资|薪酬|职级|薪水|工资单|薪金)(?:表|明细|清单|一览|列表|数据|详情|如下|构成|组成|分别为)'
PAY_QUESTION = rf'(?:\b(?:what is|how much is) +(?:(?:the|my|his|her|their) +)?{PAY_HINT} *[?]?$|{PAY_HINT}[^,。;!?\n]{{0,12}}(?:多少|具体数额|什么范围|几万|多少钱|how much)[^,。;!\n]{{0,5}}$)'
ROLE_QUESTION = rf'(?:\bwhat is +(?:(?:the|my|his|her|their) +)?)?{GRADE} *(?:是|为)? *(?:什么|多少|哪一级|几级|[?]) *[?。]?$'
NEXT_FIELD = r'''[ "'\x60*“”]{0,5}(?:是|为|如下|见下|分别为)? *(?:[:=]|如下[。.]?) *[*\x60]* *$'''
ROLE_REPLY = r'''^[a-z0-9\u3400-\u9fff ·•_./+\-()「」【】“”‘’"'*\x60]{1,48}[。.]?$'''
UNKNOWN_REPLY = r'(?:unknown|unavailable|not (?:known|provided|available)|no data|undisclosed|n/a)|不清楚|不确定|不知道|无法|待定|未提供|没有|未公开|不详|^收到|^好的|怎么|如何|请问|待确认'
COUNTS = r'(?:\d{1,4}(?:,\d{3})*(?:\.\d+)? *(?:%|万?条|万?行|人次?|个|次|项|页|字|份|家|组|张|位|毫秒|年(?:度)?))'
CHECKS = dict(marker=PLACEHOLDER,pay=PAY_HINT,money=PAY_NUMBER,grade=ROLE_UNCLEAR,
              partial=PARTIAL,broken=MALFORMED,table=PAY_TABLE,payAsk=PAY_QUESTION,
              gradeAsk=ROLE_QUESTION,count=COUNTS,
              nextPay=PAY_HINT+NEXT_FIELD,nextGrade=GRADE+NEXT_FIELD,
              nameUI='^'+NAME_UI+'$',
              gradeConflict=r'\[(?:姓名|地址|账户|手机|电话|证件|身份证)已隐藏\]',
              headerOnly=r'^(?:备注|说明|编号|序号|项目|部门|日期|时间|年份|年度|单位|数量|人数|占比|比例|描述|用途|含义|定义|状态|规则|范围|内容|示例|类别|类型|条件|结果|名称|取值|值|标准|金额|合计|notes?|description|status|date|value|type|id|department|count|year|[-: ]+)$',
              bareAmount=r'^["\x27]?(?:\d{3,12}|\d{1,3}(?:[ ,]\d{3})+)(?:\.\d{1,2})?["\x27]?$',
              roleReply=ROLE_REPLY,unknownReply=UNKNOWN_REPLY,
              roleHint=GRADE,
              tail=r'\[职级已隐藏\](?: *\((?!\[职级已隐藏\])[^)]{1,28}\)| *[a-z]{2,}|[_.+\-][a-z0-9]{1,20}|[\u3400-\u9fff]{1,8}级)',
              other=r'采购|报价|成本|预算|单价|订单|发票|合同金额|销售额|营业额|营收|票价|报销|差旅',
              amountCell=r'(?:^|[\t|;,]| {2,})\s*(?:[¥￥$]|人民币|RMB|USD)?\s*[\d零〇一二两三四五六七八九十][\d零〇一二两三四五六七八九十百千万亿., ]{0,20}(?:[kw]|万?元|股|美元|人民币|份)(?:[ /年月]*)?(?:$|[\t|;,]| {2,})',
              row=r'@|[0-9]{3,}|(?:[a-z]{1,4}[- ]?\d{1,2}|[零一二三四五六七八九十百两\d.]+[万千元]|总监|经理|工程师|研究员|主管|架构师|专员|首席\w{1,5}官)(?![a-z0-9])')
RX = {k:re.compile(v,re.I) for k,v in CHECKS.items()}

def broken_row(line):
    return bool(RX['row'].search(line)) and not re.match(r'^(?:注[: ]|备注[: ]|说明[: ]|〔来源)',line.strip())

def suspect(line, pay_answer=False, grade_answer=False):
    clean=RX['marker'].sub('#',line)
    if RX['partial'].search(line) or RX['grade'].search(clean) or RX['broken'].search(clean):
        return True
    if (grade_answer or RX['roleHint'].search(clean) or RX['pay'].search(clean)) and RX['tail'].search(line):
        return True
    if grade_answer and RX['gradeConflict'].search(line):
        return True
    if grade_answer and RX['roleReply'].fullmatch(clean.strip()):
        if not RX['unknownReply'].search(clean):
            return True
    if pay_answer or RX['pay'].search(clean):
        active=pay_answer
        for part in re.split(r'[,;。](?!\d)',clean):
            active = active or bool(RX['pay'].search(part))
            if active and not RX['other'].search(part) and RX['money'].search(RX['count'].sub(' ',part)):
                return True
    return False

def finish(text,pay_answer=False,grade_answer=False,pay_table=False):
    """Check the already masked result before it can be stored or published."""
    if not text or text in ('[正文未保存]','[多人信息已隐藏]'):
        return text
    # A second detector also covers legacy records and partial primary matches.
    s=fold(text)
    extra=list(spans(s))
    if extra:
        text=redact(text,extra=extra)
    lines=text.splitlines(keepends=True)
    out=[]
    for raw in lines:
        line=raw.rstrip('\r\n')
        v=fold(line)
        if suspect(v,pay_answer,grade_answer) or (pay_table and RX['money'].search(RX['count'].sub(' ',v)) and not RX['other'].search(v)):
            out.append('[可疑行已隐藏]'+raw[len(line):])
        else:
            out.append(raw)
        if v.strip():
            pay_answer=bool(RX['nextPay'].search(v))
            grade_answer=bool(RX['nextGrade'].search(v))
        if not v.strip():
            pay_table=False
        if RX['table'].search(v):
            pay_table=True
    return ''.join(out)

def finish_pair(q,a):
    tail=fold(q).strip()[-64:]
    pay=bool(RX['payAsk'].search(tail) or RX['nextPay'].search(tail))
    grade=bool(RX['gradeAsk'].search(tail) or RX['nextGrade'].search(tail))
    return finish(q),finish(a,pay,grade,bool(RX['table'].search(tail)))


def field_conflicts(s,ranges,specific,terms):
    """Check salary and role context before unrelated spans hide a cue."""
    if not lex.EMPLOYMENT_RX.search(s):
        return []
    blocked=[(a,b) for a,b,k in ranges if k not in ('薪资','职级','可疑行','可疑表格')]
    if terms:
        blocked.extend(m.span(1) for m in terms.finditer(s))
    if not blocked:
        return []
    # Select only lines on which the cue was touched, in source coordinates.
    blocked.sort()
    spans=sorted(specific)
    result=[]
    i=j=offset=0
    for line in s.splitlines(keepends=True):
        body=line.rstrip('\r\n')
        end=offset+len(body)
        while i<len(blocked) and blocked[i][1]<=offset:i+=1
        while j<len(spans) and spans[j][1]<=offset:j+=1
        if i<len(blocked) and blocked[i][0]<end:
            cue=lex.EMPLOYMENT_RX.search(body)
            if cue and suspect(body):
                typed=[]
                for index in range(j,len(spans)):
                    a,b,k=spans[index]
                    if a>=end:break
                    if k in ('职级','薪资','可疑表格','可疑行'):
                        typed.append((max(0,a-offset),min(len(body),b-offset),k))
                if suspect(redact(body,extra=typed)):
                    result.append((offset,end,'可疑行'))
        offset+=len(line)
    return result
