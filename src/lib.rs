use serde::{Deserialize,Serialize};
#[derive(Serialize,Deserialize,PartialEq,Debug,Clone)]
pub struct Event{
pub id:String,pub user:String,pub session:String,pub tool:String,pub time:u64,pub ms:u64,pub ok:bool,pub model:Option<String>,pub tokens:Option<u32>
}
pub fn parse(line:&str)->Result<Event,&'static str>{
let e:Event=serde_json::from_str(line).map_err(|_|"invalid event")?;
if e.time==0||e.time>4102444800000||[&e.id,&e.user,&e.session,&e.tool].into_iter().chain(e.model.iter()).any(|s|s.is_empty()||s.len()>64||!s.bytes().all(|c|c.is_ascii_alphanumeric()||b"-_.".contains(&c))){return Err("invalid metadata")}
Ok(e)
}
#[test]fn privacy(){
let e=parse(r#"{"id":"1","user":"u","session":"s","tool":"read","time":1,"ms":3,"ok":true,"prompt":"SECRET"}"#).unwrap();
assert!(!serde_json::to_string(&e).unwrap().contains("SECRET"));
}

