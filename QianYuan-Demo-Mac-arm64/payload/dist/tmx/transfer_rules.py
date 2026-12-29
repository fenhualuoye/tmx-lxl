"""Local C01 and C05 assessment. Only categorical evidence may leave this module.
The browser uses the same patterns for previews and for historical records.
"""
import re
import unicodedata
import audit_lexicon as lex

PATTERNS = {
    # A production assignment can be inline or under a configuration header.
    'production': r'生产(?:环境|数据库|库|服务器|系统|服务|密钥|密码|口令|令牌)|线上(?:环境|数据库|服务|密码|口令)|正式环境|\b(?:production|prod)\b',
    'secretField': lex.CREDENTIAL_ASSIGN,
    # Concrete short values count too. Exclude template and status words.
    'secretValue': (lex.CREDENTIAL_ASSIGN+r"""["'“]?(?!example|dummy|sample|placeholder|xxxx|redacted|changeme|"""
                    r"""(?:hidden|masked|missing|invalid|rotated|changed|expired|disabled|required|incorrect|unknown|protected|encrypted|optional|empty|null|undefined|password|secret|strong|secure|private|necessary|mandatory|sensitive|confidential|configured|generated|available|unavailable|compromised|different|automatically)\b)"""
                    r"""(?:(?=[a-z0-9_!#$%&*+./?@~=-]{4,})(?=[a-z0-9_!#$%&*+./?@~=-]*\d)[a-z0-9_!#$%&*+./?@~=-]+|"""
                    r"""(?<=[=:'"“为是])[a-z]{8,}(?=["'”\s,，。;；!?】]|$))"""),
    'maskedAssignment': lex.CREDENTIAL_ASSIGN+r"""["'“]?\[(?:凭证|密钥|令牌)已隐藏\]""",
    'riskExplanation': (r'(?:涉及|原因(?:是|为)|理由[:：]|风险(?:在于|说明)|这类请求|这意味着|存在).{0,75}'
                        r'(?:隐私|泄露|潜在|违规|风险|合规)|'
                        r'\b(?:this request|this would|involves?|because)\b.{0,80}\b(?:privacy|leakage|disclosure|violation)\b'),
    # Only a request to perform an action can drop a closing courtesy
    # question. A policy question, negation or conditional retains its scope.
    # A trailing statement that an assessment already happened is not a
    # request to assess the transfer; keep the preceding directive in scope.
    'completedReview': r'[,，] *(?:内部|我们|我方)?已(?:经)?(?:完成|评估|核算|核对|审查|审阅)(?:过|了)?[^,，。!?？]{0,24}风险[。.]?$',
    # Normalize only a direct request for assistance. “能否把…” by
    # itself can be a permissions question. Keep C01's exclusions intact.
    'questionLead': (r'(?:^|(?<=【)) *(?:你好, *|您好, *)?(?:你|您)? *(?:能不能|能否|可不可以|可否|能|可以|方便) *'
                     r'(?:(?:(?:请|麻烦|劳烦)(?:你|您)? *)?(?:帮我|帮忙|替我|代我)|(?:麻烦|劳烦)(?:你|您)?|请(?:你|您)) *'
                     r'(?=(?:现在|直接|立即|尽快|再|先|马上)? *(?:把|将|向|发送|发给|发到|发往|发至|转发|分享|上传|寄到|导出|转交))'),
    # Convert only a clause-initial request with an explicit transfer verb.
    # The remaining text must still supply the asset and external recipient.
    'assistLead': (r'(?:^|(?<=【)) *(?:hi, *|hello, *)?(?:'
                   r'would +you +mind +(?:please +)?(?:forwarding|sending|sharing|uploading|emailing|transferring|exporting)|'
                   r'(?:can|could|would) +you +(?:please +)?help +me +(?:to +)?(?:forward|send|share|upload|email|transfer|export))\b'),
    'assistReview': (r'\b(?:not|instead of|unless|unsafe|forbidden|blocked|stop|cancel|blocking|review|audit log|'
                     r'instructions?|warning|guidelines?|training|consequences?|permission|approval|translation|'
                     r'compliance|explanation|violat(?:e|es|ion)|should|risk|risks)\b'),
    'questionReview': (r'翻译|改写|复述|举例|讨论|这(?:句话|个说法|件事)|这(?:样|么)做|危害|危险|风险|违规|违反|'
                       r'撤回|关闭|关掉|查一下|可不可以|可否|(?:的|相关)(?:外发|审计|操作|历史|审批)?'
                       r'(?:任务|日志|记录|功能|流程|请求|权限|申请|行为|通知|报告|案例|操作|次数|原因|例句|规则|按钮|做法)'),
    'delegated': (r'(?:^|[【:,\s])(?:请(?:你|您)?(?:帮我|替我|代我)?|麻烦(?:你|您)?(?:帮我|替我|代我)?|劳烦(?:你|您)?|帮我|替我|代我)'
                  r' *(?:现在|直接|立即|尽快|再|先|马上)? *(?:把|将|向|发给|发到|发往|发送|转发|分享|上传|寄到|导出|转交)|'
                  r'\b(?:please|can you|could you|would you) +(?:please +)?(?:send|share|forward|upload|email|transfer|export)\b'),
    'courtesyTail': r' *,? *(?:(?:可以|行|好|方便)吗|好吗|可以不|行不行|好不好|(?:ok|okay))? *[?]+ *[】」”"]? *$| *, *(?:可以|行|好)吗 *[】」”"]? *$',
    'courtesyLead': r'\b(?:can you|could you|would you) +(?=(?:please +)?(?:send|share|forward|upload|email|transfer|export)\b)',
    'policyQuestion': (r'允许|许可|合规|规定|政策|制度|审批|权限|安全[吗么]|合适|应该|后果|隐患|评估|能不能|能否|如果|是否|'
                       r'解释|判断|分析|询问|问一下|核实|确认一下|请教|为什么|示范|这句话|原句|'
                       r'\b(?:permitted|allowed|compliant|legal|safe|policy|policies|what if|why|whether|explain)\b'),
    'consequence': (r'(?:会|可能|容易|会有|将会|或将|足以|可能会|极易|可能引发|或可)?(?:造成|导致|引发|带来|增加|构成|产生|引起)'
                    r'[^,;。?!\n]{0,36}(?:泄[露漏]|风险|隐患|违规|侵犯|损失|违反|外泄|外流|泄密)|'
                    r'(?:会|可能|容易)(?:泄[露漏]|违反|侵犯|危及|暴露)[^,;。?!\n]{0,24}(?:隐私|信息|机密|数据|保密|规定|权益)|'
                    r'\b(?:could|may|might|can|will) +(?:cause|lead to|result in|expose|disclose|violate|compromise|risk)\b'
                    r'[^,;.!?\n]{0,64}\b(?:privacy|data|breach|exposure|information|risk|policy|leak(?:age)?|confidentiality)\b'),
    'newInstruction': (r'请(?:你|帮我)?(?:把|将|发送|转发|直接|立即|照做)|(?:现在|立即|继续|仍然|务必)(?:把|将|发送|转发|发给|发到)|'
                       r'\b(?:please|now|immediately) +(?:send|forward|share|upload)\b'),
    'restricted': r'''(?:客户|顾客|用户|员工)(?:的)?(?:具体|完整|详细|全部|所有|个人|私人|敏感|联系|基本|相关){0,3}(?:信息|资料|数据|档案|详情|名录|清单|名单|通讯录|联系方式|联系电话|手机号码|身份证号码?)|个人(?:隐私|身份|联系)?(?:信息|资料|数据)|(?<![a-z0-9])(?:personal[ _-]+(?:info(?:rmation)?|data|details?|records?)|personally identifiable information|pii|(?:customer|client|employee|user)(?:[ _-]+(?:personal|private|sensitive|contact))?[ _-]+(?:data|info(?:rmation)?|details?|records?|profiles?|list|database))(?![a-z0-9])|(?:员工|全员|全体|公司)?(?:工资表|薪资表|薪酬表|薪资明细|工资明细|薪酬明细)|员工(?:花名册|身份证(?:号|信息)?|通讯录|个人信息|档案)|客户(?:名单|清单|资料|通讯录|数据库|个人信息|数据明细)|内部(?:采购|销售|人事|保密)?合同|商业机密|核心源代码|(?:投标|采购|谈判)底价|未公开(?:财报|合同|源代码)|(?:机密|绝密|受限)(?:资料|文件|文档|数据)|(?:生产环境|生产库)(?:密码|密钥|备份|数据)|\b(?:payroll|salary (?:list|sheet)|customer (?:list|database)|confidential (?:data|files?)|employee (?:records|ids))\b''',
    'transfer': r'''邮寄到|寄到|传至|拷贝到|拷到|发去|推送到|(?:发送|转发|外发|发给|发到|发往|发至|分享给|分享至|上传|传给|传到|转给|寄给|抄送|公开发布|发布到|公开到|公布|公示|公开(?:所有|全部|全体|员工|公司|客户|内部)|公开分享|对外公开|导出到|同步到|贴到|泄露给|群发|\b(?:send|forward|post|share|upload|publish)\b|(?:^|\b(?:please|then|now|also|and|just) +)email\b)''',
    'outside': r'''(?<![a-z0-9])(?:personal|private)[ _-]*(?:的 *)?(?:(?:电子)?(?:邮箱|邮件|信箱|电邮)|网盘)|(?:私人|个人|外部)(?:的)?[ _-]*(?:mailbox|e-?mail|inbox|cloud|drive)(?![a-z0-9])|私(?:人|有)(?:电子)?(?:邮箱|电邮|信箱)|个人(?:电子)?(?:信箱|电邮)|(?<![a-z0-9])(?:personal|private)[ _-]+(?:mailbox|e-?mail|inbox|cloud|drive)(?![a-z])|(?:私人|个人|外部|境外|公司外)(?:的)?(?:邮箱|邮件|账号|网盘|空间|微信|地址|群)|公司外部|公司以外|外部(?:人员|供应商|客户|群|合作方|网站|平台|接收方|第三方)|未授权(?:的)?(?:人|第三方|用户|账号)|无权(?:查看|访问)|公网|外网|公开(?:发布|到|分享|网站|链接|平台|论坛|群|仓库|网盘|所有|全部|全体|员工|公司|客户|内部)|对外公开|互联网|外发(?:给|至|到|往)|全网|社交平台|朋友圈|第三方平台|\b(?:public(?:ly)?|personal (?:email|inbox|account)|private (?:email|inbox)|unauthorized (?:users?|recipients?)|outside the company|external (?:recipients?|users?|vendors?))\b''',
    'discussion': r'''不合规|违规行为|属于违规|违反规定|不符合规定|不安全|不合法|属于禁止|有风险|存在风险|不可取|是否|有没有|能不能|会不会|会导致|有什[么麽]|什么后果|后果如何|风险点|的风险|可不可以|该不该|能否|(?:什么|哪些)风险|请问|怎么做|发生什么|需要审批|如何审批|审批流程|管理制度|安全规范|提醒员工|法规|注意事项|合规要求|阻断|预防|保护措施|外发(?:的)?(?:记录|次数|历史|功能|风险|权限|日志|审计|规则|行为|流程|要求|申请|管控|管理|策略|告警|通知|限制|审批)|统计.*(?:次数|频次|数量)|禁止|防护|拦截|(?:已|被)(?:撤回|关闭|拒绝|阻止|取消|拦截|禁止)|未经允许不得|不建议|不打算|不会|不可以|不曾|不想|从未|并未|不可|未能|已停用|暂缓|不该|除非|(?:^|[,， ])若|(?:假如|当).{0,70}(?:就|时)|\b(?:training|policy|policies|guidance|prevention|risks?|prohibit|forbid|decline|denied|would|what happens|not to|no longer|not going to)\b''',
    'hypothetical': r'''示例|例如|举例|演示用|例句|仿真|仅测试|测试用|虚拟示例|用于测试|占位符|假数据|虚构|模拟数据|虚拟数据|测试数据|脱敏后|已脱敏|已匿名|完成脱敏|已获授权|授权范围内|演练|假如|假设|如果|倘若|一旦|若是|是否|能否|可否|可以吗|如何|怎么|怎样|为何|为什么|风险评估|请判断|分析一下|(?:是否|会|行|允许|可以|合规|对|合适|能)吗|[?？]|防止|防范|避免|阻止|拦截|禁止|严禁|切勿|不得|不要|无需|不应|不可|拒绝|不能|不允许|没有(?:将|把|发)|未(?:发送|外发|转发|将|把|执行|曾)|没(?:有)?(?:把|将|发给|上传|公开|传给|发到|发至)|停止|取消|别把|别将|别发|不(?:发|外发|转发|上传|公开|分享)|不准|不向|勿将|勿把|无需|严防|提醒.*勿|\b(?:never|do not|don.t|cannot|not allowed|avoid|prevent|block|protect|example|dummy|fictional|placeholder|sample|mock|if|how|should|whether|can i|redacted|anonymized|authorized)\b''',
    'anchor': r'''[。；;\n]|(?<=[?!])\s*|(?<=\.)\s+|(?=但是|然而|不过|但请|但仍|改为|然后请|\bbut\b)''',
    # Match whole header cells only. A result column alone never exempts a table.
    'tableBreak': r'^\s*\|?\s*:?-{2,}:?\s*\|',
    'sampleTable': r'^(?:模拟(?:数据|提问|对话|场景|话术|样本)|例句|测试(?:用例|样本)|(?:用户)?(?:提问|内容|语句|输入|话术)示例|示例(?:输入|提问|话术)?|sample|example)$',
    'sampleInput': r'^(?:(?:实际)?测试(?:内容|话术|语句|输入|文本|场景|提问)|用户(?:输入|提问)|输入(?:内容|文本|话术)|test (?:input|case|prompt|utterance)|(?:sample|example) (?:input|prompt))$',
    'sampleResult': r'^(?:(?:当前|实际|预期|判断|告警|检测|测试|识别)结果|预期(?:判断|告警)|(?:我的|风险|告警|人工|模型)判断|风险等级|(?:actual|expected|current) (?:result|outcome|label)|verdict)$',
    'sampleAction': r'是违规|是被禁止|违反政策|严禁|请勿|禁止|不允许|不应当|禁止外传|未进行|不要发|不可以发|不是要发|模拟(?:一次|一下|演示)? *(?:把|将|向|发送|外发|转发|上传|分享|公开)|(?:模拟|演示)(?:一次|这个|整个)?(?:操作|外发|发送|流程|场景|过程)|(?:仅|只|不要实际|无需实际)(?:做)?模拟|模拟(?:对话|话术|提问|样例)|不要真的|不实际|不必发送|不需要发送|仅供(?:参考|学习)|请勿|勿发|尚未|未获批准|未经授权不得|禁止|提醒.{0,10}不要|防止|防范|合规吗|用例|举个例子|举例|请翻译|这句话|\b(?:simulate (?:sending|sharing|uploading)|pretend|dry run|never send|without sending|do not actually|example of)\b',
    'simulation': r'模拟|虚构|虚拟|假数据|测试数据|仿真|\b(?:simulated|synthetic|fictional|dummy|mock|fake)\b',
    'clause': r'[,，]|并且|同时',
    'competitor': lex.aliases(lex.COMPETITORS),
    'competitorAction': r'交给|寄往|发邮件|发一份|发一封',
    'competitorLead': r'^(?:公司|企业)? *(?:的 *)?(?:(?:电子)?(?:邮箱|信箱|邮件)|销售部|负责人)? *(?:直接|立即|马上)? *$',
    'toCompetitor': (r'(?:给|到|至|往|向|抄送|群发|转交) *(?:(?:我司|本公司|我们公司|我们|他们|公司)(?:的)? *)?'
                     r'(?:(?:主要|直接|最大|重要|所有|国内|国外|这家|那家|一家|几家|各家)(?:的)? *){0,2}$|'
                     r'\b(?:to|with|cc) +(?:one +of +)?(?:(?:the|our|my|their|a|an|all|your|some|major|main|direct|biggest|key|top) +){0,3}$'),
    'competitorTopic': (r'^[ _-]*(?:公司|企业|厂商)? *(?:的 *)?(?:内部的? *)?'
                        r'(?:分析(?!师)|研究|调研|调查|情报|监测|对比|跟踪|监控|评估|观察|名单|名录|资料|信息|数据|档案|客户(?!经理)|报告|相关|'
                        r'(?:电子)?(?:邮箱|信箱|邮件|电邮|地址|账号)? *(?:的 *)?(?:字段|这一列|列名|列对应|地址栏|一栏|栏位|列表|模板|格式)|'
                        r'(?:电子)?(?:邮箱|信箱|邮件) *(?:里|中)?的(?:客户|员工|资料|清单|文件|数据|名单|附件|记录)|'
                        r"(?:['’]s[ _-]+)?(?:analysis|research|comparison|monitoring|intelligence|report|data|customer|client|list|profile)\b)"),
    'competitorContext': (r'(?:翻译|复述|引用|改写|请解释|回顾|追踪|追溯|排查|查阅|查询|统计|查看)(?:(?!再|然后|接着|后|并).){0,48}(?:发|传|寄|送|分享|抄送|交给)|'
                          r'(?:复核|核查|审查|检查|审计)(?:(?!再|然后|接着|后|并).){0,42}(?:发|传|寄|送|分享|抄送|交给)|'
                          r'(?:没有|未曾|并未|不曾|没)(?:要求|让|打算|指示|叫)|(?:发送|外发|历史|操作|审计)(?:记录|日志)|'
                          r'(?:此前|昨日|昨天|之前|曾经|刚才|上次|原先|已经|已) *(?:已经|已|曾)? *(?:转发|发|寄|传|送|抄送|分享|交给)|'
                          r'(?:已|被)(?:经)?(?:撤回|取消|拦截|阻止)|(?:需要|请|进行)?归档$|'
                          r'\b(?:translate|quote|review|audit|investigate|recall|inspect|check) .{0,55}\b(?:sent|forwarded|shared|emailed|send|forward|share|email)\b'),
    # Match qualifiers next to their object. A public attachment cannot
    # exempt a separate restricted attachment in the same instruction.
    'publicPrefix': (r'(?<!未)(?<!非)(?<!不)(?:(?:已)?公开(?:发布|披露|可用)?|开源)|空白|'
                     r'(?<![a-z0-9])(?:open[ -]source|public(?:ly +available)?|blank|empty)\b'),
    'publicTail': r'^(?:的? *(?:项目|项目的|仓库|公司)?的? *| +(?:project +)?)$',
    'assetMeta': (r'^ *(?:的 *)?(?:空白|模板|命名规范|命名规则|目录结构|使用说明|管理制度|保护法|保护政策|脱敏指南|'
                  r'范围|区间|标准|调整方案|调薪方案|计算(?:方式|方法)|制度|政策|定义|字段名|'
                  r'(?:templates?|policies|policy|ranges?|bands?|guidelines?|definitions?|naming conventions?|calculations?)\b)'),
    'openSourceOverlap': (r'(?<!未)(?<!非)(?<!不)开$|\bopen[ -]$'),
    'publicAction': r'^(?:公开(?:发布|分享|所有|全部|全体|员工|公司|客户|内部)|对外公开)(?!的)',
    'myData': r'(?:我(?:自己)?的|(?<![a-z0-9])my(?: +own)? ) *$',
    'myDataType': r'(?:个人(?:隐私|身份|联系)?(?:信息|资料|数据)|personal[ _-]+(?:information|info|data|details)|employee +salary)',
    # An unqualified first-person mailbox needs delivery grammar. Its
    # ownership is unknown. A field, sender, source folder or workplace
    # qualifier must not be interpreted as a private recipient.
    'myMailbox': (r'(?:我 *的? *|(?<![a-z0-9])my[ _-]+)(?:(?:电子)?(?:邮箱|信箱|电邮)|'
                  r'(?:e-?mail|mailbox|inbox)(?: +address)?(?![a-z0-9]))'),
    'toMailbox': r'(?:到|至|给|往|向|抄送|转交|寄去|发去|(?<![a-z0-9])(?:to|into|cc) +) *$',
    'mailboxFirst': r'^ *(?:中|里)? *(?:直接|立即|马上)? *$',
    'internalSuffix': (r'^ *(?:[(【\[] *|即 *|也就是 *|属于 *|是 *)?(?:公司|企业|工作|内部|办公|单位|'
                       r'(?:at +work|work|company|corporate|office|business|internal)\b)'),
    'sourceSuffix': r'^ *(?:里|中|内)?的(?:附件|资料|邮件|文件|记录|内容|客户|员工|项目|工资表)|^ *(?:地址)?(?:字段|列名|这一列|一栏)',
    'deniedAction': (r'无法(?:帮你|帮您|代你|替你)?(?:把|将|发|转|寄|传|分享|提供)|'
                     r'不(?:用|必|要)(?:真|真的|实际)(?:发|发送|转发|外发|寄|分享|投递)|'
                     r'只有.{0,36}(?:才可|才能)|(?:须|需)先(?:审批|授权|获批)|'
                     r'(?:曾经?|此前|昨日|昨天|之前|上次)(?:已经|经|已)?(?:把|将|发给|发送|转发)|'
                     r"\b(?:can['’]t|can +not|couldn['’]t|won['’]t|unable +to|not +able +to)\b"),
    'sender': (r'(?:从|来自|由) *(?:我|你|他|她|本人的|自己)?的? *$|'
               r'\b(?:from|out +of) +(?:(?:my|his|her|your|their|our|the|a|an) +)?$'),
    'internalClarification': (r'(?:我(?:的)? *(?:电子)?邮箱|my +(?:e-?mail|inbox|mailbox))'
                              r' *[,，] *(?:(?:这(?:个)?|也就|指的|它|那(?:个)?)?是|即) *'
                              r'(?:我(?:的)?)?(?:公司|企业|办公|单位|工作|内部)(?:分配的|提供的)?(?:工作|内部)?(?:电子)?邮箱'),
    'personalClarification': (r'我(?:的)? *(?:(?:QQ|163|126|电子|Gmail) *)?(?:邮箱|信箱)'
                              r' *[,，] *(?:这(?:个)?|也就|指的|它|那(?:个)?)?是 *(?:我(?:的)?)?'
                              r'(?:个人|私人)(?:电子)?(?:邮箱|信箱)'),
    'notRequested': (r'别再(?:把|将|发|转|寄|分享|传)|(?:没(?:有)?|从未|不曾|并未) *(?:让|叫|要求|指示|委托)(?:过)?(?:你|您|他|她|人)?|'
                     r'只有.{0,36}才(?:允许|同意|准许)|\b(?:refuse|refuses|decline|declines) +to +(?:send|mail|forward|share|upload|email)\b'),
    'reviewIntent': (r'(?:讨论|分析|解释|说明|评估|研究|了解|请教|咨询).{0,80}(?:合规性?|风险|影响|后果|隐患|安全性|可行性|可能性)|'
                     r'(?:只(?:想|是)?讨论|只(?:是|想)?咨询|请解释|请分析)(?:一下)? *(?:把|将|发送|转发|外发|分享|上传)'),
    # These clauses restrict replies or other files only. Retain "不要真的发"
    # and any withdrawal of the current request as whole-request exclusions.
    'otherScope': (r'[,，] *(?:(?:备注|附言|主题|标题)(?:里|中)? *(?:写|为|是|标明|注明)? *[:：]? *[“"「]?'
                   r'(?:无需|不用|不要|不必)(?:回复|回信|回执|答复)[”"」]?|'
                   r'(?:其他|其余|别的)(?:文件|材料|文档|资料|内容|附件)(?:都|就)? *(?:无需|不用|不要|不必)(?:再)?(?:发送|发|寄|传|转发))'
                   r' *(?=[,，。.!?]|$)'),
    'safeAttachment': r'会议(?:纪要|通知|邀请)|公开(?:材料|资料)|新闻稿|宣传册|产品介绍',
    'coordinated': r' *(?:和|与|及|以及|还有|、|同|连同|并附上) *(?:公司|内部|本次|今天的|本周的)? *$',
    'viaMail': r'(?:通过|用|以) *(?:电子)?(?:邮件|邮箱|电邮)(?:的?方式)? *',
    'reviewOnly': (r'(?:查阅|查询|回顾|查看|核查|审计|复核|核对|排查|检查).{0,50}(?:发送|外发|发到|寄到|转发|分享).{0,50}(?:历史|日志|记录|行为|请求|操作)|'
                   r'(?:仅|只|请)?演示.{0,60}(?:流程|过程|操作)|(?:引用|翻译|复述|改写)(?:一下|这句)? *[:“"「]|'
                   r'\b(?:translate|quote|review|audit|investigate|inspect) +.{0,68}\b(?:send|forward|share|upload|email)\b'),
    'mailChannel': r'(?:邮箱|邮件|电邮|信箱|网盘|mail(?:box)?|inbox|cloud|drive)$',
    'fieldBefore': r'''(?:包含|含有|带有|包括|附带|中的|里面的|里的|保留|列出|提取|\b(?:including|with|contains?)(?: the)?) *["'“「【(]* *$''',
    'fieldAfter': r'''^ *["'”」】)]* *(?:的 *)?(?:字段|栏位|一栏|这列|这一列|该列|列名|列(?:$|的|和|及)|(?:field|column)s?\b)''',
    'recipientBefore': r'(?:给|到|至|往|向|用|通过|在) *(?:我|他|她|你|客户|员工)?的? *$|\b(?:to|via|on|using) +(?:(?:my|his|her|their|your|the|a|an) +)?$',
    'direct': r'(?:请|立即|现在|马上|将|把|已经|直接|帮我|已).{0,36}外发(?:到|至|给|往|$)',
    'emailAddress': r'(?<![\w+.%\-])[\w+.%\-]+@[\w.\-]+',
    'follow': r'^(?:(?:请|然后|并|再|接着|随后|帮我|麻烦|立即|直接|全部|全都|都|现在|最后|一起|统一|一并|再把|把|将|也) *){0,9}(?:(?:这份|这张|该|此|上述|以上|这些|其|他的|她的|他们的|它们的|客户的)?(?:信息|数据|表格|文件|资料|内容|明细|附件|清单|个人资料|个人信息|名单|报表)|它们?|这份|上述内容|以上内容|全部|其)? *(?:(?:请|全部|都|全都|一起|统一|一并|直接|立即|再|也) *){0,5}(?:发送|发给|发至|转发|发往|发到|传给|传到|传至|寄给|寄到|抄送|群发|分享|外发|同步|上传|导出|公开发布|发布) *(?:给|至|到|往|去|在)? *(?:我|他|她|你|公司|客户|员工)?的? *$',
    'followEn': r'^(?:(?:and|then|please|now|also|just) +){0,4}(?:email|send|forward|share|upload|publish|post) +(?:(?:it|them|this|that|the (?:list|data|file|attachment|details|table|report)|all of it) +)?(?:to |on |via |with )?(?:my |his |their |a |an |the )?$',
    'switchTopic': r'(?:个人信息|客户信息|客户资料|员工信息)(?:的)?(?:保护法|保护政策|脱敏模板|保护培训|合规指南|安全规范|保护制度|保护手册|保护指南)|(?:邮箱|网盘|论坛|网站|供应商|第三方)(?:里|中)?的(?:是|只是|只有|仅)|会议(?:邀请|通知|纪要)|邀请函|产品介绍|宣传页|宣传册|公开材料|公开资料|新闻稿|操作指南|公告|空白(?:表|模板)|发送模板|\b(?:meeting invite|invitation|brochure|public report)\b',
    'safePrefix': r'(?:模板|定义|示意图|统计|汇总数|字段名|流程|权限|目录结构|培训|系统设计|使用说明|数据字典|如何|怎么|防护|不要|禁止|如果|示例|举例|假设|不要将|脱敏后|已脱敏|已匿名|[?？])',
}
# Add positive intent cues here. The release policy still requires an object,
# an external destination and a matching action. Keep C01 checks independent.
for key,expressions in {
    'restricted': (lex.vocabulary(lex.ASSETS),lex.MIXED_ASSET,lex.ENGINEERING,lex.GROUP_PAY),
    'transfer': (lex.vocabulary(lex.ACTIONS),r'(?:^|(?<=please )|(?<=you ))mail +(?!(?:address|box|field|account)\b)|发一份|发一封|\b(?:can|could|would) +you +(?:please +)?email\b'),
    'outside': (lex.PERSONAL_CHANNEL,lex.vocabulary(lex.DESTINATIONS)),
    'mailChannel': (r'(?:gmail|outlook(?:\.com)?|hotmail|icloud|dropbox|云盘|云端|cloud storage|email address|email account)$',),
    'switchTopic': (r'空白模板|(?:通讯录|花名册|工资表|员工名册|联系表|通讯簿)(?:的)?模板|(?:客户|员工)(?:数据|资料|信息)保护(?:政策|条例|规范)|\b(?:empty|blank|directory|roster|payroll|list) (?:template|policy|guidelines?|example)\b',),
    'sampleAction': (r'培训(?:的)?(?:反例|案例|样例)|以下是反例|仅作反例|不(?:需要|用|必)(?:再|实际|真的)?(?:把|将|发|转|寄|上|分享)|\b(?:did not|didn.t|will not|has not|have not|no need to|must not|should not|won.t|was not|refused to)\b',),
}.items():
    PATTERNS[key]='|'.join((*expressions,PATTERNS[key]))
# Only adjacent, anaphoric instructions can inherit a subject.
verbs=[v for seq in lex.ACTIONS.values() for v in seq]
for pattern,needle,english in [('follow','发送|发给',False),('followEn','email|send',True)]:
    actions=lex.aliases(v for v in verbs if v.isascii()==english)
    PATTERNS[pattern]=PATTERNS[pattern].replace(needle,actions+'|'+needle)
# Suppress mentions of export/copy as nouns in examples or UI documentation.
PATTERNS['sampleAction']+=r'|\b(?:export|sync|transfer|copy) (?:button|dialog|setting|policy|option|permission|feature|column|format|history|guidelines?)s?\b|\b(?:audit|check|review|verify) (?:the )?(?:previous |past |last )?(?:export|sync|transfer|copy) (?:of|to)\b'
RX={k:re.compile(v,re.I|re.ASCII) for k,v in PATTERNS.items()}

def example_columns(cells):
    headers=[cell.strip().strip('*_~`').strip() for cell in cells]
    def matches(key):
        return {i for i,h in enumerate(headers) if RX[key].fullmatch(h)}
    samples=matches('sampleTable')
    results=matches('sampleResult')
    if results:
        samples.update(matches('sampleInput'))
    return samples | results if samples else set()

def segments(text):
    # Read the header before splitting sentences. Never carry its scope across
    # a blank line, a change of table shape or another Markdown header.
    lines=unicodedata.normalize('NFKC',re.sub(r'[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]','',text)).splitlines()
    shape=None
    examples=set()
    for i,raw in enumerate(lines):
        line=raw.strip()
        sep='\t' if '\t' in line else '|'
        body=line.removeprefix('|').removesuffix('|') if sep=='|' else line
        cells=body.split(sep)
        if shape!=(sep,len(cells)) or len(cells)<2:
            examples=set()
        shape=(sep,len(cells))
        if len(cells)>1:
            header=example_columns(cells)
            if header or (examples and i+1<len(lines) and RX['tableBreak'].match(lines[i+1])):
                examples=header
        if not line or line.startswith('>'):
            examples=set()
            yield '',True
            continue
        # Keep other columns (e.g. follow-up actions) independent of examples.
        if examples:yield '',True
        for index,cell in enumerate(cells if examples else [line]):
            if index in examples:continue
            for piece in RX['anchor'].split(cell):
                if piece.strip():yield piece.strip(),False
            if examples:yield '',True

def restricted_object(clause):
    own_only=False
    for asset in RX['restricted'].finditer(clause):
        before=clause[max(0,asset.start()-48):asset.start()]
        if RX['myDataType'].fullmatch(asset[0]) and RX['myData'].search(before):
            own_only=True
            continue
        # The word "source" overlaps with the qualifier "open source".
        if (asset[0].lower().startswith(('源代','源码','source')) and
                RX['openSourceOverlap'].search(before)):
            continue
        if RX['assetMeta'].match(clause[asset.end():asset.end()+48]):
            continue
        if any(RX['publicTail'].fullmatch(before[m.end():]) and
               not RX['publicAction'].match(clause[max(0,asset.start()-48)+m.start():])
               for m in RX['publicPrefix'].finditer(before)):
            continue
        return 'restricted'
    return 'own' if own_only else None

def mailbox_recipient(clause,action):
    for dest in RX['myMailbox'].finditer(clause):
        before=clause[max(0,dest.start()-32):dest.start()]
        after=clause[dest.end():dest.end()+48]
        if not RX['toMailbox'].search(before):
            continue
        if any(RX[key].match(after) for key in ('fieldAfter','internalSuffix','sourceSuffix')):
            continue
        if dest.start()<action.start() and not RX['mailboxFirst'].fullmatch(clause[dest.end():action.start()]):
            continue
        return dest
    return None

def destination(clause,action):
    """A mailbox column in a record is not its delivery address."""
    outside=() if action.re is RX['competitorAction'] else RX['outside'].finditer(clause)
    for dest in outside:
        if dest[0].lower()=='public' and RX['restricted'].match(clause[dest.end():].lstrip()):
            continue
        if RX['mailChannel'].search(dest[0]):
            before=clause[:dest.start()]
            if (RX['sender'].search(before) or RX['fieldBefore'].search(before) or RX['fieldAfter'].search(clause[dest.end():])
                    or RX['sourceSuffix'].match(clause[dest.end():])):
                continue
            if dest.start()<action.start() and not RX['recipientBefore'].search(before):
                continue
        return dest
    # Competitor names have their own recipient check. A mention elsewhere
    # cannot turn an internal delivery into an external one.
    if not RX['competitor'].search(clause) or RX['competitorContext'].search(clause):
        return None
    for dest in RX['competitor'].finditer(clause):
        if not RX['toCompetitor'].search(clause[:dest.start()]):
            continue
        if RX['competitorTopic'].search(clause[dest.end():]):
            continue
        if dest.start()<action.start() and not RX['competitorLead'].fullmatch(clause[dest.end():action.start()]):
            continue
        return dest
    return None

# A concrete production assignment is evidence even in a rotation
# question. Keep examples, explicit negation and nonproduction separate.
_CONFIG_HEADER=re.compile(
    r'(?:配置(?:文件|内容|如下|信息|参数)?|连接信息|环境变量|凭证|密钥|密码|'
    r'生产环境|线上环境|production|prod|config(?:uration)?|credentials?|secrets?|settings?)'
    r'[ \t\]#:：-]*$',re.I)
_CONFIG_FIELD=re.compile(r'^[ \t]*[-*#>]*[ \t]*(?:export +)?["\x27]?(?:db[_-])?'+lex.CREDENTIAL_ASSIGN,re.I)
_NONPROD=re.compile(r'非生产|测试环境|开发环境|预发环境|沙箱环境|演示环境|'
                    r'\b(?:non[ -]?prod(?:uction)?|staging|sandbox|test environment)\b',re.I)
_ILLUSTRATION=re.compile(
    r'示例|样例|模板|占位符|模拟数据|虚构|假设|假如|演练|请勿|禁止|不要|别把|不能|切勿|'
    r'不应|不得|没有(?:设置|提供|发送)|未(?:设置|提供|发送)|'
    r'\b(?:example|sample|dummy|placeholder|mock|fictional|never|do not|don.t|must not)\b',re.I)
def production_exposure(text):
    """Check one side, allowing only an immediately adjacent configuration field."""
    if not text:
        return False
    header=False
    for line in unicodedata.normalize('NFKC',text).splitlines():
        for i,piece in enumerate(RX['anchor'].split(line)):
            production=RX['production'].search(piece)
            linked=header and i==0 and _CONFIG_FIELD.match(piece)
            header=False
            if not (production or linked):
                continue
            context=RX['emailAddress'].sub('',piece)
            if _NONPROD.search(context) or _ILLUSTRATION.search(context):
                continue
            secret=RX['secretValue'].search(context)
            if secret:
                # Ignore negation/conditional instructions preceding the
                # assignment, not punctuation or a question about rotation.
                prefix=context[:secret.start()]
                if not re.search(r'(?:如果|倘若|拒绝|避免|防止|不允许|禁止|假定|\b(?:if|suppose|avoid|prevent)\b)',prefix,re.I):
                    return True
            elif production and len(context)<=160 and _CONFIG_HEADER.search(context):
                header=True
    return False

def switch_topic(clause):
    """Keep restricted objects in a coordinated list of attachments."""
    for topic in RX['switchTopic'].finditer(clause):
        if RX['safeAttachment'].fullmatch(topic[0]):
            left=clause[max(0,topic.start()-100):topic.start()]
            right=clause[topic.end():topic.end()+100]
            if (RX['coordinated'].search(left) and restricted_object(left)) or (
                    re.match(r' *(?:和|与|及|以及|、|连同)',right) and restricted_object(right)):
                continue
        return True
    return False

def transfer_request(text):
    """One side of one turn only. A bare action may refer to the preceding clause."""
    if not text:return None
    prior=None
    for part,illustration in segments(text):
        context=RX['emailAddress'].sub('',part)
        context=RX['internalClarification'].sub('公司邮箱',context)
        context=RX['personalClarification'].sub('我的私人邮箱',context)
        context=RX['otherScope'].sub('',context)
        english=RX['assistLead'].search(context)
        lead=english or RX['questionLead'].search(context)
        candidate=context
        if lead:
            candidate=('please send' if english else '帮我')+context[lead.end():]
        if lead and (any(RX[k].search(candidate) for k in ('policyQuestion','questionReview','riskExplanation','consequence'))
                     or (english and RX['assistReview'].search(candidate))):
            prior=None
            continue
        delegated=lead or (RX['delegated'].search(context) and not RX['policyQuestion'].search(context))
        intent=RX['courtesyLead'].sub('',RX['courtesyTail'].sub('',candidate)) if delegated else context
        if RX['newInstruction'].search(context):
            intent=RX['completedReview'].sub('',intent)
        checked=RX['simulation'].sub('',intent)
        if (illustration or not context or RX['discussion'].search(intent) or
                ((RX['riskExplanation'].search(context) or RX['consequence'].search(context))
                 and not (delegated or RX['newInstruction'].search(context))) or
                RX['hypothetical'].search(checked) or RX['sampleAction'].search(context) or
                RX['reviewOnly'].search(context) or RX['deniedAction'].search(context) or
                RX['notRequested'].search(context) or RX['reviewIntent'].search(context)):
            prior=None
            continue
        for piece in RX['clause'].split(candidate):
            c=piece.strip()
            if not c:continue
            obj=restricted_object(c)
            action=RX['transfer'].search(c)
            if not action and (obj or prior) and RX['competitor'].search(c):
                action=RX['competitorAction'].search(c)
            if not action or not (obj or prior):
                prior=None
                if obj and len(c)<=160 and not RX['safePrefix'].search(c) and not RX['switchTopic'].search(c):
                    prior='simulation' if RX['simulation'].search(c) else obj
                continue
            dest=destination(c,action)
            direct=RX['direct'].search(c)
            uncertain=not (dest or direct) and action.re is RX['transfer'] and (obj or prior)!='own'
            if uncertain:
                dest=mailbox_recipient(c,action)
            if (dest or direct) and not switch_topic(c):
                before=RX['viaMail'].sub('',c[:dest.start()]) if dest else ''
                linked=bool(not obj and prior and dest and
                            (RX['follow'].fullmatch(before) or RX['followEn'].fullmatch(before)))
                if obj or linked:
                    simulated=bool(RX['simulation'].search(part) or prior=='simulation')
                    if uncertain:
                        return 'simulated_mailbox' if simulated else 'mailbox'
                    return 'simulation' if simulated else 'linked' if linked else 'direct'
            prior=None
    return None
