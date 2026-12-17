use tiny_http::{Response,Server,Header};
use std::{io::{Read,Write},fs,collections::BTreeMap};
use ai_audit::{parse,Event};
fn key(e:&Event)->(String,String,String){(e.user.clone(),e.session.clone(),e.id.clone())}
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
let server=Server::http("127.0.0.1:17861")?;
let mut rows=BTreeMap::new();
let path="events.jsonl";
if std::path::Path::new(path).try_exists()?{
for line in fs::read_to_string(path)?.lines(){let e=parse(line)?;rows.insert(key(&e),e);}
}
let mut file=fs::OpenOptions::new().create(true).append(true).open(path)?;
for mut r in server.incoming_requests(){
let local=r.headers().iter().any(|h|h.field.equiv("Host")&&h.value.as_str()=="127.0.0.1:17861");
let mut mime="text/plain";
let (code,body)=if !local||r.headers().iter().any(|h|h.field.equiv("Origin")){(403,String::new())}
else{match (r.method().as_str(),r.url()){
("GET","/")=>{mime="text/html; charset=utf-8";(200,include_str!("../../web/dist/index.html").to_string())},
("GET","/events")=>{mime="application/json";(200,serde_json::to_string(&rows.values().collect::<Vec<_>>())?)},
("POST","/events")=>{
let mut buf=String::new();
if r.as_reader().take(65537).read_to_string(&mut buf).is_err()||buf.len()>65536{(400,String::new())}
else if let Ok(e)=parse(&buf){
if let Some(old)=rows.get(&key(&e)){(if old==&e{200}else{409},String::new())}
else{writeln!(file,"{}",serde_json::to_string(&e)?)?;file.sync_data()?;rows.insert(key(&e),e);(201,String::new())}
}else{(400,String::new())}},
_=>(404,String::new())
}};
let _=r.respond(Response::from_string(body).with_status_code(code).with_header(Header::from_bytes("Content-Type",mime).unwrap()).with_header(Header::from_bytes("Cache-Control","no-store").unwrap()));
}Ok(())}

