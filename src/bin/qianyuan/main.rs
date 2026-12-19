mod demo;
mod engine;
#[cfg(windows)]
mod ipc;
mod content;
mod pair;
mod risks;
mod store;
mod config;
mod desktop;
mod enterprise;
mod dialogue;
mod otel;
mod policy;
mod titles;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod risk_tests;
use anyhow::{Result,Context,ensure};
use axum::{Router,body::Bytes,extract::{State,DefaultBodyLimit},http::{HeaderMap,Method,Uri,StatusCode,header},response::{IntoResponse,Response},Json};
use serde_json::{json,Value as V};
use std::{sync::{Arc,Mutex},path::PathBuf,time::Duration};
use store::Store;
use config::Config;
use policy::Policy;

struct Core{store:Store,policy:Policy,config:Config,last:u64}
#[derive(Clone)]
struct App{
 engine:Arc<engine::Engine>,
 core:Arc<Mutex<Core>>,desktop:Option<desktop::Desktop>,host:String,root:PathBuf,http:reqwest::Client,preview:bool,demo:bool,
}
fn answer(code:u16,v:V)->Response{(StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),Json(v)).into_response()}
fn error(code:u16)->Response{answer(code,json!({}))}
async fn send(client:&reqwest::Client,logs:V)->bool{
 client.post("http://127.0.0.1:17863/v1/logs").json(&logs).send().await.is_ok_and(|v|v.status().is_success())
}
async fn route(State(app):State<App>,method:Method,uri:Uri,h:HeaderMap,body:Bytes)->Response{
 let mut resp=match handle(&app,&method,&uri,&h,&body).await{
  Ok(r)=>r,Err(_)=>{eprintln!("audit request failed");error(409)}
 };
 let headers=resp.headers_mut();
 headers.insert(header::CACHE_CONTROL,"no-store".parse().unwrap());
 headers.insert(header::X_FRAME_OPTIONS,"DENY".parse().unwrap());
 headers.insert(header::X_CONTENT_TYPE_OPTIONS,"nosniff".parse().unwrap());
 resp
}
async fn handle(app:&App,method:&Method,uri:&Uri,h:&HeaderMap,body:&Bytes)->Result<Response>{
 let path=uri.path();
 let local=format!("http://{}",app.host);
 let val=|key:&str|h.get(key).and_then(|v|v.to_str().ok()).unwrap_or("");
 let origin=val("origin");
 let get=method==Method::GET;
 let post=method==Method::POST;
 let local_action=post&&origin==local&&val("x-audit-action")=="local";
 if val("host")!=app.host||(h.contains_key("origin")&&origin!=local){return Ok(error(403))}
 let lock=||app.core.lock().map_err(|_|anyhow::anyhow!("storage locked"));
 if get&&path=="/"{
    let bundled=std::env::current_exe()?.with_file_name("audit-ui.html");
    let html=std::fs::read(if bundled.is_file(){bundled}else{app.root.join("web/dist/index.html")})?;
    return Ok(([(header::CONTENT_TYPE,"text/html;charset=utf-8")],html).into_response())
 }
 if app.demo{
    match path{
        "/events" if get=>return Ok(answer(200,V::Array(lock()?.store.rows("events")?))),
        "/status" if get=>return Ok(answer(200,json!({"state":"隔离演示","tools":[]}))),
        "/rules/status" if get=>return Ok(answer(200,json!({"words":[],"hits":{},"online":false}))),
        "/usage" if get=>return Ok(answer(200,json!([]))),
        "/risks/list"|"/risks/review"|"/dialogues/search"|"/rules/test" if local_action=>{},
        _=>return Ok(error(403))
    }
 }
 if app.preview&&!get&&path!="/dialogues/search"&&path!="/rules/test"{return Ok(error(403))}
 if get{
  match path{
    "/enterprise/status"=>return enterprise::status(app),
    "/status"=>{let c=lock()?;return Ok(answer(200,c.config.status(c.last)))}
    "/health"=>{let mut c=lock()?;c.store.sync_ms()?;return Ok(answer(200,json!({"backend":"rust","storage":"sqlite","preview":app.preview,"counts":c.store.counts()?,"last":c.last,"analysis":app.engine.status()})))}
    "/analysis/status" if !app.preview=>return Ok(answer(200,app.engine.status())),
    "/events"=>{
       let c=lock()?;
       let mut rows=c.store.rows("events")?;
       titles::enrich(&mut rows,&c.store.conn,&c.policy,c.config.home(),c.config.consent());
       return Ok(answer(200,V::Array(rows)))
    }
    "/usage"=>return Ok(answer(200,V::Array(lock()?.store.rows("usage")?))),
    _=>{}
  }
 }
 if path=="/v1/logs"||path=="/filtered/v1/logs"{
    if !post||h.contains_key("origin")||!val("content-type").starts_with("application/json"){return Ok(error(403))}
    let filtered=path.starts_with("/filtered/");
    let doc:V=serde_json::from_slice(body)?;
    if !doc["resourceLogs"].is_array(){return Ok(error(400))}
    let core=app.core.clone();
    let (out,observed)=tokio::task::spawn_blocking(move||->Result<_>{
       let mut c=core.lock().map_err(|_|anyhow::anyhow!("storage locked"))?;
       let Core{store,policy,config,last}=&mut *c;
       let result=otel::ingest(&mut store.conn,policy,&doc,!filtered&&config.consent(),filtered)?;
       if result.1{*last=otel::now()}
       Ok(result)
    }).await??;
    if !filtered&&observed&&!send(&app.http,out.clone()).await{
       let mut c=lock()?;
       let Core{store,policy,..}=&mut *c;
       otel::ingest(&mut store.conn,policy,&out,false,true)?;
    }
    return Ok(answer(200,json!({})))
 }
 if path.starts_with("/desktop/"){
    if !(get&&path=="/desktop/status"||local_action){return Ok(error(403))}
    let Some(bridge)=&app.desktop else{return Ok(error(503))};
    let reply=bridge.invoke(json!({"url":path,"method":method.as_str(),"content":val("x-audit-content")=="yes"})).await?;
    return Ok(answer(reply["status"].as_u64().unwrap_or(500) as u16,reply["data"].clone()))
 }
 if get&&path=="/rules/status"||local_action&&path=="/rules/save"{
    if body.len()>16384{return Ok(error(413))}
    if post{
     let x=serde_json::from_slice(body)?;
     if lock()?.policy.change(x).is_err(){return Ok(error(400))}
    }
    let online=send(&app.http,json!({"resourceLogs":[]})).await;
    let c=lock()?;
    return Ok(answer(200,json!({"words":c.policy.words,"hits":c.policy.hits,"online":online})))
 }
 if !local_action{return Ok(error(403))}
 match path{
   "/analysis/mode"=>{
      if body.len()>1024{return Ok(error(413))}
      let Ok(req)=serde_json::from_slice::<V>(body) else{return Ok(error(400))};
      let engine=app.engine.clone();
      let core=app.core.clone();
      if tokio::task::spawn_blocking(move||engine.change(&req,&core)).await?.is_err(){
         return Ok(error(422))
      }
      Ok(answer(200,app.engine.status()))
   }
   "/risks/list"=>{
      let mut c=lock()?;
      c.store.sync_ms()?;
      Ok(answer(200,json!({"items":risks::list(&c.store)?})))
   }
   "/risks/review"=>{
      if body.len()>1024{return Ok(error(413))}
      risks::review(&mut lock()?.store,&serde_json::from_slice(body)?)
   }
   "/enterprise/sync"=>{
      if !body.is_empty(){return Ok(error(400))}
      return enterprise::sync(app,val("x-audit-content")=="yes").await
   }
   "/rules/test"=>{
      if body.len()>16384{return Ok(error(413))}
      let value:String=serde_json::from_slice(body)?;
      let policy=lock()?.policy.snapshot();
      let rows=tokio::task::spawn_blocking(move||{
          let mut rows=[json!({"role":"user","text":value})];
          content::sanitize(&mut rows,&policy);
          rows
      }).await?;
      Ok(answer(200,json!({"matched":rows[0]["hits"]})))
   }
   "/dialogues/search"=>{
      if body.len()>4096{return Ok(error(413))}
      let q=serde_json::from_slice(body)?;
      let mut c=lock()?;
      let Core{store,policy,..}=&mut *c;
      Ok(answer(200,dialogue::search(store,policy,&q)?))
   }
   "/connect"|"/disconnect"|"/dialogues/codex/on"|"/dialogues/codex/off"=>{
     if path.ends_with("/on")&&val("x-audit-content")!="yes"{return Ok(error(403))}
     let mut c=lock()?;
     let result=c.config.update(path)?;
     c.policy.pending.clear();
     if matches!(path,"/connect"|"/disconnect"){c.last=0}
     Ok(answer(200,result))
   }
   _=>Ok(error(404))
 }
}
#[tokio::main]
async fn main()->Result<()>{
 let args:Vec<String>=std::env::args().skip(1).collect();
 if args==["--sanitize-batch"]||args==["--sanitize-local"]{return pair::worker(args[0]=="--sanitize-local").await;}
 ensure!(args.iter().all(|a|matches!(a.as_str(),"--preview"|"--track-ms"|"--check"|"--risk-demo")),"invalid arguments");
 let has=|s:&str|args.iter().any(|v|v==s);
 let preview=has("--preview");
 let demo=has("--risk-demo");
 ensure!(!demo||args.len()==1,"demo is isolated");
 let root=std::env::current_exe()?.ancestors().nth(3)
    .filter(|p|p.join("web/desktop-bridge.mjs").is_file())
    .map(|p|p.to_path_buf()).unwrap_or_else(||PathBuf::from(env!("CARGO_MANIFEST_DIR")));
 let host=format!("127.0.0.1:{}",if demo{17870}else if preview{17864}else{17862});
 let db=if preview||has("--check"){root.join("target/preview-audit.sqlite3")}else{root.join("data/audit.sqlite3")};
 if has("--check"){
    let check=Store::open(&root,&db)?;
    println!("Import check {}",check.counts()?);
    return Ok(());
 }
 let listener=tokio::net::TcpListener::bind(&host).await.context("address in use")?;
 let store=if demo{Store::demo()?}else{Store::open(&root,&db)?};
 let mut policy=if demo{Policy::empty()}else{Policy::new(&root)?};
 let engine=Arc::new(engine::Engine::open(&root));
 if !demo&&!preview{policy.engine=Some(engine.clone());}
 if demo{demo::seed(&store,&policy)?;}
 println!("SQLite {}",store.counts()?);
 let config=Config::new()?;
 let last=store.conn.query_row("SELECT coalesce(max(time),0) FROM (SELECT time FROM events WHERE source='codex' UNION ALL SELECT time FROM usage WHERE source='codex')",[],|r|r.get(0))?;
 let core=Arc::new(Mutex::new(Core{store,policy,config,last}));
 let desktop=if preview||demo{None}else{Some(desktop::Desktop::start(&root,core.clone(),has("--track-ms")).await?)};
 let http=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(5)).build()?;
 if !preview&&!demo{
    let data=core.clone();
    tokio::spawn(async move{
      let mut timer=tokio::time::interval(Duration::from_secs(3));
      loop{timer.tick().await;if let Ok(mut c)=data.lock(){c.policy.pending.expire();if !c.config.consent(){c.policy.pending.clear();}if c.store.sync_ms().is_err(){eprintln!("Microsoft archive sync pending")}}}
    });
 }
 let app=App{core,desktop,host,root,http,preview,demo,engine};
 let router=Router::new().fallback(route).layer(DefaultBodyLimit::max(4*1024*1024)).with_state(app);
 axum::serve(listener,router).with_graceful_shutdown(async{let _=tokio::signal::ctrl_c().await;}).await?;
 Ok(())
}
