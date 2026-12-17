use super::{policy::Policy,store::Store};
use anyhow::Result;
use serde_json::{Value as V,json};
use std::collections::HashMap;
#[derive(Default)]
struct Group{source:String,session:String,time:i64,chat_time:i64,items:Vec<V>,ops:Vec<V>,uses:Vec<V>}
fn time(v:&V)->i64{v["time"].as_i64().unwrap_or(0)}
fn txt(v:&V)->&str{v.as_str().unwrap_or("")}
pub fn search(db:&mut Store,policy:&Policy,q:&V)->Result<V>{
 db.sync_ms()?;
 let mut groups:Vec<Group>=vec![];
 let mut ids=HashMap::new();
 for table in ["events","usage","messages"]{
  for v in db.rows(table)?{
   let source=v["source"].as_str().unwrap_or("codex");
   let session=txt(&v["session"]);
   if !txt(&q["source"]).is_empty()&&q["source"]!=source{continue}
   let key=format!("{source}/{session}");
   let index=*ids.entry(key).or_insert_with(||{groups.push(Group{source:source.into(),session:session.into(),..Default::default()});groups.len()-1});
   let g=&mut groups[index];
   g.time=g.time.max(time(&v));
   match table{
    "events"=>g.ops.push(v),
    "usage"=>g.uses.push(v),
    _=>{
      g.chat_time=g.chat_time.max(time(&v));
      let hits=if v["hits"].as_array().is_some_and(|a|!a.is_empty()){v["hits"].clone()}else{json!(policy.check(txt(&v["text"])))};
      let text=if hits==json!([]){v["text"].clone()}else{V::Null};
      let mut m=json!({"id":v["id"],"role":v["role"],"time":v["time"],"hits":hits,"text":text});
      if let Some(turn)=v.get("turn"){m["turn"]=turn.clone()}
      g.items.push(m)
    }
   }
  }
 }
 let mut found=vec![];
 let mut detail=V::Null;
 let needle=txt(&q["q"]).trim().chars().take(256).collect::<String>().to_lowercase();
 let flagged=q["flagged"]==true;
 for mut g in groups{
   g.items.sort_by_key(|m|(m["time"].as_i64().unwrap_or(i64::MAX),m["role"]!="user"));
   let first=g.items.iter().find(|m|(!flagged||m["hits"]!=json!([]))&&(needle.is_empty()||txt(&m["text"]).to_lowercase().contains(&needle)||m["hits"].as_array().is_some_and(|a|a.iter().any(|h|txt(h).to_lowercase().contains(&needle)))));
   if first.is_none()&&(flagged||!g.session.to_lowercase().contains(&needle)){continue}
   let key=format!("{}/{}",g.source,g.session);
   let mut summary=json!({"key":key,"source":g.source,"session":g.session,"time":if q["activity"]==true{g.chat_time}else{g.time},"messages":g.items.len(),"marked":g.items.iter().filter(|m|m["hits"]!=json!([])).count(),"tools":g.ops.len()});
   if let Some(m)=first{summary["first"]=m["id"].clone()}
   found.push(summary);
   if q["key"]==key{detail=turns(g,key)}
 }
 found.sort_by_key(|s|std::cmp::Reverse(time(s)));
 Ok(json!({"groups":found,"detail":detail}))
}
fn turns(g:Group,key:String)->V{
 let mut turns:Vec<V>=vec![];
 let mut by_id=HashMap::<String,usize>::new();
 for m in g.items{
   let id=txt(&m["turn"]);
   let mut ix=by_id.get(id).copied();
   if ix.is_none()&&id.is_empty()&&m["role"]=="assistant"&&turns.last().and_then(|t|t["messages"].as_array()?.last()).is_some_and(|p|p["role"]=="user"){ix=Some(turns.len()-1)}
   let ix=ix.unwrap_or_else(||{
      let linked=!id.is_empty();
      turns.push(json!({"id":if linked{&m["turn"]}else{&m["id"]},"matched":linked.then_some("id"),"messages":[],"tools":[],"tokens":null,"responses":0}));
      if linked{by_id.insert(id.to_owned(),turns.len()-1);}
      turns.len()-1
   });
   turns[ix]["messages"].as_array_mut().unwrap().push(m);
 }
 let mut missing=json!({"tools":0,"responses":0});
 let windows:Vec<_>=turns.iter().enumerate().filter_map(|(i,t)|{
    let msgs=t["messages"].as_array()?;
    let a=time(msgs.iter().find(|m|m["role"]=="user"&&time(m)>0)?);
    let b=time(msgs.iter().rev().find(|m|m["role"]=="assistant")?);
    (b>=a).then_some((i,a,b))
 }).collect();
 for (field,records) in [("tools",g.ops),("responses",g.uses)]{
   for row in records{
    let id=txt(&row["turn"]);
    let mut ix=by_id.get(id).copied();
    if ix.is_none()&&g.source=="codex"{
     let mut matches=windows.iter().filter(|(i,a,b)|time(&row)>=*a&&time(&row)<=*b&&(id.is_empty()||turns[*i]["matched"].is_null()));
     if let (Some(&(j,_,_)),None)=(matches.next(),matches.next()){ix=Some(j);turns[j]["matched"]=json!("time")}
    }
    let Some(i)=ix else{missing[field]=json!(missing[field].as_u64().unwrap_or(0)+1);continue};
    let t=&mut turns[i];
    if field=="tools"{t["tools"].as_array_mut().unwrap().push(json!({"tool":row["tool"],"ok":row["ok"],"ms":row["ms"],"time":row["time"]}))}
    else{t["responses"]=json!(t["responses"].as_u64().unwrap_or(0)+1);if let Some(n)=row["total"].as_u64(){t["tokens"]=json!(t["tokens"].as_u64().unwrap_or(0)+n)}}
   }
 }
 json!({"key":key,"turns":turns,"unlinked":missing})
}
