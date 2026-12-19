use super::{content, policy::Policy,store};
use anyhow::{ensure,Result};
use rusqlite::Connection;
use serde_json::{json,Value as V};
use std::{collections::HashMap,io::{self,Read},time::{Instant,Duration}};

#[derive(Default)]
pub struct Pending(HashMap<(String,String), (Instant,V,String)>);
impl Pending {
    pub fn clear(&mut self){self.0.clear();}
    pub fn expire(&mut self){self.0.retain(|_,(at,_,_)|at.elapsed()<Duration::from_secs(300));}
}
/// The first half has a durable metadata stub so that a restart never needs
/// to recover cleartext. Only that stub can be filled in by the matching pair.
pub fn receive(db:&Connection,p:&mut Policy,mut row:V)->Result<()>{
    let turn=row["turn"].as_str().unwrap_or_default().to_string();
    let key=(row["session"].as_str().unwrap().to_owned(),turn);
    if key.1.is_empty()||row["text"].as_str().is_some_and(|s|s.len()>262144){
        content::rules(std::slice::from_mut(&mut row),p);
        row["text"]=V::Null;
        store::save(db,"messages",&row)?;
        return Ok(())
    }
    p.pending.expire();
    if let Some((_,prev,_))=p.pending.0.get(&key){
        if prev["role"]==row["role"]{
            if prev["text"]!=row["text"]{p.pending.0.remove(&key);}
            return Ok(())
        }
    }
    if let Some((_,first,stub))=p.pending.0.remove(&key){
        let first_id=first["id"].clone();
        let mut rows=[first,row];
        if rows[0]["role"]=="assistant"{rows.swap(0,1);}
        content::sanitize(&mut rows,p);
        for safe in rows{
            if store::save(db,"messages",&safe)?==0&&safe["id"]==first_id{
                db.execute("UPDATE messages SET payload=?1 WHERE source='codex' AND id=?2 AND payload=?3",
                    rusqlite::params![safe.to_string(),safe["id"].as_str(),stub])?;
            }
        }
    }else{
        // A cancelled turn may never receive a reply. Record its risk immediately.
        let mut stub=row.clone();
        content::rules(std::slice::from_mut(&mut stub),p);
        stub["text"]=V::Null;
        let inserted=store::save(db,"messages",&stub)?;
        if inserted==1&&p.pending.0.len()<64{
            p.pending.0.insert(key,(Instant::now(),row,stub.to_string()));
        }
    }
    Ok(())
}

pub fn batch(items:&mut [V],p:&Policy){
    let mut groups=HashMap::<(String,String,String),Vec<usize>>::new();
    for (i,r) in items.iter().enumerate(){
        let turn=r["turn"].as_str().filter(|v|!v.is_empty()).or_else(||r["id"].as_str()).unwrap_or("");
        groups.entry((r["source"].as_str().unwrap_or("").into(),r["session"].as_str().unwrap_or("").into(),turn.into())).or_default().push(i);
    }
    for indexes in groups.into_values(){
        let mut rows:Vec<_>=indexes.iter().map(|&i|items[i].take()).collect();
        content::sanitize(&mut rows,p);
        for (i,row) in indexes.into_iter().zip(rows){items[i]=row;}
    }
}

// Desktop / CSV helpers share the service engine over a local pipe. History
// display, already filtered staging files and metadata-only jobs stay local.
pub async fn worker(local_only:bool)->Result<()>{
    let mut input=Vec::new();
    io::stdin().take(64*1024*1024+1).read_to_end(&mut input)?;
    ensure!(input.len()<=64*1024*1024,"batch too large");
    #[cfg(windows)]
    if !local_only&&std::env::var_os("QY_ENGINE_PIPE").is_some(){
        let response=super::ipc::request(&input).await?;
        io::Write::write_all(&mut io::stdout().lock(),&response)?;
        return Ok(())
    }
    let mut policy=Policy::new(&std::env::current_dir()?)?;
    if !local_only && std::env::current_dir()?.join("audit-mode.json").try_exists()?{
        policy.engine=Some(std::sync::Arc::new(super::engine::Engine::open(&std::env::current_dir()?)));
    }
    io::Write::write_all(&mut io::stdout().lock(),&sanitize_batch(&input,&policy)?)?;
    Ok(())
}

pub fn sanitize_batch(input:&[u8],policy:&Policy)->Result<Vec<u8>>{
    let mut rows:Vec<V>=serde_json::from_slice(input)?;
    ensure!(rows.len()<=50_000,"batch too long");
    batch(&mut rows,policy);
    let out:Vec<_>=rows.into_iter().map(|r|json!({"text":r["text"],"hits":r["hits"]})).collect();
    Ok(serde_json::to_vec(&out)?)
}
