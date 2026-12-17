use super::*;
use std::fs;
fn fixture(name:&str)->(PathBuf,Store,Policy){
 let root=std::env::temp_dir().join(format!("qy-{}-{name}-{}",std::process::id(),otel::now()));
 fs::create_dir_all(&root).unwrap();
 let db=Store::open(&root,&root.join("audit.sqlite3")).unwrap();
 let p=Policy::new(&root).unwrap();
 (root,db,p)
}
fn record(event:&str,extra:V)->V{
 let mut a=json!({"event.name":event,"conversation.id":"synthetic-session","turn.id":"demo-turn","event.timestamp":"2026-12-16T08:00:00.234Z"});
 a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
 let attributes:Vec<_>=a.as_object().unwrap().iter().map(|(k,v)|json!({"key":k,"value":{"stringValue":v}})).collect();
 json!({"attributes":attributes,"timeUnixNano":"0"})
}
#[test]
fn replay_uses_one_response_and_omits_sensitive_body(){
 let (root,mut db,mut p)=fixture("replay");
 p.change(json!(["private-test"])).unwrap();
 let logs=json!({"resourceLogs":[{"scopeLogs":[{"logRecords":[
 record("codex.user_prompt",json!({"prompt":"test question"})),
 record("codex.agent_response",json!({"response":"PRIVATE-test"})),
 record("codex.tool_result",json!({"tool.name":"read","call_id":"one","tool.success":"true","tool.duration_ms":"10","arguments":"NEVER_SEND"})),
 record("codex.sse_event",json!({"event.kind":"response.completed","response.id":"response-x","input_tokens":"1236293","cached_input_tokens":"1110656","output_tokens":"8965","reasoning_output_tokens":"746","total_tokens":"1245258"}))
 ]}]}]});
 let (filtered,_)=otel::ingest(&mut db.conn,&mut p,&logs,true,false).unwrap();
 assert_eq!(db.counts().unwrap()["events"],0);
 for k in ["test question","PRIVATE-test","NEVER_SEND","response-x"]{assert!(!filtered.to_string().contains(k))}
 otel::ingest(&mut db.conn,&mut p,&logs,true,false).unwrap();
 otel::ingest(&mut db.conn,&mut p,&filtered,false,true).unwrap();
 otel::ingest(&mut db.conn,&mut p,&filtered,false,true).unwrap();
 assert_eq!(db.counts().unwrap(),json!({"events":1,"usage":1,"messages":2}));
 let q=dialogue::search(&mut db,&p,&json!({"key":"codex/synthetic-session","flagged":true})).unwrap();
 let turn=&q["detail"]["turns"][0];
 assert_eq!(turn["tokens"],1245258);
 assert_eq!(turn["responses"],1);
 assert_eq!(turn["tools"][0]["ms"],10);
 assert_eq!(turn["tools"][0]["time"],1797408000234_i64);
 assert_eq!(q["groups"][0]["marked"],1);
 assert!(!db.rows("messages").unwrap().iter().any(|m|m.to_string().contains("PRIVATE-test")));
 drop(db);
 let db=Store::open(&root,&root.join("audit.sqlite3")).unwrap();
 assert_eq!(db.rows("usage").unwrap()[0]["total"],1245258);
 drop(db);fs::remove_dir_all(root).unwrap();
}
#[test]
fn opt_out_and_import_are_idempotent(){
 let (root,mut db,mut p)=fixture("history");
 let logs=json!({"resourceLogs":[{"scopeLogs":[{"logRecords":[record("codex.user_prompt",json!({"prompt":"not allowed"}))]}]}]});
 otel::ingest(&mut db.conn,&mut p,&logs,false,false).unwrap();
 assert!(db.rows("messages").unwrap().is_empty());
 fs::create_dir_all(root.join("microsoft-history")).unwrap();
 fs::write(root.join("microsoft-history/messages.json"),r#"[{"source":"microsoft-copilot-uia","session":"abc","id":"u1","role":"user","time":123,"text":"testword","hits":[]}]"#).unwrap();
 db.sync_ms().unwrap();
 p.change(json!(["testword"])).unwrap();
 let q=dialogue::search(&mut db,&p,&json!({"key":"microsoft-copilot-uia/abc"})).unwrap();
 assert_eq!(q["groups"][0]["marked"],1);
 assert_eq!(q["detail"]["turns"][0]["messages"][0]["text"],V::Null);
 assert_eq!(db.rows("messages").unwrap().len(),1);
 drop(db);fs::remove_dir_all(root).unwrap();
}
