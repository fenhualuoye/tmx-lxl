use super::{policy::Policy,store::save};
use anyhow::Result;
use serde_json::{Value as V,json};
use sha2::{Sha256,Digest};
use std::{collections::HashMap,time::{SystemTime,UNIX_EPOCH}};
use rusqlite::Connection;
type Map=HashMap<String,String>;
pub fn now()->u64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64}
fn hash(v:V)->String{format!("{:x}",Sha256::digest(v.to_string().as_bytes()))}
fn arr(v:&V)->&[V]{v.as_array().map_or(&[],Vec::as_slice)}
fn valid(s:&str)->bool{!s.is_empty()&&s!="redacted"&&s.len()<=96&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"_.-".contains(&b))}
fn get<'a>(m:&'a Map,keys:&[&str])->&'a str{keys.iter().find_map(|k|m.get(*k)).map_or("",String::as_str)}
fn nanos(v:&V)->Option<u64>{
 let n=v.as_u64().or_else(||v.as_str()?.parse().ok())?;
 (n>=1000000).then_some(n)
}
fn stamp(row:&V,a:&Map)->u64{
 nanos(&row["timeUnixNano"]).or_else(||{
 let n=chrono::DateTime::parse_from_rfc3339(a.get("event.timestamp")?).ok()?.timestamp_millis();
 if n<=0{return None}
 (n as u64).checked_mul(1_000_000)
 }).or_else(||nanos(&row["observedTimeUnixNano"])).unwrap_or_else(||now()*1_000_000)
}
fn attrs(resource:&V,row:&V)->Map{
 let mut m=Map::new();
 for v in arr(resource).iter().chain(arr(row)){
   let Some(k)=v["key"].as_str() else{continue};
   for field in ["stringValue","boolValue","intValue","doubleValue"]{
    if let Some(x)=v["value"].get(field){
     if x.is_string()||x.is_number()||x.is_boolean(){m.insert(k.into(),x.as_str().map(str::to_owned).unwrap_or_else(||x.to_string()));}
     break
    }
   }
 }
 m
}
fn usage(a:&Map,session:&str,ns:u64,model:Option<&str>)->Option<V>{
 if !matches!(get(a,&["event.kind"]),"response.completed"|"response_completed"|"completed"){return None}
 let count=|keys:&[&str]|->Option<u64>{keys.iter().find_map(|k|{let v=a.get(*k)?;if v.len()>15||!v.bytes().all(|b|b.is_ascii_digit()){return None}v.parse().ok()})};
 let input=count(&["input_token_count","input_tokens"]);
 let output=count(&["output_token_count","output_tokens"]);
 let cached=count(&["cached_token_count","cached_input_tokens"]);
 let reasoning=count(&["reasoning_token_count","reasoning_output_tokens"]);
 let total=count(&["total_token_count","total_tokens"]).or_else(||Some(input?+output?));
 if input.is_none()&&output.is_none()&&total.is_none(){return None}
 let response=get(a,&["response.id","response_id"]);
 let fingerprint=if !response.is_empty()&&response.len()<=256{json!(hash(json!(response)))}else{json!([ns.to_string(),model,input,output,total])};
 Some(json!({"id":hash(json!([session,fingerprint])),"session":session,"user":"local","time":ns/1000000,"model":model,"input":input,"output":output,"cached":cached,"reasoning":reasoning,"total":total}))
}
pub fn ingest(conn:&mut Connection,pol:&mut Policy,doc:&V,allow:bool,filtered:bool)->Result<(V,bool)>{
 let tx=conn.transaction()?;
 let mut logs=vec![];
 let mut observed=false;
 for group in arr(&doc["resourceLogs"]){
 for scope in arr(&group["scopeLogs"]){
 for row in arr(&scope["logRecords"]){
  let a=attrs(&group["resource"]["attributes"],&row["attributes"]);
  let name=a.get("event.name").map(String::as_str).or_else(||row["eventName"].as_str()).or_else(||row["body"]["stringValue"].as_str()).unwrap_or("");
  if !name.starts_with("codex.")||!name[6..].bytes().all(|x|x.is_ascii_lowercase()||x==b'_'){continue}
  observed=true;
  let ns=stamp(row,&a);
  let time=ns/1_000_000;
  let raw=get(&a,&["turn.id","turn_id"]);
  let turn=if !raw.is_empty(){Some(hash(json!(["turn",raw])))}else{a.get("audit.turn").filter(|s|s.len()==64&&s.bytes().all(|v|v.is_ascii_hexdigit())).cloned()};
  let mut safe=Map::new();
  safe.insert("event.name".into(),name.into());
  if let Some(id)=&turn{safe.insert("audit.turn".into(),id.clone());}
  for key in ["conversation.id","conversation_id","thread.id","tool.name","tool_name","success","tool.success","call_id","tool.call_id","duration_ms","tool.duration_ms","model"]{
   if let Some(val)=a.get(key){safe.insert(key.into(),pol.label(val,!filtered));}
  }
  let session=get(&safe,&["conversation.id","conversation_id","thread.id"]);
  if !valid(session){continue}
  let m=get(&safe,&["model"]);let model=valid(m).then_some(m);
  if allow&&!filtered&&matches!(name,"codex.user_prompt"|"codex.agent_response"){
    let (role,body)=if name=="codex.user_prompt"{("user",get(&a,&["prompt","user_prompt","user.prompt"]))}else{("assistant",get(&a,&["response","agent_response","agent.response","message","response_text"]))};
    if !body.trim().is_empty()&&!matches!(body.trim().to_lowercase().as_str(),"redacted"|"<redacted>"|"[redacted]"){
      let hits=if body.encode_utf16().count()>200000{vec!["消息过长"]}else{pol.check(body)};
      let id=hash(json!(["codex",session,turn.as_ref().map_or(json!(time),|v|json!(v)),role,if turn.is_some(){""}else{body}]));
      save(&tx,"messages",&json!({"id":id,"source":"codex","session":session,"time":time,"turn":turn,"role":role,"hits":hits,"text":hits.is_empty().then_some(body)}))?;
    }
  }
  if name=="codex.sse_event"&&!filtered{
    if let Some(mut v)=usage(&a,session,ns,model){
      if let Some(t)=&turn{v["turn"]=json!(t)}
      save(&tx,"usage",&v)?;
    }
  }
  if filtered&&name=="codex.tool_result"{
    let tool=get(&safe,&["tool_name","tool.name"]);
    let ok=get(&safe,&["success","tool.success"]);
    if valid(tool)&&matches!(ok,"true"|"false"){
      let id=get(&safe,&["call_id","tool.call_id"]);
      let item=if id.is_empty()||id=="redacted"{json!([ns.to_string(),tool])}else{json!(id)};
      let ms=get(&safe,&["duration_ms","tool.duration_ms"]).parse::<u64>().ok();
      let mut v=json!({"id":&hash(json!([session,item]))[..24],"user":"local","session":session,"time":time,"tool":tool,"ok":ok=="true","ms":ms,"tokens":null,"model":model});
      if let Some(t)=&turn{v["turn"]=json!(t)}
      // Only store the redacted callback or the local fallback after a delivery failure.
      save(&tx,"events",&v)?;
    }
  }
  if !filtered{
    let fields:Vec<_>=safe.into_iter().map(|(k,v)|json!({"key":k,"value":{"stringValue":v}})).collect();
    logs.push(json!({"timeUnixNano":ns.to_string(),"attributes":fields}));
  }
 }}}
 tx.commit()?;
 Ok((json!({"resourceLogs":[{"scopeLogs":[{"logRecords":logs}]}]}),observed))
}
