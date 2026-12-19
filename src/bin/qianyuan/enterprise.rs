//! Enterprise data comes only from the fixed Graph worker, never from browser JSON.
use super::{answer, error, policy::Policy, store, App, Response, V};
use anyhow::{ensure, Result};
use rusqlite::{Connection, OptionalExtension};
use serde_json::json;
use std::{env, process::Stdio, time::Duration};
use tokio::{process::Command, sync::Mutex, time::timeout};

const SOURCE: &str = "microsoft-copilot-enterprise";
pub const ENV: [&str; 4] = ["QY_M365_TENANT_ID", "QY_M365_CLIENT_ID", "QY_M365_USER_ID", "QY_M365_CLIENT_SECRET"];
static SYNC: Mutex<()> = Mutex::const_new(());

fn configured() -> bool {
    ENV.iter().all(|k| env::var(k).is_ok_and(|v| !v.trim().is_empty()))
}
pub fn status(app: &App) -> Result<Response> {
    let core = app.core.lock().map_err(|_| anyhow::anyhow!("lock"))?;
    let (messages, sessions, last): (i64, i64, Option<i64>) = core.store.conn.query_row(
        "SELECT count(*),count(DISTINCT session),max(time) FROM messages WHERE source=?1",
        [SOURCE], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    Ok(answer(200,json!({"configured": !app.preview && configured(), "messages": messages,
        "sessions":sessions, "last": last})))
}
pub async fn sync(app: &App, keep: bool) -> Result<Response> {
    if app.preview { return Ok(error(403)); }
    if !configured() { return Ok(answer(409,json!({"error":"config"}))); }
    let Ok(_guard) = SYNC.try_lock() else {return Ok(answer(409,json!({"error":"busy"})))};
    let mut cmd=Command::new("node.exe");
    cmd.env_remove("QY_CENTER_TOKEN").env_remove("QY_CENTER_KEY");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.arg(app.root.join("web/m365-graph.mjs")).current_dir(&app.root)
        .kill_on_drop(true).stdin(Stdio::null()).stderr(Stdio::null());
    if keep {cmd.arg("--content");}
    let Ok(Ok(output))=timeout(Duration::from_secs(60),cmd.output()).await else {
        return Ok(answer(502,json!({"error":"worker"})));
    };
    let value: V=serde_json::from_slice(&output.stdout)?;
    if !output.status.success(){
        let code=match value["error"].as_str(){
            Some(k @ ("auth"|"config"|"http401"|"http403"|"http404"|"http429"|"limit"|"schema"|"paging"|"network"))=>k,
            _=>"worker"
        };
        return Ok(answer(502,json!({"error":code})));
    }
    let rows=value["rows"].as_array().ok_or_else(||anyhow::anyhow!("rows"))?;
    let core=app.core.clone();
    let rows=rows.to_vec();
    let mut result=tokio::task::spawn_blocking(move||{
        let mut core=core.lock().map_err(|_|anyhow::anyhow!("lock"))?;
        let super::Core{store, policy,..}=&mut *core;
        ingest(&mut store.conn,policy,&rows,keep)
    }).await??;
    result["skipped"]=json!(value["skipped"].as_u64().unwrap_or(0));
    Ok(answer(200,result))
}
fn ingest(db:&mut Connection, policy:&Policy, rows:&[V], keep:bool)->Result<V>{
    ensure!(rows.len()<=10000,"batch limit");
    let mut clean=rows.to_vec();
    if keep {super::pair::batch(&mut clean,policy);}
    let tx=db.transaction()?;
    let mut added=0;
    let mut updated=0;
    let mut hidden=0;
    for row in &clean{
        ensure!(row["source"]==SOURCE && matches!(row["role"].as_str(),Some("user"|"assistant"))
            && row["time"].is_i64() && row["turn"].as_str().is_some_and(|t|!t.is_empty()),"invalid record");
        let id=row["id"].as_str().ok_or_else(||anyhow::anyhow!("missing id"))?;
        let old:Option<String>=tx.query_row("SELECT payload FROM messages WHERE source=? AND id=?",
            [SOURCE,id],|r|r.get(0)).optional()?;
        let previous:V=old.as_deref().map(serde_json::from_str).transpose()?.unwrap_or(V::Null);
        let text=row["text"].as_str().filter(|_|keep);
        // A later full turn may require hiding an earlier, partially masked message.
        // Never restore previously hidden text on a narrower replay.
        let new_hidden=text.is_none()&&row["hits"].as_array().is_some_and(|a|!a.is_empty());
        let was_flagged=previous["hits"].as_array().is_some_and(|v|!v.is_empty());
        if old.is_some() && (!keep || (text.is_none()&&!new_hidden)
            || (was_flagged&&(!new_hidden||previous["text"].is_null()))){continue;}
        let hits=if keep{row["hits"].clone()}else{json!([])};
        if keep&&text.is_none()&&hits!=json!([]){hidden+=1;}
        let safe=json!({"source":SOURCE,"session":row["session"],"id":id,"time":row["time"],
            "turn":row["turn"],"role":row["role"],"hits":hits,"text":text});
        let n=store::save(&tx,"messages",&safe)?;
        if old.is_none(){added+=n}else{updated+=n}
    }
    tx.commit()?;
    Ok(json!({"added":added,"updated":updated,"hidden":hidden,"received":rows.len()}))
}
#[cfg(test)]
mod tests{
    use super::*;
    use crate::{dialogue,store::Store};
    #[test]
    fn later_full_turn_can_hide_partial_text_without_restoring_it()->Result<()>{
        let mut db=Store::demo()?;
        let policy=Policy::empty();
        let q=json!({"session":"s","source":SOURCE,"turn":"t","id":"q","time":1,"role":"user","text":"请联系张小明，核对合同"});
        let a=json!({"session":"s","source":SOURCE,"turn":"t","id":"a","time":2,"role":"assistant","text":"合计350万元"});
        ingest(&mut db.conn,&policy,std::slice::from_ref(&q),true)?;
        assert!(db.rows("messages")?[0]["text"].as_str().unwrap().contains("姓名已隐藏"));
        ingest(&mut db.conn,&policy,&[q.clone(),a],true)?;
        ingest(&mut db.conn,&policy,&[q],true)?;
        assert!(db.rows("messages")?.iter().all(|r|r["text"].is_null()));
        Ok(())
    }
    #[test]
    fn enterprise_replay_privacy_pairing_and_rollback()->Result<()>{
        let root=std::env::temp_dir().join(format!("qy-graph-test-{}",std::process::id()));
        let mut db=Store::open(&root,&root.join("test.sqlite3"))?;
        let policy=Policy::new(&root)?;
        let msg=|id:&str,turn:&str,ts:i64,role:&str,body:&str|json!({
            "session":"a","source":SOURCE,"id":id,"turn":turn,"role":role,"text":body,"time":ts});
        let items=vec![msg("1","r1",1,"user","first"),msg("2","r2",2,"user","second"),
            msg("4","r2",3,"assistant","password=example"),msg("3","r1",4,"assistant","response")];
        let mut personal=items[0].clone();
        personal["source"]=json!("microsoft-copilot-csv");
        store::save(&db.conn,"messages",&personal)?;
        assert_eq!(ingest(&mut db.conn,&policy,&items,false)?["added"],4);
        assert!(db.rows("messages")?.iter().filter(|x|x["source"]==SOURCE).all(|x|x["text"].is_null()));
        let upgraded=ingest(&mut db.conn,&policy,&items,true)?;
        assert_eq!(upgraded["updated"],4);
        assert_eq!(upgraded["hidden"],1);
        assert_eq!(ingest(&mut db.conn,&policy,&items,true)?["updated"],0);
        ingest(&mut db.conn,&policy,&items,false)?;
        let page=dialogue::search(&mut db,&policy,&json!({"key":format!("{SOURCE}/a")}))?;
        assert_eq!(page["groups"].as_array().unwrap().len(),2);
        let turns=&page["detail"]["turns"];
        assert_eq!(turns[0]["messages"][1]["text"],"response");
        assert_eq!(turns[1]["messages"][1]["text"],V::Null);
        assert!(!db.rows("messages")?.iter().any(|v|v.to_string().contains("password=")));
        assert!(ingest(&mut db.conn,&policy,&[msg("5","r3",5,"user","ok"),personal],true).is_err());
        assert_eq!(db.counts()?["messages"],5);
        drop(db);
        std::fs::remove_file(root.join("test.sqlite3"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }
}
