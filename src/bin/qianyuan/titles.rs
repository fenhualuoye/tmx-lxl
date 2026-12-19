use super::policy::Policy;
use rusqlite::Connection;
use serde_json::{json,Value as V};
use std::{collections::{HashMap,HashSet},path::Path,fs::File,io::{BufRead,BufReader}};

fn clean(s:&str,policy:&Policy,limit:usize)->Option<String>{
    let text=s.trim();
    if text.is_empty() || text.len()>16000 || !super::content::safe_title(text,policy) ||
        text.contains("://") || text.contains("-----BEGIN") || text.contains('@') ||
        text.contains(":\\") || text.contains("<environment_context") ||
        text.starts_with('#') || text.starts_with('<') || text.starts_with('{') ||
        text.contains(&char::from(96).to_string().repeat(3)){
        return None;
    }
    let title=text.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count()>limit{
        Some(format!("{}…",title.chars().take(limit).collect::<String>()))
    }else{Some(title)}
}

// Attach display-only titles to the API response, never the persistent audit record.
pub fn enrich(events:&mut [V],db:&Connection,policy:&Policy,home:&Path,consent:bool){
    let wanted:HashSet<String>=events.iter().filter(|e|e["source"].as_str().unwrap_or("codex")=="codex")
        .filter_map(|e|e["session"].as_str().map(str::to_owned)).collect();
    let mut names=HashMap::new();
    if let Ok(file)=File::open(home.join("session_index.jsonl")){
        for line in BufReader::new(file).lines().map_while(Result::ok){
            let Ok(entry)=serde_json::from_str::<V>(&line) else{continue};
            let Some(id)=entry["id"].as_str() else{continue};
            if !wanted.contains(id){continue}
            if let Some(name)=entry["thread_name"].as_str(){
                names.insert(id.to_owned(),(clean(name,policy,140),"native"));
            }
        }
    }
    // Consent permits a preview only from already captured, unflagged messages.
    if consent{
        if let Ok(mut stmt)=db.prepare("SELECT session,payload FROM messages WHERE source='codex' ORDER BY time,rowid"){
            if let Ok(rows)=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))){
                for (id,payload) in rows.flatten(){
                    if !wanted.contains(&id)||names.contains_key(&id){continue}
                    let Ok(m)=serde_json::from_str::<V>(&payload) else{continue};
                    if m["role"]!="user"{continue}
                    let title=if m["hits"].as_array().is_some_and(|v|v.is_empty()){m["text"].as_str().and_then(|s|clean(s,policy,42))}else{None};
                    names.insert(id,(title,"preview"));
                }
            }
        }
    }
    for event in events {
        if event["source"].as_str().unwrap_or("codex")!="codex"{continue}
        if let Some((Some(title),kind))=names.get(event["session"].as_str().unwrap_or("")){
            event["sessionTitle"]=json!(title);
            event["titleSource"]=json!(kind);
        }
    }
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]
 fn titles_are_scoped_and_redacted(){
    let root=std::env::temp_dir().join(format!("qy-title-{}-{}",std::process::id(),crate::otel::now()));
    std::fs::create_dir_all(&root).unwrap();
    let policy=Policy::new(&root).unwrap();
    let store=crate::store::Store::open(&root,&root.join("test.sqlite3")).unwrap();
    let a=json!({"id":"s1","thread_name":"First"});
    let b=json!({"id":"s1","thread_name":"Renamed"});
    let c=json!({"id":"s2","thread_name":"password=example"});
    std::fs::write(root.join("session_index.jsonl"),format!("{a}\n{b}\n{c}\n")).unwrap();
    for id in ["s2","s3","s4"]{
         crate::store::save(&store.conn,"messages",&json!({"id":id,"role":"user","session":id,"time":1,"text":"Allowed preview","hits":if id=="s4"{json!(["blocked"])}else{json!([])}})).unwrap();
    }
    let mut rows=vec![json!({"session":"s1"}),json!({"session":"s1","source":"github-copilot"}),json!({"session":"s2"}),json!({"session":"s3"}),json!({"session":"s4"})];
    enrich(&mut rows,&store.conn,&policy,&root,false);
    assert_eq!(rows[0]["sessionTitle"],"Renamed");
    assert!(rows[1..].iter().all(|r|r["sessionTitle"].is_null()));
    enrich(&mut rows,&store.conn,&policy,&root,true);
    assert_eq!(rows[3]["titleSource"],"preview");
    assert!(rows[2]["sessionTitle"].is_null()&&rows[4]["sessionTitle"].is_null());
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
 }
}
