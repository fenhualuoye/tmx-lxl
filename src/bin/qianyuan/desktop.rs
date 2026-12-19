use super::{Core,store};
use tokio::{process::Command,sync::{mpsc,oneshot},io::{AsyncBufReadExt,AsyncWriteExt,BufReader}};
use serde_json::{Value as V,json};
use std::{process::Stdio,sync::{Arc,Mutex},path::Path};
use anyhow::{Result,Context,ensure};

#[derive(Clone)]
pub struct Desktop(mpsc::Sender<(V,oneshot::Sender<V>)>);
impl Desktop{
 pub async fn start(root:&Path,core:Arc<Mutex<Core>>,track:bool)->Result<Self>{
    let mut command=Command::new("node.exe");
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    for name in super::enterprise::ENV{command.env_remove(name);}
    for name in ["QY_CENTER_TOKEN","QY_CENTER_KEY","QY_CENTER_CERT","QY_ENGINE_PIPE"]{command.env_remove(name);}
    #[cfg(windows)]
    command.env("QY_ENGINE_PIPE",super::ipc::listen(core.clone())?);
    command.env("QY_CONTENT_WORKER",std::env::current_exe()?);
    let mut child=command.arg(root.join("web/desktop-bridge.mjs")).current_dir(root).kill_on_drop(true).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let mut input=child.stdin.take().context("stdin")?;
    let mut lines=BufReader::new(child.stdout.take().context("stdout")?).lines();
    let (tx,mut rx)=mpsc::channel::<(V,oneshot::Sender<V>)>(16);
    tokio::spawn(async move{
       let mut inflight:Option<oneshot::Sender<V>>=None;
       loop{
         tokio::select!{
           line=lines.next_line()=>{
             let Ok(Some(s))=line else{break};
             let Ok(v)=serde_json::from_str::<V>(&s)else{break};
             if let Some(kind)=v["record"].as_str(){
                if v["value"]["source"]!="github-copilot"||!store::TABLES.contains(&kind){continue}
                let Ok(lock)=core.lock()else{break};
                if store::save(&lock.store.conn,kind,&v["value"]).is_err(){eprintln!("desktop record rejected");}
             }else if let Some(sender)=inflight.take(){let _=sender.send(v);}
           }
           request=rx.recv(),if inflight.is_none()=>{
             let Some((value,channel))=request else{break};
             if input.write_all(format!("{value}\n").as_bytes()).await.is_err(){break}
             inflight=Some(channel);
           }
         }
       }
       drop(input);let _=child.kill().await;
    });
    let instance=Self(tx);
    let reply=instance.invoke(json!({"url":"/init","track":track})).await?;
    ensure!(reply["status"]==200,"desktop bridge init failed");
    Ok(instance)
 }
 pub async fn invoke(&self,msg:V)->Result<V>{
   let (tx,rx)=oneshot::channel();
   self.0.send((msg,tx)).await.map_err(|_|anyhow::anyhow!("bridge unavailable"))?;
   Ok(tokio::time::timeout(std::time::Duration::from_secs(30),rx).await??)
 }
}
