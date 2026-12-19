//! Risk identity includes the rule set: an escalation must not inherit a closed review.
use super::{store::Store,otel,answer,error,Response};
use anyhow::Result;
use rusqlite::params;
use serde_json::{Value as V,json};
use sha2::{Digest,Sha256};
use std::collections::{BTreeMap,BTreeSet};

pub fn list(db:&Store)->Result<Vec<V>>{
    let mut groups=BTreeMap::new();
    for r in db.rows("messages")?{
        let Some(hits)=r["hits"].as_array().filter(|h|!h.is_empty()) else{continue};
        let source=r["source"].as_str().unwrap_or("codex");
        let session=r["session"].as_str().unwrap_or("");
        let turn=r["turn"].as_str().filter(|v|!v.is_empty()).or_else(||r["id"].as_str()).unwrap_or("");
        let key=json!([source,session,turn]).to_string();
        let (event,rules)=groups.entry(key).or_insert_with(||(
            json!({"source":source,"session":session,"message":r["id"],"time":r["time"],
                "state":"待复核","history":[],"version":0}),BTreeSet::<String>::new()));
        rules.extend(hits.iter().filter_map(|h|h.as_str().map(str::to_string)));
        if r["time"].as_i64()>event["time"].as_i64(){event["time"]=r["time"].clone();}
    }
    let mut risks=BTreeMap::new();
    for (key,(mut item,rules)) in groups{
        let id=format!("{:x}",Sha256::digest(json!([key,rules]).to_string()));
        let high=rules.iter().any(|r|matches!(r.as_str(),"数据库密码"|"API 密钥"|"身份证号"|"银行卡"|"敏感账户"|"敏感凭证"|"疑似对外分享"));
        let medium=rules.iter().any(|r|r.starts_with("商业机密")||matches!(r.as_str(),"内部敏感词"|"多人信息"));
        item["level"]=json!(if high{"高"}else if medium{"中"}else{"低"});
        item["rules"]=json!(rules);
        item["id"]=json!(id);
        risks.insert(id,item);
    }
    let mut stmt=db.conn.prepare("SELECT risk_id,state,reviewed_at,id FROM risk_reviews ORDER BY id")?;
    let mut rows=stmt.query([])?;
    while let Some(row)=rows.next()?{
        if let Some(item)=risks.get_mut(&row.get::<_,String>(0)?){
            item["state"]=json!(row.get::<_,String>(1)?);
            item["version"]=json!(row.get::<_,i64>(3)?);
            let record=json!({"state":item["state"],"time":row.get::<_,i64>(2)?});
            item["history"].as_array_mut().unwrap().push(record);
        }
    }
    let mut result:Vec<_>=risks.into_values().collect();
    result.sort_by_key(|r|std::cmp::Reverse(r["time"].as_i64()));
    Ok(result)
}
pub fn review(db:&mut Store,req:&V)->Result<Response>{
    let Some(id)=req["id"].as_str() else{return Ok(error(400))};
    let Some(next)=req["state"].as_str() else{return Ok(error(400))};
    let Some(item)=list(db)?.into_iter().find(|r|r["id"]==id) else{return Ok(error(404))};
    if req["version"]!=item["version"]{return Ok(error(409))}
    let allowed=matches!((item["state"].as_str().unwrap(),next),
        ("待复核","处理中"|"误报")|("处理中","已解决"|"误报"|"待复核")|("已解决"|"误报","待复核"));
    if !allowed{return Ok(error(400))}
    let changed=db.conn.execute("INSERT INTO risk_reviews(risk_id,state,reviewed_at)
        SELECT ?1,?2,?3 WHERE coalesce((SELECT max(id) FROM risk_reviews WHERE risk_id=?1),0)=?4",
        params![id,next,otel::now(),req["version"].as_i64()])?;
    if changed!=1{return Ok(error(409))}
    Ok(answer(200,json!({"saved":true})))
}
