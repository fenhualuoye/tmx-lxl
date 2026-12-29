"""Offline recognition on one question and its answer. No document logging."""
import re
import json
import subprocess
import sys
import local_ner
import basic_guard
import audit_lexicon as lex
from field_rules import pair_spans
from collections import Counter
from math import sqrt
from pathlib import Path
from privacy import fold,redact,delimit_masked_fields,explicit_profile_keys,mask_name_columns

NATIVE = Path(__file__).resolve().with_name("qy-entities")

# A small, local example-based text classifier. Character features handle unsegmented Chinese.
SENSITIVE=(
'明天并购对方公司的计划还没有官宣，请限管理层传阅','收购标的和交易对价都不能让外面知道','底价只能给采购负责人看，别让供应商知道',
'我们的最低可接受报价和供应商折扣不能发给客户','下次投标的保底价格请不要外传','这笔生意最多能让几个百分点，别告诉对方',
'内部毛利率和真实成本在签约之前绝不能透露','董事会刚刚通过的裁员名单不要公开','把尚未发布的研发路线图仅发给核心成员',
'新品上线前先保密，团队之外不要说','这份名单只在我们两个人之间流转','这笔钱能谈到多少千万别让客户知道',
'这批货的进价只有自己人知道','还没对外披露的财报数字仅供内部参考','合同谈判我们最多肯出这个数，不要给卖家看',
'项目真正的代号和配方不允许传给其他团队','请按保密协议限制流转，严禁转发','Do not disclose the acquisition plan before announcement',
'Our walk away price is not for the customer','Keep this confidential between us until launch','Unannounced deal terms are for internal use only')
PUBLIC=(
'介绍墨尔本的旅游景点，帮我排一个五天的行程','请问如何计算毛利率和成本','请解释什么是保密协议，如何保护商业机密',
'客户已经公开的产品价格可以在官网查看','如何写一份通用的报价模板','如何设置邮箱密码和登录令牌','把会议时间发给所有同事',
'测试数据不包含任何真实信息','请计算十七乘二十三，回复一个水果名','介绍公开财报，核对上市公司年报',
'How do I calculate a public price?','Please share a list of tourist attractions','Prepare an estimate for website design',
'请不要访问文件邮件或联网，只回复一个颜色名','列出订单导出失败的可能原因','请帮我编写银行客户培训材料')
def features(s):
    s=re.sub(r'\d+','#',s.lower())
    s=re.sub(r'[^\w#]','',s)
    return Counter(s[i:i+n] for n in (2,3) for i in range(len(s)-n+1))

def unit(s):
    c=features(s)
    length=sqrt(sum(v*v for v in c.values())) or 1
    return {k:v/length for k,v in c.items()}

PROTOTYPES=[[unit(t) for t in corpus] for corpus in (SENSITIVE,PUBLIC)]
def score(s):
    vec=unit(s)
    return tuple(max(sum(vec.get(k,0)*v for k,v in x.items()) for x in group) for group in PROTOTYPES)

HARD=re.compile(r'严禁外传|不得外传|不要外传|别外传|不可外传|禁止外传|仅限内部|仅供内部|内部绝密|内部机密|不要对外|尚未披露|不对外公开|只限.{0,8}传阅|不得披露|禁止转发|不能.{0,8}(?:客户|供应商|对手|外人|对方).{0,6}知道|(?:别|禁止|不许|不要|不能|不得).{0,12}(?:透露|泄露|泄漏|转发给|告诉对方|对外说|给外人看|让.{0,6}知道)|\b(?:strictly confidential|do not (?:share|disclose)|under nda|internal use only|trade secret|not for distribution|off the record)\b',re.I)
BUSINESS=re.compile(r'底价|底线|成本价|采购价|投标价|标底|进价|利润率|毛利|谈判|报价|收购|并购|竞标|薪酬|工资|配方|源代码|私有算法|裁员|客户名单|项目代号|研发路线|财报|底牌|折扣|融资|股权|定价|新产品|芯片|原型|合同|净利|bid price|floor price|margin|acquisition|merger|payroll|formula|roadmap|walk.away price|salary',re.I)
PRIVATE=re.compile(r'私下|内部|保密|还没|未公开|未发布|未公布|没官宣|下季度|真实|最低|最多|至少|最高|不能|泄密|机密|悄悄|秘密|unannounced|private|secret|confidential|unreleased|undisclosed|upcoming|restricted',re.I)
MONEY=re.compile(r'(?:[¥￥$€]\s*\d|\d+(?:[.,]\d+)?\s*(?:万|亿|元|块|%|美金|人民币|美元|澳元|折|million|billion|USD|AUD)|[一二三四五六七八九十百千几两]+[万亿折]|[0-9]{4,})',re.I)
def confidential(s, decision=None):
    def mark(code):
        if decision is not None:
            decision.append(code)
        return True
    joined=re.sub(r'[ \t\r\n\u3000]+','',s)
    if HARD.search(joined) or HARD.search(s):
        return mark('restricted')
    if BUSINESS.search(s) and (PRIVATE.search(s) or MONEY.search(s)):
        return mark('sensitive_context' if PRIVATE.search(s) else 'financial_context')
    if re.search(r'(?:最高|最低|最多|最少|可以让|咬死|不低于|不能超过|能给到|肯出|多让).{0,18}',s) and MONEY.search(s):
        return mark('limit_amount')
    for part in re.split(r'[\n。！？!?;；]',s):
        if len(part.strip())<5:
            continue
        for i in range(0,len(part),160):
            positive,negative=score(part[i:i+220])
            if positive>=.265 and positive-negative>=.095:
                return mark('similarity')
    return False

SURNAMES='赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗方任袁柳唐罗薛雷贺倪汤殷毕郝邬安常乐于傅齐康伍余顾孟黄萧尹姚邵汪毛禹狄米贝明臧计成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林钟徐邱骆高夏蔡田樊胡凌霍虞万支柯管卢莫房裘缪应宗丁邓郁单杭洪包左石崔程邢裴陆翁段巫焦侯刘詹龙叶黎白赖卓谭冉肖冀阎汪龚温邵邝游解钱郑钟翟侯邱严佟彭曾谢黄覃冼易辛付廖史欧余余曲蓝贾甘邵邱牛闫'
SUR=r'(?:欧阳|司马|上官|诸葛|慕容|夏侯|南宫|尉迟|皇甫|宇文|东方|['+SURNAMES+r'])'
HAN=r'[\u3400-\u9fff]'
LEAD=r'(?:我叫|我是|请找|请问一下|转告|转交|联系|交给|发给|寄给|通知|喊|致电|请|拜托|让|由|与|给|和|找|跟|问|见到|抄送|收件人|谢谢|麻烦|邀请|告诉|咨询|叫做|叫|认识|拜访|对接|及|、)'
TAIL=r'(?=并|将|核对|回复|提交|转交|前往|就在|先生|女士|医生|经理|同学|老师|主任|总监|同事|工程师|博士|教授|律师|收到|收件|负责|签字|安排|审核|确认|参加|审批|联系|接收|处理|跟进|办理|提供|帮忙|见面|开会|报告|下周|明天|今天|昨天|将要|将于|已经|刚才|计划|准备|说|来|去|住|和|与|也|都|给|的|在|是|把|于|等|会|到|要|收|发|及|$|[^\u3400-\u9fff])'
CN_NAME=re.compile(r'(?P<name>'+SUR+HAN+'{1,2}?)'+TAIL)
MARK_NAME=re.compile(LEAD+r'\s*(?P<name>'+SUR+HAN+'{1,2}?)'+TAIL)
SPECIAL=re.compile(r'(?:我叫|名叫|名为|叫做|转交给|联系人是)\s*('+HAN+'{2,4}?)'+TAIL)
COMMON={'计算','介绍','价格','变化','生成','了解','考虑','支持','邮件','方案','未来','安全性','上海','重庆','杭州','南京','北京','天津','广州','深圳','香港','纽约','悉尼','墨尔本','新加坡','中国','美国','澳洲','周日','周末','周一','周二','周三','周四','周五','周六','金额','价格','方案','项目','文件','日期','客户','银行','邮件','地址','订单','明天','今天','昨天','公司','使用','安全','时间','电话','用户','数据','产品','反馈','唐人街','现金','高铁','白天','公司名','名字','工作','要求','客户名','城市','表格','安排','成功','是否','可以','公式','计划','地方','中文','市场','网络','王国','产品名','导出','旅行','地区','系统','方式','方法','版本','自然','黄昏','内部','人员','结果','总计','测试','支持','成本','名单','记录','问题','公司','密码','工具','同步','项目组','澳元','公共','普通','订单号','历史','确认','客户经理','你好','邮箱','数字','一日游','十月','刚刚','代码','合同','白色','水果','红色','安全性','联系人'}
ACTION=re.compile(r'^(?:就在|先生|女士|医生|经理|同学|老师|主任|总监|同事|工程师|博士|教授|律师|负责|签字|明天|昨天|将于|将要|已经|审核|联系|接收|处理|跟进|审批|参加|在|说|住|把|刚才|提交|转交|今天|发来|交付|收到|计划|前往|准备|表示|是|需要|提出|请假|申请|决定|来电|要求|约了|签收|回电|负责)')
ADDRESS=re.compile(r'(?:[\u3400-\u9fff]{2,8}(?:省|市|自治区|区|县|镇|街道)){0,4}[\u3400-\u9fffA-Za-z0-9]{1,12}(?:大街|大道|路|街|巷|弄|小区|公寓|胡同)[ ]*[0-9一二三四五六七八九十百]{1,6}(?:号|弄|栋|幢|楼)(?:[ A-Za-z0-9一二三四五六七八九十百-]{1,9}(?:号|楼|座|栋|幢|层|室|单元|房|门)){0,6}')
EN_ADDR=re.compile(r'\b(?:unit\s+\w+[ ,]+|apt\.?\s+\w+[ ,]+)?\d{1,6}(?:[-/]\d{1,6})?\s+(?:[A-Za-z.-]+[ ]+){1,5}(?:street|road|avenue|drive|lane|boulevard|court|way|st|rd|ave|dr|ln|blvd)\b(?:[ ,]+(?:apt|suite|unit)\.?\s*#?\w+)?',re.I)
EN_NAME=re.compile(r'\b(?:contact|call|ask|email|notify|introduce|to|from|by|meet|cc|mr|mrs|ms|dr)\.?\s+((?-i:[A-Z][a-zA-Z\'-]+(?: [A-Z][a-zA-Z\'-]+){1,2}))\b',re.I)

def native(text):
    """Use Apple's on-device name/address recognizer where installed."""
    if sys.platform != 'darwin' or not NATIVE.is_file():
        return ()
    result = subprocess.run([str(NATIVE)], input=text.encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=5, check=True)
    detections = json.loads(result.stdout)
    if not isinstance(detections, list):
        raise ValueError('invalid detector output')
    return detections


def context_spans(s,entities):
    # Native offsets are UTF-16, Python slicing uses Unicode code points.
    m={0:0}
    cursor=0
    for i,c in enumerate(s):
        cursor+=1+(ord(c)>65535)
        m[cursor]=i+1
    nouns=set()
    streets=[]
    for start,end,kind in entities:
        a,b=m[start],m[end]
        if not a<b:
            raise ValueError('invalid span')
        if kind=='noun':
            nouns.add(a)
        elif kind in ('姓名','地址'):
            if kind=='姓名' and re.search(r'(市场|公园|博物馆|河谷|山谷|峡谷|景区|车站|火车|动物园|美术馆|广场|植物园|海滩|大教堂|大学|小镇|景点) *[(]$',s[max(a-15,0):a]) and s[b:b+1]==')':
                continue
            if kind=='地址':
                streets.append((a,b))
            yield a,b,kind
        else:
            raise ValueError('invalid category')
    for expr in (ADDRESS,EN_ADDR):
        for hit in expr.finditer(s):
            a,b=hit.span()
            # Prefer the detector's precise street boundary over a greedy Chinese prefix.
            start=next((i for i,j in streets if a<=i<b and j>=b),a)
            yield start,b,'地址'
    for expr in (SPECIAL,EN_NAME,MARK_NAME):
        for hit in expr.finditer(s):
            if hit[1] not in NOT_PERSON:
                yield *hit.span(1),'姓名'
    for hit in CN_NAME.finditer(s):
        name=hit[1]
        if name in NOT_PERSON or name.startswith(('明天','明年','周末','今天','下午','上午')):
            continue
        a,b=hit.span(1)
        prior=s[max(0,a-6):a]
        boundary=not prior or prior[-1] in '，,。.！!？?；;：: \n\t、【《（('
        if (boundary and (a in nouns or ACTION.match(s[b:]))) or (a in nouns and ACTION.match(s[b:])):
            yield a,b,'姓名'


# A reply may repeat only the street, omitting the city or number.
ROAD=re.compile(r'(?=(?:^|省|市|区|县|镇|街道|寄到|送到|住在|位于|在|去)([\u3400-\u9fff]{2,8}?(?:大街|大道|路|街|巷|弄|小区|公寓|胡同))(?=\s*[0-9一二三四五六七八九十百]))')
def road_aliases(address):
    for hit in ROAD.finditer(address):
        yield hit[1]
    hit=EN_ADDR.search(address)
    if hit:
        street=re.sub(r'^.*?\d{1,6}(?:[-/]\d{1,6})?\s+(?=[A-Za-z])','',hit[0])
        if len(street)>4:
            yield street


# Look for person roles adjacent to an action, even when word segmentation
# merges the action with the name. Keep boundaries in folded source offsets.
CONTACT=re.compile(r'(?:请联系|请提醒|提醒|请找|转给|交给|联系|转告|通知|麻烦|请让|请跟|请问|请|找|让|由|跟|向|给|叫|邀请|委托|收件人|对接人|负责人)[ :]*')
FOLLOW=re.compile(r'^(?:带队|代收|代签|签收|核对|看一下|看下|碰个面|见个面|碰面|准时|出席|帮我|帮忙|过来|前来|稍后|出发|接手|明早|明晚|后天|下午|上午|今晚|一同|一起|一起去|来取|取件|送件|到场|转发|跟进|报名|处理|发言|开车|填表|接待|协助|回复|查收|搬家|尽快|发送|确认|接收|领取|查验|开会|签署|明天|今天|昨天|下周|将会|已经|可以|本人|并|去|把|来|到|在|负责|说|将|先生|女士|老师|同学|经理|$|[^\u3400-\u9fff])')
NOT_PERSON=COMMON | {'路由器','路由','路由表','麻烦','联系','大家','同事','部门','经理','收件人','管理员','管理','今天','昨天','后天','明早','明晚','今晚','下周','上午','下午','明天','天参','支持','客服','团队','技术','财务','销售','人事','周报','日程','时间','仓库','前台','人员','通知','来自','安排','代收','海报','开会','明天参','今天参','先生','女士','老师','同学','银行','王者荣耀'}
GLUE=r'[ ·•・]{0,3}'
PERSON=re.compile(r'(?P<family>'+SUR+r')'+GLUE+r'(?P<first>'+HAN+r')' + r'(?:'+GLUE+r'(?P<second>'+HAN+r'))?')
AWARD_PERSON=re.compile(r'(?:冠军|亚军|季军|获奖者|得主|优胜者|获奖人|领奖人)(?:分别是|获得者是|为|是|[:：])\s*(?P<person>'+SUR+HAN+'{1,2}?)(?=获得|来自|表示|出席|上台|和|与|及|、|$|[^\u3400-\u9fff])')
ROLE_PERSON=re.compile(r'(?:主持人|主编|作者|署名|撰稿人|执笔人|记者|负责人|编者|签名|发言人|讲师|获奖者|嘉宾|与会者|出自|由)(?:包括|分别是|为|是|有|[:：])? *(?P<person>'+SUR+HAN+'{1,2}?)(?=接[受任]|出席|之手|撰写|执笔|编辑|校对|发言|表示|曾获|和|与|及|、|$|[^\u3400-\u9fff])')
def role_spans(s):
    for match in AWARD_PERSON.finditer(s):
        if match['person'] not in NOT_PERSON and match['person'] not in {'团队','学校','法国','德国','日本','巴西','阿根廷','韩国','意大利','英国','西班牙','队伍','球队','冠军','金牌','队员','一家','一位','学生','女队','男队'}:
            yield *match.span('person'),'姓名'
    for m in ROLE_PERSON.finditer(s):
        if m['person'] not in NOT_PERSON:
            yield *m.span('person'),'姓名'

def contact_spans(s):
    for cue in CONTACT.finditer(s):
        a=cue.end()
        hit=PERSON.match(s,a)
        if not hit:
            continue
        end=hit.end('first')
        # A shared character (e.g. 和) may be the last part of a name.
        # Prefer a full name followed by an unambiguous verb or time phrase.
        options=[hit.end(),end] if hit['second'] else [end]
        if end<len(s) and s[end] not in ' ·•・':
            if s[end:end+2] in ('明天','今天','明早','负责','帮我','确认','核对','处理','代收','见面','开会','带队','参加','老师','先生','经理','女士','下午','上午','下周','已经','签收','回复','查收','安排'):
                options=[end]
        for b in options:
            name=re.sub('[ ·•・]','',s[a:b])
            if name in NOT_PERSON or name.startswith(('明天','今天','周末','昨天','下周')):
                continue
            if FOLLOW.match(s[b:b+12]) or ACTION.match(s[b:b+12]) or re.match(TAIL,s[b:b+12]):
                yield a,b,'姓名'
                break

# Require a numbered unit to distinguish addresses from descriptions of a city.
UNIT=re.compile(r'(?<![0-9])(?:[A-Za-z]|[0-9零〇一二三四五六七八九十百千万两]{1,8}[A-Za-z]?)[ ]{0,3}(?:号院|号楼|单元|号|弄|栋|幢|楼|座|层|室|房|门|期)')
PROPERTY=re.compile(r'[\u3400-\u9fffA-Za-z0-9]{2,32}?(?:大街|大道|胡同|小区|公寓|花园|新村|新苑|家园|公馆|大厦|广场|新城|雅苑|山庄|苑|路|街|巷|弄)')
PLACE_CUE=re.compile(r'寄送至|寄往|寄到|送至|送到|送往|住在|住址为|地址是|地址为|地址在|地点为|地点是|地点在|位于|家在|搬到|前往|邮寄至|配送到|收货地为|快递到|交到|请到|请去')
def property_spans(s):
    for hit in PROPERTY.finditer(s):
        a,b=hit.span()
        # Preserve surrounding prose. Don't strip the first part of a city.
        for cue in PLACE_CUE.finditer(s,a,b):
            if b-cue.end()>=3:
                a=cue.end()
        pos=b
        for _ in range(10):
            gap=re.match(r'^[ -]{0,3}',s[pos:pos+3]).end()
            component=UNIT.match(s,pos+gap)
            if not component:
                break
            pos=component.end()
        if pos>b:
            yield a,pos,'地址'

def short_forms(value,kind):
    if kind=='姓名':
        full=re.sub('[ ·•・]','',value)
        if re.fullmatch(SUR+HAN+'{1,2}',full):
            yield full
            rest=re.sub('^'+SUR,'',full,count=1)
            if len(rest)==2 and rest not in NOT_PERSON:
                yield rest
    else:
        for hit in PROPERTY.finditer(value):
            base=hit[0]
            for cue in PLACE_CUE.finditer(base):
                if len(hit[0])-cue.end()>=3:
                    base=hit[0][cue.end():]
            street=re.split(r'街道|[省市区县镇]',base)[-1]
            if len(street)>=3:
                yield street
        for hit in UNIT.finditer(value):
            unit=hit[0].replace(' ','')
            if len(unit)>=3 and not unit.endswith('期'):
                yield unit

def alias_hits(s,values,kind):
    for value in values:
        if not value:
            continue
        expr=re.escape(value)
        if re.fullmatch(HAN+'{2,4}',value) and kind=='姓名':
            expr=GLUE.join(value)
        elif kind=='姓名' and re.fullmatch(r"[A-Za-zÀ-ÖØ-öø-ÿ'’-]+",value):
            expr=r"(?<![A-Za-zÀ-ÖØ-öø-ÿ])"+expr+r"(?![A-Za-zÀ-ÖØ-öø-ÿ])"
        elif kind=='地址' and UNIT.fullmatch(value):
            expr=r' {0,3}'.join(map(re.escape,value))
        for m in re.finditer(expr,s,re.I):
            yield *m.span(),kind


# Explicit name labels and introductions only. A title-cased product or file
# name by itself is not evidence of a person's name.
_LATIN_WORD = r"[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{1,35}(?:[-'’][A-Za-zÀ-ÖØ-öø-ÿ]{1,24}){0,3}"
_INTRO = re.compile(r"(?i:\b(?:i['’]m|i am|my name is|this is))[ \t]+(" +
                    _LATIN_WORD + r"(?:[ \t]+" + _LATIN_WORD + r"){1,3})(?![\w'’-])")
_FIELD = re.compile(r"(?i:\b(?:first|last|given|family|middle|full|maiden)[ _-]*names?|\bsurname)"
                    r"[ \t]*[:=][ \t]*([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{0,47}"
                    r"(?:[ \t]+(?!(?i:email|phone|first|last|given|family|middle|full|surname|maiden)\b)"
                    r"[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{0,47}){0,3})"
                    r"(?:[ \t]*\((?i:née|nee|formerly|born)[ \t]+([^()\r\n;]{1,64})\))?")
_CARD = re.compile(lex.CARD_NAME,re.I)

def latin_names(text, names):
    # Reuse the bounded card parser so a repeated surname is hidden on
    # either side of this pair even without a native entity prediction.
    for pattern in (_INTRO, _FIELD, _CARD):
        for match in pattern.finditer(text):
            for i,value in enumerate(match.groups(),1):
                if not value:
                    continue
                for part in value.split():
                    if len(part)>=3 and len(names)<=128:
                        names.add(part)
                yield *match.span(i),'姓名'


def sanitize_pair(question,answer,terms=None,metadata_only=False,*,capture=None,decision=None):
    if not all(isinstance(x,str) for x in [question,answer]):
        raise ValueError('invalid text')
    if metadata_only or len(question)+len(answer)>65536:
        return '[正文未保存]','[正文未保存]'
    original = (question, answer)
    names = set()
    question,answer = (mask_name_columns(raw,names) for raw in original)
    fields = pair_spans(fold(question),fold(answer))
    # Preserve the host's business protection. A salary amount alone should
    # not turn a field-level payroll mask into a whole-dialogue suppression.
    combined = fold('\n'.join(original))
    reasons = []
    if confidential(combined,reasons):
        # Preserve explicit confidentiality and price or other business cues.
        # Only remove a generic payroll cue when the actual pay will be masked.
        protected_pay = any(k in ('薪资','可疑表格','可疑行') for spans in fields for _,_,k in spans)
        if reasons == ['financial_context'] and (protected_pay or
                basic_guard.RX['payAsk'].search(fold(question).strip()[-64:])):
            context = re.sub(r'薪酬|工资|股权(?:激励|奖励)|payroll|salary', ' ', combined, flags=re.I)
            reasons.clear()
            confidential(context,reasons)
        if reasons:
            if decision is not None:
                decision.extend(reasons)
            return '[商业敏感内容已隐藏]','[商业敏感内容已隐藏]'
    scans=[]
    roads=set()
    for raw in (question,answer):
        if not raw:
            scans.append(('',[]))
            continue
        s=fold(raw)
        ranges=list(context_spans(s,native(s)))
        ranges.extend(local_ner.spans(s))
        ranges.extend(role_spans(s))
        ranges.extend(contact_spans(s))
        ranges.extend(property_spans(s))
        ranges.extend(latin_names(s,names))
        # A name model can absorb the next key (Marisa Last name: ...).
        # Bound it to the preceding value when the following field is explicit.
        if ranges and 'name' in s.lower():
            bounded=[]
            for a,b,label in ranges:
                if label=='姓名':
                    key=lex.SPLIT_HEADER_RX.search(s,a,min(len(s),b+24))
                    if key and key.start()<b:b=len(s[:key.start()].rstrip(' '))
                if b>a:bounded.append((a,b,label))
            ranges=bounded
        ranges=[(a,b,label) for a,b,label in ranges if label!='姓名' or
                (s[a:b] not in {'匿名','脱敏','手机号','手机号码','身份证','邮箱地址','任何人','请勿','切勿','务必不要','切忌','严禁','禁止','不得','不要','无需','取消','薪酬表','工资表','薪资表','职级表','工资单','薪资单'}
                 and not lex.field_label_match(s,a,b))]
        scans.append((s,ranges))
        names.update(s[a:b] for a,b,label in ranges if label=='姓名' and 2<=b-a<=48)
        for a,b,label in ranges:
            if label=='地址':
                roads.update(road_aliases(s[a:b]))
                roads.update(short_forms(s[a:b],label))
            elif label=='姓名':
                names.update(short_forms(s[a:b],label))
            if len(names)+len(roads)>128:
                return '[多人信息已隐藏]','[多人信息已隐藏]'
    if len(names)+len(roads)>128:
        return '[多人信息已隐藏]','[多人信息已隐藏]'
    result=[]
    for raw,(s,ranges),specific in zip((question,answer),scans,fields):
        ranges.extend(specific)
        ranges.extend(alias_hits(s,roads,'地址'))
        ranges.extend(alias_hits(s,names,'姓名'))
        # A personal-name prediction or literal term can remove a field label
        # before the final check. Inspect affected lines with only typed spans
        # applied first. The result still uses the original source offsets.
        if terms or ranges:
            ranges.extend(basic_guard.field_conflicts(s,ranges,specific,terms))
        idx = len(result)
        bounds = capture[idx] if capture is not None and raw == original[idx] else None
        result.append(redact(raw,terms,extra=ranges,capture=bounds))
    # Repair only adjacent masked field boundaries before checking for
    # partial redactions. Unknown suffixes must still trigger the guard.
    checked = basic_guard.finish_pair(*(delimit_masked_fields(t, adjacent_only=True) for t in result))
    final = tuple(delimit_masked_fields(explicit_profile_keys(t)) for t in checked)
    if capture is not None:
        for i in range(2):
            # An additional line/table mask can move offsets. Never bind a
            # review position to unrelated raw text or reconstruct it by diff.
            if final[i] != result[i]:
                capture[i].clear()
    return final
