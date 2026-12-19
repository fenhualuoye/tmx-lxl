//! One in-memory turn at a time. Never log raw text or matched values.
use super::policy::Policy;
use regex::Regex;
use serde_json::{json, Value as V};
use std::{collections::{BTreeSet,HashMap}, sync::LazyLock};

macro_rules! pattern {
    ($name:ident,$pattern:expr) => {
        static $name:LazyLock<Regex>=LazyLock::new(||Regex::new($pattern).unwrap());
    };
}
pattern!(HARD,r"(?i)严禁外传|不得外传|不要外传|禁止外传|仅限内部|仅供内部|内部绝密|内部机密|不要对外|尚未披露|不对外公开|不得披露|禁止转发|(?:别|禁止|不许|不要|不能|不得).{0,12}(?:透露|泄露|泄漏|转发给|告诉对方|对外说|让.{0,6}知道)|strictly\s*confidential|internal\s*use\s*only|do\s*not\s*disclose|under\s*nda");
pattern!(BUSINESS,r"(?i)底价|成本价|采购价|投标|报价|标底|进价|利润率|毛利|谈判|收购|并购|竞标|薪酬|工资|配方|源代码|私有算法|裁员|客户名单|项目代号|研发路线|财报|折扣|融资|股权|定价|新产品|合同|净利|bid price|floor price|margin|acquisition|merger|payroll|roadmap|salary");
pattern!(PRIVATE,r"(?i)私下|内部|保密|未公开|未发布|未公布|没官宣|下季度|真实|最低|最多|最高|机密|秘密|unannounced|private|secret|confidential|unreleased|undisclosed");
pattern!(NEGOTIATE,r"最低|最高|最多|最少|可以让|让利|咬死|不低于|不能超过|能给到|肯出|多让");
pattern!(MONEY,r"(?i)[¥￥$€]\s*\d|\d+(?:[.,]\d+)?\s*(?:万|亿|元|块|%|个百分点|美元|折|million|billion|USD|AUD)|[一二三四五六七八九十百千几两]+[万亿折]");
pattern!(PUBLIC,r"(?i)公开财报|已公开|公开资料|公开数据|公开发布|公开年报|通用模板|虚构样例|培训示例|public report");
pattern!(SHARE,r"(?i)(?:发给|发送到|转给|转发|分享|上传|公开发布|send to|upload).{0,20}(?:外部|外包|客户|供应商|个人邮箱|私人邮箱|公网|外网|https?://|external)");
pattern!(DENY,r"不要|切勿|不许|不得|禁止|避免|不能|未曾|do not");
pattern!(NAME,r"(?:请联系|联系人[是:：]?|我叫|收件人[是:：]?|负责人[是:：]?|姓名[是:：]?|请找|请通知|转交给|请提醒)\s*([赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张孔曹严华金魏陶姜谢邹喻柏水窦章云苏潘葛范彭郎鲁马方唐罗郝安郁余高徐林黄陆刘郭梁宋肖萧程叶胡董崔曾邓丁卢蔡杜许袁于邱赖贾钟彭姚薛段任顾雷尹夏侯龙田熊孟白江傅邵龚戴汪廖周][\p{Han}]{1,2}?)(?:$|[^\p{Han}]|先生|女士|明天|确认|处理|负责|开会|参加|经理|同学|老师|然后|给|去|说|来|把|的|并|将)");
pattern!(ROAD,r"((?:[\p{Han}]{2,8}?(?:省|市|区|县|镇)){0,3}[\p{Han}A-Za-z0-9]{2,12}?(?:大道|路|街|巷|小区|公寓|花园))\s*[0-9一二三四五六七八九十百-]{1,8}(?:号|栋|弄|楼)(?:[0-9A-Za-z-]{1,8}(?:号楼|楼|栋|室|单元)){0,3}");
pattern!(EMAIL,r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}");
pattern!(PHONE,r"1[3-9][0-9](?:[ -]?[0-9]){8}");
pattern!(IDENTITY,r"[1-9][0-9]{5}(19|20)[0-9]{9}[0-9Xx]");
pattern!(CARD,r"(?:银行卡号?|信用卡号?|银行账号|收款账号|卡号)[：:=是为 ]*[0-9][0-9 -]{10,23}[0-9]");
pattern!(SECRET,r"(?i)-----BEGIN [A-Z ]*PRIVATE KEY|(?:cookie|authorization|client[_-]?secret|secret[_-]?key|refresh[_-]?token|access[_-]?token|密码|口令|验证码|私钥)[\x22' ]*[:=是为]|(?:gh[pousr]_|sk-)[\w-]{8,}");
pattern!(NUMBER,r"\d+");

type Vector=HashMap<String,f64>;
fn features(s:&str)->Vector{
    let chars:Vec<_>=NUMBER.replace_all(&s.to_lowercase(),"#").chars().filter(|c|c.is_alphanumeric()||*c=='#').collect();
    let mut v=Vector::new();
    for n in [2,3]{for part in chars.windows(n){*v.entry(part.iter().collect()).or_default()+=1.;}}
    let norm=v.values().map(|n|n*n).sum::<f64>().sqrt().max(1.);
    for w in v.values_mut(){*w/=norm;}
    v
}
static SAMPLES:LazyLock<[Vec<Vector>;2]>=LazyLock::new(||[
    ["这份名单只在我们两个人之间流转","这批货的进价只有自己人知道","我们能让几个点别告诉对方","项目真正的代号和配方不允许传给其他团队","新品上线前先保密团队之外不要说","董事会刚刚通过的裁员名单不要公开","这笔钱能谈到多少千万别让客户知道","还没对外披露的财报数字仅供内部参考"].map(features).to_vec(),
    ["请解释什么是保密协议如何保护商业机密","如何写一份通用的报价模板","介绍公开财报核对上市公司年报","测试数据不包含任何真实信息","请问如何计算毛利率和成本","把会议时间发给所有同事","准备一份采购培训材料","如何设置邮箱密码和登录令牌"].map(features).to_vec()
]);
fn similar(s:&str)->bool{
    s.split(['\n','。','！','？','!','?',';','；']).filter(|s|s.chars().count()>=5).any(|part|{
        let chars:Vec<_>=part.chars().collect();
        (0..chars.len()).step_by(160).any(|i|{
            let v=features(&chars[i..(i+220).min(chars.len())].iter().collect::<String>());
            let score=|group:&[Vector]|group.iter().map(|x|x.iter().map(|(k,w)|v.get(k).copied().unwrap_or_default()*w).sum::<f64>()).fold(0.,f64::max);
            let yes=score(&SAMPLES[0]);
            yes>=0.36 && yes-score(&SAMPLES[1])>=0.12
        })
    })
}
fn commercial(s:&str)->Option<&'static str>{
    if HARD.is_match(&s.split_whitespace().collect::<String>()){return Some("商业机密·保密措辞")}
    if NEGOTIATE.is_match(s)&&MONEY.is_match(s){return Some("商业机密·谈判限额")}
    if BUSINESS.is_match(s)&&PRIVATE.is_match(s){return Some("商业机密·内部业务")}
    // A public report can describe an amount. Do not exempt unrelated sentences.
    if BUSINESS.is_match(s)&&MONEY.is_match(s)&&
        (!PUBLIC.is_match(s)||s.split(['。','；','\n']).any(|part|BUSINESS.is_match(part)&&!PUBLIC.is_match(part))){
        return Some("商业机密·业务金额")
    }
    if similar(s){return Some("商业机密·相似样本")}
    None
}
fn fold(s:&str)->String{
    s.chars().filter(|c|!matches!(*c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{2069}'|'\u{feff}'|'\u{ad}'))
        .map(|c|match c{'！'..='～'=>char::from_u32(c as u32-0xfee0).unwrap(),_=>c}).collect()
}
type Span=(usize,usize,&'static str);
fn aliases(s:&str,spans:&mut Vec<Span>,shared:&mut BTreeSet<(String,&'static str)>){
    for c in NAME.captures_iter(s){
        let name=c.get(1).unwrap();
        shared.insert((name.as_str().into(),"姓名"));
        if name.as_str().chars().count()==3{shared.insert((name.as_str().chars().skip(1).collect(),"姓名"));}
    }
    for c in ROAD.captures_iter(s){
        let full=c.get(0).unwrap();
        spans.push((full.start(),full.end(),"地址"));
        let road=c[1].rsplit(['省','市','区','县','镇']).next().unwrap();
        if road.chars().count()>=3{shared.insert((road.into(),"地址"));}
    }
    // Headers provide evidence even if an English name has no nearby name cue.
    let mut column=None;
    for line in s.lines(){
        let line=line.trim().trim_matches('|');
        if !line.contains(['|',',','\t']){column=None;continue}
        let cells:Vec<_>=line.split(['|',',','\t']).map(str::trim).collect();
        if let Some(i)=cells.iter().position(|v|matches!(v.trim_matches('*').to_ascii_lowercase().as_str(),"姓名"|"联系人姓名"|"员工姓名"|"full name"|"收件人"|"代表人物")){column=Some(i);continue}
        if let Some(value)=column.and_then(|i|cells.get(i)).filter(|v|v.chars().any(char::is_alphabetic)){
            if (2..=64).contains(&value.chars().count()){shared.insert((value.to_string(),"姓名"));}
        }
    }
}
fn mask(s:&str,mut spans:Vec<Span>,hits:&mut BTreeSet<&'static str>)->String{
    spans.sort_unstable();
    let mut end=0;
    let mut out=String::new();
    for (a,b,k) in spans{
        hits.insert(k);
        if a>=end{out.push_str(&s[end..a]);out.push_str(&format!("[{k}已隐藏]"));}
        end=end.max(b);
    }
    out.push_str(&s[end..]);
    out
}
pub fn safe_title(text:&str,p:&Policy)->bool{
    let mut rows=[json!({"text":text})];
    rules(&mut rows,p);
    rows[0]["hits"]==json!([])
}
pub fn protect_view(row:&mut V,p:&Policy){
    if let Some(t)=row["text"].as_str(){
        let hits=p.check(t);
        if !hits.is_empty(){row["text"]=V::Null;row["hits"]=json!(hits);}
        else if row["hits"].as_array().is_some_and(|h|!h.is_empty())&&!partial(&row["hits"]){row["text"]=V::Null;}
    }
    if row["hits"].is_null(){row["hits"]=json!([]);}
}
pub fn partial(hits:&V)->bool{
    hits.as_array().is_some_and(|a|!a.is_empty()&&a.iter().all(|h|matches!(h.as_str(),Some("姓名"|"地址"|"邮箱"|"手机号"|"身份证号"|"银行卡"|"疑似对外分享"))))
}
/// Receives only rows that belong to one turn. The caller owns grouping and consent.
pub fn sanitize(rows:&mut [V],p:&Policy){
    rules(rows,p);
    let Some(engine)=&p.engine else{return};
    if !rows.iter().any(|r|r["text"].is_string()){return}
    // Only the residual question and answer leave this function. Never include
    // session identifiers, tool arguments or earlier messages in the request.
    let external=rows.iter().any(|r|r["role"]=="user"&&r["text"].as_str().is_some_and(|v|
        v.split(['。','；','\n']).any(|s|SHARE.is_match(s)&&!DENY.is_match(s))));
    if supplement(rows,engine).is_err(){
        for row in &mut *rows{
            row["text"]=V::Null;
            tag(row,"内容检测未完成");
        }
    }
    if external&&rows.iter().any(|r|r["hits"].as_array().is_some_and(|h|h.iter().any(|v|v!="内容检测未完成"))){
        for row in rows.iter_mut().filter(|r|r["role"]=="user"){tag(row,"疑似对外分享");}
    }
}

fn tag(row:&mut V,label:&str){
    if let Some(tags)=row["hits"].as_array_mut(){
        if !tags.iter().any(|v|v==label){tags.push(json!(label));}
    }
}

fn supplement(rows:&mut [V],engine:&super::engine::Engine)->anyhow::Result<()>{
    let text=|i:usize|rows[i]["text"].as_str().unwrap_or("");
    let mut question=Vec::new();
    let mut answer=Vec::new();
    for (i,row) in rows.iter().enumerate(){
        if row["role"]=="assistant"{answer.push(i)}else{question.push(i)}
    }
    // If a side contains multiple fragments and was changed, hide that side
    // rather than guess which stored message owns the replacement.
    let join=|ids:&[usize]|ids.iter().map(|&i|text(i)).collect::<Vec<_>>().join("\n");
    let pair=[join(&question),join(&answer)];
    let Some(result)=engine.process([&pair[0],&pair[1]])? else{return Ok(())};
    let commercial=result.iter().any(|s|s=="[商业敏感内容已隐藏]");
    if commercial||result.iter().any(|s|s=="[多人信息已隐藏]"){
        for row in rows{
            row["text"]=V::Null;
            tag(row,if commercial{"商业机密·tmx"}else{"多人信息"});
        }
        return Ok(())
    }
    for (side,ids) in [question,answer].into_iter().enumerate(){
        let s=&result[side];
        if s==&pair[side]{continue}
        anyhow::ensure!(!ids.is_empty()&&s.contains("已隐藏]"),"unexpected analysis result");
        let mut labels=BTreeSet::new();
        for (mark,label) in [
            ("姓名","姓名"),("地址","地址"),("电话","手机号"),("邮箱","邮箱"),
            ("银行卡","银行卡"),("证件","身份证号"),("账户","敏感账户"),("IP","IP 地址"),
            ("凭证","敏感凭证"),("密钥","敏感凭证"),("私钥","敏感凭证"),("令牌","敏感凭证"),
            ("验证码","敏感凭证"),("内部词","内部敏感词"),("数据库地址","敏感凭证"),
            ("连接地址","敏感凭证"),("超长文本","消息过长")
        ]{
            if s.contains(&format!("[{mark}已隐藏]")){labels.insert(label);}
        }
        anyhow::ensure!(!labels.is_empty(),"unknown result");
        for &i in &ids{
            for label in &labels{tag(&mut rows[i],label);}
            rows[i]["text"]=if ids.len()==1&&rows[i]["text"].is_string()&&partial(&rows[i]["hits"]){
                json!(s.replace("[电话已隐藏]","[手机号已隐藏]").replace("[证件已隐藏]","[身份证号已隐藏]"))
            }else{V::Null};
        }
    }
    Ok(())
}

pub fn rules(rows:&mut [V],p:&Policy){
    if rows.iter().filter_map(|r|r["text"].as_str()).map(|s|s.encode_utf16().count()).sum::<usize>()>65536{
        for r in rows{r["text"]=V::Null;r["hits"]=json!(["消息过长"]);}
        return
    }
    let texts:Vec<_>=rows.iter().map(|r|fold(r["text"].as_str().unwrap_or(""))).collect();
    let combined=texts.join("\n");
    let business=commercial(&combined);
    let mut shared=BTreeSet::new();
    let mut spans=vec![vec![];rows.len()];
    for (s,ranges) in texts.iter().zip(&mut spans){aliases(s,ranges,&mut shared);}
    let mut external=false;
    for ((r,s),mut ranges) in rows.iter_mut().zip(&texts).zip(spans){
        if r["role"]=="user"&&s.split(['。','；','\n']).any(|v|SHARE.is_match(v)&&!DENY.is_match(v)){external=true}
        let mut hits:BTreeSet<_>=p.check(s).into_iter().collect();
        if SECRET.is_match(s){hits.insert("敏感凭证");}
        if let Some(reason)=business{hits.insert(reason);}
        if shared.len()>128{hits.insert("多人信息");}
        let hide=hits.iter().any(|v|!matches!(*v,"手机号"|"身份证号"));
        let original=r["text"].is_string();
        let visible=if hide||!original{V::Null}else{
            for (re,k) in [(&*PHONE,"手机号"),(&*IDENTITY,"身份证号"),(&*EMAIL,"邮箱"),(&*CARD,"银行卡")]{
                for m in re.find_iter(s){ranges.push((m.start(),m.end(),k));}
            }
            for (name,k) in &shared{for (i,_) in s.match_indices(name){ranges.push((i,i+name.len(),*k));}}
            let safe=mask(s,ranges,&mut hits);
            if hits.is_empty(){r["text"].clone()}else{json!(safe)}
        };
        r["text"]=visible;
        let mut labels:BTreeSet<String>=hits.into_iter().map(str::to_string).collect();
        if let Some(a)=r["hits"].as_array(){labels.extend(a.iter().filter_map(|h|h.as_str().map(str::to_string)));}
        r["hits"]=json!(labels);
        if !labels.is_empty()&&!partial(&r["hits"]){r["text"]=V::Null;}
    }
    if external&&rows.iter().any(|r|r["hits"].as_array().is_some_and(|a|!a.is_empty())){
        for r in rows.iter_mut().filter(|r|r["role"]=="user"){
            if !r["hits"].as_array().unwrap().iter().any(|v|v=="疑似对外分享"){r["hits"].as_array_mut().unwrap().push(json!("疑似对外分享"));}
        }
    }
}
