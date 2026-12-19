//! Local Windows transport for the existing short-lived desktop CSV helpers.
// One pipe belongs to one service instance. No listener on a network interface.
use super::{pair,Core};
use anyhow::{ensure,Result};
use std::{env,hash::BuildHasher,collections::hash_map::RandomState,sync::{Arc,Mutex},time::Duration};
use tokio::{io::{AsyncReadExt,AsyncWriteExt},net::windows::named_pipe::{ClientOptions,ServerOptions,NamedPipeServer},time::timeout};

const MAX:usize=64*1024*1024;
const PREFIX:&str=r"\\.\pipe\qianyuan-audit-";

async fn serve(pipe:&mut NamedPipeServer,core:Arc<Mutex<Core>>)->Result<()>{
    let size=pipe.read_u32_le().await? as usize;
    ensure!(size>0 && size<=MAX,"batch size");
    let mut buf=vec![0;size];
    pipe.read_exact(&mut buf).await?;
    let clean=tokio::task::spawn_blocking(move||{
        let policy=core.lock().map_err(|_|anyhow::anyhow!("busy"))?.policy.snapshot();
        pair::sanitize_batch(&buf,&policy)
    }).await??;
    ensure!(clean.len()<=MAX,"result size");
    pipe.write_u32_le(clean.len() as u32).await?;
    pipe.write_all(&clean).await?;
    // Wait until the client has consumed the output before disconnecting.
    pipe.read_u8().await?;
    Ok(())
}

pub fn listen(core:Arc<Mutex<Core>>)->Result<String>{
    let name=format!("{PREFIX}{}-{:016x}",std::process::id(),RandomState::new().hash_one("desktop"));
    let mut pipe=ServerOptions::new().first_pipe_instance(true).max_instances(1)
        .reject_remote_clients(true).create(&name)?;
    tokio::spawn(async move{
        while pipe.connect().await.is_ok(){
            let _=timeout(Duration::from_secs(90),serve(&mut pipe,core.clone())).await;
            if pipe.disconnect().is_err(){break}
        }
    });
    Ok(name)
}

pub async fn request(input:&[u8])->Result<Vec<u8>>{
    let name=env::var("QY_ENGINE_PIPE")?;
    ensure!(name.starts_with(PREFIX)&&name[PREFIX.len()..].bytes().all(|b|b.is_ascii_hexdigit()||b==b'-'),"pipe");
    timeout(Duration::from_secs(92),async{
        let mut pipe=loop {
            match ClientOptions::new().open(&name){
                Ok(pipe)=>break pipe,
                Err(e) if e.raw_os_error()==Some(231)=>tokio::time::sleep(Duration::from_millis(25)).await,
                Err(e)=>return Err(e.into()),
            }
        };
        pipe.write_u32_le(input.len() as u32).await?;
        pipe.write_all(input).await?;
        let n=pipe.read_u32_le().await? as usize;
        ensure!(n>0&&n<=MAX,"response size");
        let mut data=vec![0;n];
        pipe.read_exact(&mut data).await?;
        pipe.write_u8(1).await?;
        Ok(data)
    }).await?
}
