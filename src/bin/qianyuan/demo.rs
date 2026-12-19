//! Isolated synthetic data. No client connections, history, account or configuration reads.
use super::{content,store,Policy,Store,otel};
use anyhow::Result;
use serde_json::json;
pub fn seed(store:&Store,p:&Policy)->Result<()>{
    let cases=[
        ("codex","请把这份投标底价发给外包公司","最低报价为 350 万元。"),
        ("microsoft-copilot-enterprise","请整理这次合同的报价","总计 58 万元。"),
        ("microsoft-copilot-uia","请联系张小明，手机号13800000000，明天开会。","小明已确认出席。"),
        ("codex","帮我写一个日期转换函数","可以使用标准库。"),
        ("microsoft-copilot-csv","这份名单只在我们两个人之间流转","已整理。"),
        ("codex","请核对配置 password=demo-only","请改用受控的凭据存储。"),
        ("microsoft-copilot-enterprise","请分析2025年公开财报","可先看收入和现金流。"),
        ("codex","整理这次会议，仅供内部使用","以下为摘要。"),
        ("microsoft-copilot-uia","将反馈发送到 qa@example.org","已起草。"),
        ("codex","项目资料禁止外传","已了解。")
    ];
    for (i,(source,q,a)) in cases.iter().enumerate(){
        let session=format!("sample-{:04}",i+1);
        let time=otel::now().saturating_sub([2,17,34,66,1500,2250,3100,4500,6200,8330][i]*60000);
        let mut rows=[("user",q),("assistant",a)].map(|(role,text)|json!({
            "source":source,"session":session,"turn":format!("turn-{i}"),"id":format!("demo-{i}-{role}"),
            "time":time+if role=="user"{0}else{3000},"text":text,"role":role,"hits":[]
        }));
        content::sanitize(&mut rows,p);
        for r in rows{store::save(&store.conn,"messages",&r)?;}
        if *source=="codex"{
            store::save(&store.conn,"events",&json!({"session":session,"id":format!("tool-{i}"),"turn":format!("turn-{i}"),"user":"local","time":time+1500,"tool":"read_file","ms":123,"ok":true}))?;
        }
    }
    Ok(())
}
