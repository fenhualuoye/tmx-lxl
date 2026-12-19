//! The controller owns at most one analysis process. No input goes in argv or logs.
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env, fs, io, net::Ipv4Addr, path::{Path,PathBuf}, process::Stdio,
    sync::{Arc, Mutex, RwLock, atomic::{AtomicU8,Ordering}, mpsc}, time::Duration,
};
use tokio::{io::{AsyncRead,AsyncReadExt,AsyncWrite,AsyncWriteExt},
    process::{Child,ChildStdin,ChildStdout,Command}, time::timeout};

const LIMIT: usize = 512*1024;
const IDLE: u8 = 0;
const LOADING: u8 = 1;
const READY: u8 = 2;
const FAILED: u8 = 3;
const IDLE_SECONDS: u64 = 300;
const PROBE: [&str;2] = ["请整理仅供内部使用的资料","已整理。"];

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(rename_all="lowercase")]
pub enum Mode { #[default] Light, Standard, Central }

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    mode: Mode,
    #[serde(default,skip_serializing_if="Option::is_none")]
    endpoint: Option<String>,
}

fn endpoint() -> Option<String> {
    let raw=env::var("QY_CENTER_URL").ok()?;
    let url=reqwest::Url::parse(&raw).ok()?;
    let ip=url.host_str()?.parse::<Ipv4Addr>().ok()?;
    let token=env::var("QY_CENTER_TOKEN").ok()?;
    (url.scheme()=="https" && (ip.is_private() || ip.is_loopback())
        && url.username().is_empty() && url.password().is_none()
        && url.query().is_none() && url.fragment().is_none()
        && url.path()=="/v1/sanitize" && (32..=256).contains(&token.len())
        && token.bytes().all(|b|b.is_ascii_graphic())).then(||url.to_string())
}

async fn read_frame(input:&mut (impl AsyncRead+Unpin))->Result<Vec<u8>> {
    let n=input.read_u32_le().await? as usize;
    ensure!(n>0 && n<=LIMIT,"invalid length");
    let mut buf=vec![0;n];
    input.read_exact(&mut buf).await?;
    Ok(buf)
}
async fn write_frame(out:&mut (impl AsyncWrite+Unpin),data:&[u8])->Result<()> {
    ensure!(!data.is_empty() && data.len()<=LIMIT,"invalid length");
    out.write_u32_le(data.len() as u32).await?;
    out.write_all(data).await?;
    out.flush().await?;
    Ok(())
}

struct Worker { child:Child, input:ChildStdin, output:ChildStdout }
impl Worker {
    async fn start(root:&Path,mode:Mode)->Result<Self>{
        let mut cmd=match mode {
            Mode::Standard=>{
                let mut c=Command::new(python(root));
                c.args(["-I","-B","-u","-X","utf8"]).arg(root.join("integration/tmx_worker.py"));
                c.env("OMP_NUM_THREADS","1").env("OPENBLAS_NUM_THREADS","1").env("MKL_NUM_THREADS","1");
                c.env_remove("QY_CENTER_TOKEN");
                c
            }
            Mode::Central=>{
                let mut c=Command::new("node");
                c.arg(root.join("integration/central_client.mjs"));
                c.env_remove("NODE_OPTIONS").env_remove("NODE_TLS_REJECT_UNAUTHORIZED");
                c
            }
            Mode::Light=>anyhow::bail!("local rules only"),
        };
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        for name in super::enterprise::ENV {cmd.env_remove(name);}
        cmd.env_remove("QY_CENTER_KEY").env_remove("QY_CENTER_CERT");
        let mut child=cmd.current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped())
            .stderr(Stdio::null()).kill_on_drop(true).spawn()?;
        let input=child.stdin.take().context("input")?;
        let mut output=child.stdout.take().context("output")?;
        let hello:Value=serde_json::from_slice(&read_frame(&mut output).await?)?;
        ensure!(hello==json!({"ready":true}),"startup failed");
        Ok(Self{child,input,output})
    }
    async fn exchange(&mut self,request:&[u8])->Result<[String;2]>{
        write_frame(&mut self.input,request).await?;
        let result=serde_json::from_slice(&read_frame(&mut self.output).await?)?;
        Ok(result)
    }
    async fn stop(mut self){
        drop(self.input);
        if timeout(Duration::from_secs(2),self.child.wait()).await.is_err(){
            let _=self.child.kill().await;
        }
    }
}
fn python(root:&Path)->PathBuf {
    root.join(if cfg!(windows){"tmx/.venv/Scripts/python.exe"}else{"tmx/.venv/bin/python"})
}

type Reply=mpsc::SyncSender<Option<[String;2]>>;
enum Task { Pair(Vec<u8>, Reply), Stop(mpsc::SyncSender<()>) }
struct Channel {
    tx: tokio::sync::mpsc::Sender<Task>,
    state: Arc<AtomicU8>,
}
impl Channel {
    fn new(root:PathBuf,mode:Mode,idle:Duration)->Result<Self>{
        let (tx,mut rx)=tokio::sync::mpsc::channel(8);
        let state=Arc::new(AtomicU8::new(IDLE));
        let status=state.clone();
        let rt=tokio::runtime::Builder::new_current_thread().enable_all().build()?;
        std::thread::Builder::new().name("qy-analysis".into()).spawn(move||rt.block_on(async move{
            let mut worker:Option<Worker>=None;
            let mut attempts_after=tokio::time::Instant::now();
            loop {
                let task=if worker.is_some(){
                    match timeout(idle,rx.recv()).await {
                        Ok(event)=>event,
                        Err(_)=>{
                            if let Some(w)=worker.take(){w.stop().await;}
                            status.store(IDLE,Ordering::Release);
                            continue
                        }
                    }
                }else{rx.recv().await};
                let (data,reply)=match task {
                    Some(Task::Pair(data,reply))=>(data,reply),
                    other=>{
                        if let Some(w)=worker.take(){w.stop().await;}
                        if let Some(Task::Stop(reply))=other {let _=reply.send(());}
                        return
                    }
                };
                if worker.is_none() && tokio::time::Instant::now()>=attempts_after{
                    status.store(LOADING,Ordering::Release);
                    worker=timeout(Duration::from_secs(60),Worker::start(&root,mode)).await.ok().and_then(Result::ok);
                }
                let result=if let Some(w)=worker.as_mut(){
                    timeout(Duration::from_secs(12),w.exchange(&data)).await.ok().and_then(Result::ok)
                }else{None};
                if result.is_none(){
                    if let Some(w)=worker.take(){w.stop().await;}
                    if status.swap(FAILED,Ordering::AcqRel)!=FAILED || tokio::time::Instant::now()>=attempts_after {
                        attempts_after=tokio::time::Instant::now()+Duration::from_secs(5);
                    }
                }else{status.store(READY,Ordering::Release);}
                let _=reply.send(result);
            }
        }))?;
        Ok(Self{tx,state})
    }
    fn send(&self,pair:[&str;2])->Option<[String;2]>{
        let (tx,rx)=mpsc::sync_channel(1);
        let data=serde_json::to_vec(&pair).ok()?;
        self.tx.try_send(Task::Pair(data,tx)).ok()?;
        rx.recv_timeout(Duration::from_secs(78)).ok().flatten()
    }
}
impl Drop for Channel {
    fn drop(&mut self){
        let (tx,rx)=mpsc::sync_channel(1);
        if self.tx.try_send(Task::Stop(tx)).is_ok(){let _=rx.recv_timeout(Duration::from_secs(3));}
    }
}

struct Active { config:Settings, channel:Option<Channel>, invalid:bool }
pub struct Engine {
    root:PathBuf,
    active: RwLock<Active>,
    changing: Mutex<()>,
}
impl Engine {
    fn build(root:&Path,config:Settings)->Active{
        let invalid=config.mode==Mode::Central && (config.endpoint.is_none() || config.endpoint!=endpoint());
        let channel=if config.mode==Mode::Light || invalid {None}
            else {Channel::new(root.to_owned(),config.mode,Duration::from_secs(IDLE_SECONDS)).ok()};
        Active{config,channel,invalid}
    }
    pub fn open(root:&Path)->Self {
        let path=root.join("audit-mode.json");
        let active=match fs::read(path){
            Err(e) if e.kind()==io::ErrorKind::NotFound=>Self::build(root,Settings::default()),
            data=>match data.ok().and_then(|d|serde_json::from_slice::<Settings>(&d).ok()){
                Some(config)=>Self::build(root,config),
                None=>Active{config:Settings::default(),channel:None,invalid:true},
            }
        };
        Self{root:root.to_owned(),active:RwLock::new(active),changing:Mutex::new(())}
    }
    pub fn status(&self)->Value {
        let a=self.active.read().unwrap();
        let state=if a.invalid {"failed"} else if let Some(ch)=&a.channel{
            match ch.state.load(Ordering::Acquire){IDLE=>"idle",LOADING=>"loading",READY=>"ready",_=>"failed"}
        }else if a.config.mode==Mode::Light{"rules"}else{"failed"};
        json!({"mode":a.config.mode,"state":state,"endpoint":endpoint(),
            "installed":python(&self.root).is_file() && self.root.join("integration/tmx_worker.py").is_file(),
            "idleSeconds":IDLE_SECONDS})
    }
    pub fn change(&self,request:&Value,core:&Mutex<super::Core>)->Result<()> {
        let _change=self.changing.try_lock().map_err(|_|anyhow::anyhow!("busy"))?;
        let mode:Mode=serde_json::from_value(request["mode"].clone())?;
        let mut config=Settings{mode,endpoint:None};
        if mode==Mode::Central{
            let url=endpoint().context("not configured")?;
            ensure!(request["confirmed"]==true && request["endpoint"]==url,"not approved");
            config.endpoint=Some(url);
        }
        if mode==Mode::Standard{ensure!(python(&self.root).is_file(),"python missing");}
        let next=Self::build(&self.root,config);
        if mode!=Mode::Light{
            let result=next.channel.as_ref().context("no worker")?.send(PROBE).context("self-test failed")?;
            ensure!(result.iter().all(|s|s=="[商业敏感内容已隐藏]"),"self-test failed");
        }
        let path=self.root.join("audit-mode.json");
        let tmp=path.with_extension(format!("{}.tmp",std::process::id()));
        // Match the lock order used by ingestion. Apply the mode and clear
        // pending question halves together, after the candidate has passed.
        let mut core=core.lock().map_err(|_|anyhow::anyhow!("storage unavailable"))?;
        let mut a=self.active.write().unwrap();
        fs::write(&tmp,serde_json::to_vec(&next.config)?)?;
        fs::rename(tmp,path)?;
        core.policy.pending.clear();
        let previous=std::mem::replace(&mut *a,next);
        drop(a);
        drop(core);
        drop(previous);
        Ok(())
    }
    pub fn process(&self,pair:[&str;2])->Result<Option<[String;2]>>{
        let a=self.active.read().unwrap();
        ensure!(!a.invalid,"invalid settings");
        if a.config.mode==Mode::Light {return Ok(None)}
        Ok(Some(a.channel.as_ref().context("unavailable")?.send(pair).context("analysis failed")?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{content,Policy};

    #[test]
    fn missing_or_invalid_settings_never_enable_remote_analysis() {
        let root=env::temp_dir().join(format!("qy-mode-{}-{}",std::process::id(),crate::otel::now()));
        fs::create_dir(&root).unwrap();
        let file=root.join("audit-mode.json");
        let e=Engine::open(&root);
        assert_eq!(e.status()["mode"],"light");
        assert!(e.process(["one","two"]).unwrap().is_none());
        for bad in ["invalid",r#"{"mode":"central"}"#,r#"{"mode":"central","endpoint":"https://invalid.example/v1/sanitize"}"#]{
            fs::write(&file,bad).unwrap();
            let mut policy=Policy::empty();
            policy.engine=Some(Arc::new(Engine::open(&root)));
            let mut pair=[json!({"text":"one","role":"user"}),json!({"text":"two","role":"assistant"})];
            content::sanitize(&mut pair,&policy);
            assert!(pair.iter().all(|r|r["text"].is_null()&&r["hits"]==json!(["内容检测未完成"])));
        }
        fs::remove_file(file).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    #[ignore="requires the tmx Python environment and model"]
    fn model_masks_both_sides_and_reloads_after_idle(){
        let root=PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let ch=Channel::new(root,Mode::Standard,Duration::from_millis(300)).unwrap();
        assert_eq!(ch.state.load(Ordering::Acquire),IDLE);
        let safe=ch.send(["中国科学院的李雷昨天参加了会议。","李雷已经到场。"]).unwrap();
        assert!(safe.iter().all(|v|v.contains("[姓名已隐藏]")&&!v.contains("李雷")));
        for _ in 0..70{
            if ch.state.load(Ordering::Acquire)==IDLE{break}
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(ch.state.load(Ordering::Acquire),IDLE);
        assert_eq!(ch.send(["分析2025年公开财报",""]).unwrap()[0],"分析2025年公开财报");
        assert_eq!(ch.send(PROBE).unwrap()[1],"[商业敏感内容已隐藏]");
    }
}
