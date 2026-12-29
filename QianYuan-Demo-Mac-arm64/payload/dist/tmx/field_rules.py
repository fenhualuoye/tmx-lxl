"""Concrete fields in folded text. Returns offsets only. No classification or alert decisions."""
import re
import basic_guard
import audit_lexicon as lex
from privacy import profile_rows, PROFILE_SAFE

# Share the compact, full-cell patterns with the browser (see sync_payroll.py).
# Keep the vocabulary limited to roles and compensation, not generic financial figures.
ROLE_HEADER = (r'(?:(?:公司|员工|高管|管理层|高级管理人员|高层|岗位|人员|现任)?'
               r'(?:职级|职务|职等|职称|职位|岗位|岗位等级|级别)(?:名称|序列|代码)?|'
               r'(?:executive|employee|job|pay)(?:title|position|role|grade|level)|position|grade)')
EQUITY = (r'(?:股权激励|股权奖励|股权薪酬|股权收益|股权价值|股票激励|股票期权|期权激励|期权价值|'
          r'限制性股票(?:单位)?|长期激励|激励奖金|绩效奖(?:金)?|现金奖励|福利津贴|福利补贴|'
          r'(?<![a-z])(?:equity[ _-]+(?:incentives?|awards?|compensation)|stock[ _-]+(?:awards?|options?)|rsus?)(?![a-z]))')
TOTAL_PAY = r'(?:总(?:薪资|薪酬|报酬|工资|包)|(?:年度?|月度?|个人|税[前后])总收入|薪酬总额|薪资总额|工资总额|综合年薪|基本年薪)'
PAY_HEADER = (r'(?:(?:员工|实际|具体|个人|高管|税前|税后|每月|每年|年度?|月度?|季度?|年终|'
              r'基本|固定|现金|浮动|绩效|总计?|综合|合计|应发|实发|到手){0,4}'
              rf'(?:{EQUITY}|{TOTAL_PAY}|薪资|薪水|薪酬|薪金|工资|年薪|月薪|奖金|年终奖|总包|年包|'
              r'收入|底薪|基本薪|薪|报酬|津贴|补贴|分红|股权|期权|RSUs?)(?:金额|价值|折现|合计|总计)?'
              r'(?:/?(?:人民币|万元|万|元|美元|股|份|RMB|CNY|USD))?(?:/(?:月|年))?|'
              r'(?:monthly|yearly|annual|total|base|cash|gross|net|executive|performance){0,4}'
              r'(?:salary|pay|bonus|income|compensation|remuneration|(?:pay|compensation)package|equity(?:incentives?|awards?|compensation)?|'
              r'stock(?:awards?|options?)|rsus?|allowances?|incentives?)(?:usd|rmb|cny)?)')
ROLE_COLUMN = re.compile(ROLE_HEADER,re.I)
PAY_COLUMN = re.compile(PAY_HEADER,re.I)
EXEC = (r'(?:首席(?:执行|财务|技术|运营|信息|人力资源|营销|战略|风险|投资|产品|法务|数据|安全|数字)官|'
        r'(?:人力资源|财务|技术|运营|营销|销售|研发)总监|副?董事长|副?总经理|副?总裁|'
        r'(?<![a-z0-9])(?:CEO|CFO|CTO|COO|CHRO|CIO|CMO|CPO|CSO|CRO|CISO|CDO|'
        r'chief +(?:executive|financial|technology|operating|human +resources|information|marketing) +officer)(?![a-z0-9]))')
EXEC_VALUE = rf'{EXEC}(?: *[(（] *{EXEC} *[)）])?'
EXECUTIVE = re.compile(EXEC_VALUE,re.I)

# A field name alone, a policy example, a plain budget or a list price isn't a value.
PAY = (r'(?:年薪|月薪|周薪|日薪|时薪|基本薪|薪水|工资|薪酬|薪资(?:待遇|范围|水平)?|底薪|'
       r'涨薪到|调薪至|每个?月(?:实际|大概|大约)?(?:领到|拿到手|到手|拿到|拿|领|赚)|实际到手|实发金额|净薪|'
       r'绩效奖金?|补贴|提成|津贴|股票归属金额|年终分红|薪金|签字费|签约奖|餐补|房补|交通补助|'
       rf'年终奖|奖金|{TOTAL_PAY}|{EQUITY}|实发工资|税[前后]收入|年收入|月收入|年包|到手工资|月到手|实际收入|'
       r'\b(?:salary|base[ _-]pay|compensation|annual[ _-]salary|monthly[ _-]salary|bonus)\b)')
PAY = rf"(?:{lex.FIELDS['薪资']}|{PAY})"
PAY_CONTEXT = re.compile(PAY,re.I)
PAY_PERIOD = r'(?:合计|总计|区间|范围)?(?: *\((?:每?[年月]|税[前后]|折算|折合|估值|(?:万?元|人民币|美元|CNY|RMB|USD)(?:/[年月])?)\))?'
FLOOR = (r'(?:(?:投标|招标|竞标|采购|谈判|交易|保)?底价|标底|投标价|'
         r'(?:内部|保密|非公开|未公开|最低)(?:采购价|合同金额|报价|成本价)|'
         r'(?:投标|谈判)(?:最低|最多)(?:能给到|给到|能让到|可接受)|\b(?:bid|floor) price\b)')
GRADE = (r'(?:职级|职务|职等|职称|职位|岗位级别|岗位等级|岗位(?:名称|序列|代码)?|公司级别|员工级别|'
         r'\b(?:job[ _-]?(?:title|level|grade)|pay[ _-]?grade)\b)')
GRADE = rf"(?:{lex.FIELDS['职级']}|{lex.FIELDS['职位']}|{GRADE})"
# Limited connectors keep matching local to the field, including quoted JSON, Markdown and lists.
JOIN = (r'''[ "'\x60*“”]{0,8}(?:[:=]|->)?[ "'\x60*“”]{0,8}'''
        r'(?:(?:调整为|大概是|大约|约为|达到|为|是|有|约|达|在|标准|金额|税前|税后|'
        r'每月|每年|到手|is\b)[ ]{0,4}){0,4}[:=]?[ ]{0,4}(?:\r?\n[ ]{0,4})?[“"‘\x27]?')
CURRENCY = r'(?:US[$]|HK[$]|[¥￥$€£]|人民币|美元|澳元|USD|CNY|RMB|EUR|GBP|HKD|SGD|AUD|CAD)'
NUMBER = r'(?:\d{1,3}(?:[, \u00a0\u202f]\d{3})+|\d+)(?:\.\d+)?'
UNIT = r'(?:万(?:\d{1,4}(?:千|百)?)?|千(?:\d{1,3}百?)?|百|[kw](?![a-z]))'
CN_NUMBER = r'[零〇一二两三四五六七八九十百千万亿]{2,18}'
VALUE = (rf'(?:{CURRENCY} *)?(?:{NUMBER}(?: *{UNIT})?|{CN_NUMBER})'
         rf'(?: *(?:元|人民币|美元|澳元|USD|CNY|RMB))?')
AMOUNT = (rf'{VALUE}(?: *(?:-|~|～|—|–|至|到) *{VALUE})?'
          r'(?: *[x×*·] *\d{1,2}(?: *薪)?)?')
# The value must stop before a field separator or prose, never in a year or test count.
BOUNDARY = r'(?![\d.]*(?:年版|年度|年报)|\d|[ ]*(?:个字段|个样本|条|行|次|人|个案例|%|页|版本|年[0-9]))'
CODE = r'(?:[a-z]{1,5}[ .-]?\d{1,2}(?:[.-]\d{1,2})?[a-z]?|\d{1,2}(?:级|等)?|[一二三四五六七八九十]{1,3}级)'
TITLE = (r'(?:[正副](?:科|处|厅|局|部|股)级|(?:基层|中层|高层)(?:管理|技术)(?:岗|人员|干部)|'
         r'(?:初级|中级|高级|资深|首席|副|技术|产品|运营|研发|销售|人事|财务|区域|部门|项目|总|'
         r'执行|集团|公司|市场|软件|开发|后端|前端|数据|业务|行政|人力资源|管理岗?){0,5}'
         r'(?:工程师|主管|经理|总监|专员|助理|总裁|董事长|董事|架构师|研究员|顾问|负责人|组长|'
         r'专家|总工|主任|技术员)级?|初级|中级|高级|资深|专家级|管理层|员工级|'
         r'\b(?:(?:junior|senior|staff|lead|chief|principal|software|product) +){0,3}'
         r'(?:engineer|manager|director|analyst|developer|consultant|executive|VP|CEO|CTO|CFO)\b)')
GRADE_VALUE = rf'(?:{EXEC_VALUE}|{TITLE}(?: *{CODE})?|{CODE})(?![a-z0-9])'
PAY_CELL = rf'{AMOUNT}(?: *(?:股|份|/(?:月|年)))?'
PAY_NUMBER = re.compile(PAY_CELL,re.I)
RULES = [
    ('薪资', re.compile(rf'{PAY}{PAY_PERIOD}{JOIN}(?P<value>{AMOUNT}){BOUNDARY}',re.I)),
    ('底价', re.compile(rf'{FLOOR}{JOIN}(?P<value>{AMOUNT}){BOUNDARY}',re.I)),
    ('职级', re.compile(rf'{GRADE}{JOIN}(?P<value>{GRADE_VALUE})',re.I)),
    ('薪资', re.compile(rf'(?<!\d)(?<!\d[.,])(?P<value>{AMOUNT})(?= {{0,3}}(?:的?{PAY}|[/／](?:个?月|年|天|小时)))',re.I)),
]
ID = re.compile(r'(?<!\d)\d{6}[ -]?(?:(?:\d{4}[ -]?\d{2}[ -]?\d{2})[ -]?\d{3}[ -]?[\dXx]|\d{2}[ -]?\d{2}[ -]?\d{2}[ -]?\d{3})(?!\d)')
ORDER = re.compile(r'(?:订单号|工单号|物流单号|order[ _-]?id|tracking[ _-]?id)\s*[:=#]?\s*$',re.I)
SHORT_GRADE = re.compile(r'(?<![A-Za-z0-9_.])(?:P|M|L|IC)\d{1,2}(?:[.-]\d{1,2})?(?![A-Za-z0-9_.])')
SKU_CONTEXT = re.compile(r'(?:版本|设备|型号|芯片|优先级|故障|严重性|苹果|Apple|MacBook) *$',re.I)
SKU_AFTER = re.compile(r' *(?:故障|问题|告警|事故|芯片|处理器|Max\b|Ultra\b|Pro\b|Mac\b|笔记本)',re.I)
HEADERS = [(re.compile(rf'(?:公司|员工|岗位)?(?:{GRADE}|级别|grade)',re.I),'职级'),
           (re.compile(rf'(?:员工|实际|具体|个人|基本|税[前后]|月度?|年度?)?(?:{PAY}|薪|收入)(?:万元|元)?',re.I),'薪资'),
           (re.compile(FLOOR,re.I),'底价'),
           (re.compile(r'(?:员工姓名|名字|姓名|联系人|获奖者|代表人物|full[ _-]?name)',re.I),'姓名'),
           (re.compile(r'(?:居民)?(?:身份证(?:号码?)?|证件号码?|id[ _-]?(?:card|number))',re.I),'证件'),
           (re.compile(r'(?:手机(?:号码?)?|联系电话|电话|手机号码|联系方式|phone|mobile)',re.I),'电话'),
           (re.compile(r'(?:工作|个人|企业|公司|电子)?(?:邮箱|邮箱地址|邮件地址|电邮|e-?mail)',re.I),'邮箱'),
           (re.compile(r'(?:员工号|工号|员工编号|employee[ _-]?id)',re.I),'证件'),
           (re.compile(r'(?:车牌号?|license[ _-]?plate)',re.I),'车牌'),
           (re.compile(basic_guard.OTP,re.I),'验证码'),
           (re.compile(r'(?:银行卡号?|银行账号|工资卡|bank[ _-]?account)',re.I),'账户')]

def header(cell):
    label = re.sub(r'\([^)]*\)', '',cell.strip(' *"~\x27\x60')).strip()
    compact = re.sub(r'[\s*_~\x60-]', '',label)
    mapped=lex.column(label) or lex.column(compact)
    if mapped:return mapped
    if ROLE_COLUMN.fullmatch(compact):
        return '职级'
    if PAY_COLUMN.fullmatch(re.sub(r'^(?:19|20)\d{2}', '',compact)):
        return '薪资'
    return next((kind for rexp,kind in HEADERS if rexp.fullmatch(label)),None)

def cells(line,sep):
    if sep=='  ':
        pos=0
        for m in re.finditer(' {2,}',line):
            if line[pos:m.start()].strip():
                yield pos,line[pos:m.start()]
            pos=m.end()
        if line[pos:].strip():
            yield pos,line[pos:]
        return
    if sep==',' and '"' in line:
        # Iterate CSV cells without losing the original offsets of quoted values.
        for m in re.finditer(r'(?:^|,)[ ]*("(?:[^"]|"")*"|[^,]*)',line):
            yield m.start(1),m[1]
        return
    pos=0
    for cell in line.split(sep):
        if sep!='|' or cell.strip() or (pos and pos+len(cell)!=len(line)):
            yield pos,cell
        pos+=len(cell)+1

def separator(line):
    return next((x for x in ('\t','|',';','  ',',') if x in line),None)

def columns(s):
    """Preserve cells when aligned, withhold the entire affected table on misalignment."""
    previous=None
    broken=False
    offset=0
    rows=s.splitlines(keepends=True)
    profiles=profile_rows(s)
    for index,row in enumerate(rows):
        line=row.rstrip('\r\n')
        base=offset
        offset+=len(row)
        if base in profiles:
            previous=None
            broken=False
            _,a,b,kind=profiles[base]
            if kind and b>a and not PROFILE_SAFE.fullmatch(s[a:b]):
                yield a,b,kind
            continue
        sep=previous[0] if previous and previous[0] in line else separator(line)
        if previous and sep!=previous[0] and line.strip():
            if basic_guard.broken_row(line):
                yield previous[2],base+len(line),'可疑表格'
                broken=True
                continue
        if not sep:
            previous=None
            broken=False
            continue
        parts=list(cells(line,sep))
        kinds=[header(v) for _,v in parts]
        # A vertical table has the field in the first column and the value in the second.
        if len(parts)==2 and kinds[0] in ('职级','薪资','底价') and not kinds[1]:
            value=parts[1][1].strip()
            pattern=GRADE_VALUE if kinds[0]=='职级' else PAY_CELL
            uncertain=(kinds[0] in ('职级','薪资') and value and not basic_guard.RX['headerOnly'].fullmatch(value)
                       and not basic_guard.RX['marker'].fullmatch(value))
            known=bool(re.fullmatch(pattern,value,re.I))
            if uncertain and not known and index+1<len(rows) and sep in rows[index+1]:
                following=list(cells(rows[index+1].rstrip('\r\n'),sep))
                first=following[0][1].strip() if following else ''
                if not header(first) and not (first and basic_guard.RX['headerOnly'].fullmatch(first) and not re.fullmatch('[-: ]+',first)):
                    # The second cell might instead be an unknown column name.
                    # Carry that ambiguity into the following rows.
                    previous=sep,kinds,base
                    broken=True
                    yield base,base+len(line),'可疑表格'
                    continue
            if uncertain or known:
                at=base+parts[1][0]+len(parts[1][1])-len(parts[1][1].lstrip())
                yield at,at+len(value),kinds[0]
                continue
        if len(parts)>1 and any(kinds) and all(len(v)<64 and (kind or not re.search(r'[\d@:]',v))
                                               for kind,(_,v) in zip(kinds,parts)):
            previous=sep,kinds,base
            broken=False
            continue
        if not previous or sep!=previous[0]:
            previous=None
            # Some pasted executive rows omit their header. Require an explicit
            # executive role and multiple numeric cells, never arbitrary budgets.
            if sep in ('\t','|') and len(parts)>=3 and EXECUTIVE.fullmatch(parts[0][1].strip()):
                amounts=[(pos,v) for pos,v in parts[1:] if PAY_NUMBER.fullmatch(v.strip())]
                if len(amounts)>=2:
                    for pos,v in [parts[0],*amounts]:
                        at=base+pos+len(v)-len(v.lstrip())
                        yield at,at+len(v.strip()),'职级' if pos==parts[0][0] else '薪资'
            continue
        if broken or len(parts)!=len(previous[1]) or (sep==',' and line.count('"')%2):
            yield previous[2],base+len(line),'可疑表格'
            broken=True
            continue
        if '薪资' in previous[1] and any(
                not kind and (basic_guard.RX['amountCell'].fullmatch(value.strip())
                              or basic_guard.RX['bareAmount'].fullmatch(value.strip()))
                for kind,(_,value) in zip(previous[1],parts)):
            yield previous[2],base+len(line),'可疑表格'
            broken=True
            continue
        for i,(start,cell) in enumerate(parts):
            label=previous[1][i]
            value=cell.strip()
            if label and value and not re.fullmatch(rf'(?:[: -]+|—|暂无|无|N/A|{basic_guard.PLACEHOLDER})',value,re.I):
                at=base+start+len(cell)-len(cell.lstrip())
                yield at,at+len(value),label

def inline(s):
    yield from basic_guard.spans(s)
    if PAY_CONTEXT.search(s):
        for m in EXECUTIVE.finditer(s):
            yield *m.span(),'职级'
    for kind,rx in RULES:
        for m in rx.finditer(s):
            value=m['value']
            if '\n' in s[m.start():m.start('value')]:
                if re.match(r'\d{1,3}[.)、](?!\d)',s[m.start('value'):m.end()+2]):
                    continue  # A numbered list after a heading is not a salary.
                if re.search(r'[\t|,]',s[s.rfind('\n',0,m.start())+1:m.start()]):
                    continue  # A header in the last column cannot label the first data cell.
            if kind in ('薪资','底价') and re.fullmatch(r'(?:19|20)\d{2}',value) and s.startswith('年',m.end()):
                continue
            yield *m.span('value'),kind
    for m in SHORT_GRADE.finditer(s):
        prefix=s[max(0,m.start()-32):m.start()]
        if re.search(r'(?:会议室|会议厅|房间|教室|机房|楼栋|工位|(?:meeting |conference )?room) *(?:编号|号码|号)? *(?:是|为|在|is|[:=#])? *$',prefix,re.I):
            continue
        if not SKU_CONTEXT.search(prefix[-18:]) and not SKU_AFTER.match(s,m.end()):
            yield *m.span(),'职级'
    for m in ID.finditer(s):
        if not ORDER.search(s[max(0,m.start()-30):m.start()]):
            yield *m.span(),'证件'
    yield from columns(s)

DIRECT = [(re.compile(label,re.I),kind,re.compile(GRADE_VALUE if kind=='职级' else AMOUNT,re.I))
          for label,kind in ((GRADE,'职级'),(PAY,'薪资'),(FLOOR,'底价'))]
ASK=re.compile(r'(?:多少|什么|哪[个一]级|几级|几元|多少钱|[?:])\s*$')
LEADING=re.compile(r'^[\s>*]*(?:(?:为|是|约|大约|约为|预计|大概|税前|税后|合计|[:=]) *){0,4}')

def pair_spans(question,answer):
    """Associate a short numerical answer or exact repeated value, never the entire turn."""
    ranges=[list(inline(question)),list(inline(answer))]
    tail=question.rstrip()[-48:]
    if ASK.search(tail):
        matches=[(m.end(),kind,pattern) for field,kind,pattern in DIRECT for m in field.finditer(tail)]
        if matches:
            pos,kind,pattern=max(matches,key=lambda t:t[0])
            relevant=re.fullmatch(r'(?:具体|大概|大约|约|究竟|为|是|有|分别是|每月|每年|多少|什么|哪[个一]级|几级|几元|元|钱|[?: ])*',tail[pos:])
            m=relevant and pattern.match(answer,LEADING.match(answer).end())
            if m and not re.match(r' *(?:条|行|个|次|年[0-9]|%)',answer[m.end():]):
                ranges[1].append((*m.span(),kind))
    # Protect values echoed without the field name, including repeated rows in the other side.
    seen={}
    for s,spans in zip((question,answer),ranges):
        for start,end,kind in spans:
            v=s[start:end].strip()
            if kind in ('薪资','底价','职级') and len(v)<=64 and (len(v)>=4 or re.search(r'[万千kKwW]',v)):
                seen[v]=kind
                n=re.fullmatch(rf'(?:{CURRENCY} *)?({NUMBER}) *(?:元|人民币|美元|澳元|USD|CNY|RMB)?',v,re.I)
                if n and len(n[1].replace(',',''))>=4:
                    seen[n[1]]=seen[n[1].replace(',','')]=kind
    if len(seen)<=128:
        for s,spans in zip((question,answer),ranges):
            for v,kind in seen.items():
                for m in re.finditer(r'(?<![A-Za-z0-9])'+re.escape(v)+r'(?![A-Za-z0-9])',s):
                    spans.append((*m.span(),kind))
    return ranges
