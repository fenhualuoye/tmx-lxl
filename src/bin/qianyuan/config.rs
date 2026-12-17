use anyhow::{Result,ensure,Context};
use std::{fs,path::PathBuf,env};
use serde_json::{json,Value as V};

const BLOCK:&str="\n# AI Audit local\n[otel]\nlog_user_prompt = false\nlog_agent_responses = false\n[otel.tool_result]\nmax_bytes = 0\n[otel.exporter.otlp-http]\nendpoint = \"http://127.0.0.1:17862/v1/logs\"\nprotocol = \"json\"\n";
fn block(on:bool)->String{if on{BLOCK.replace(" = false"," = true")}else{BLOCK.into()}}
pub struct Config {file:PathBuf,bak:PathBuf}
impl Config{
 pub fn home(&self)->&std::path::Path{self.file.parent().expect("config path")}
 pub fn new()->Result<Self>{
  let home=env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(||PathBuf::from(env::var_os("USERPROFILE").unwrap_or_default()).join(".codex"));
  Ok(Self{file:home.join("config.toml"),bak:home.join("config.toml.ai-audit.bak")})
 }
 pub fn consent(&self)->bool{
  self.bak.is_file()&&fs::read_to_string(&self.file).is_ok_and(|s|s.ends_with(&block(true)))
 }
 fn state(&self)->&'static str{
  if !self.file.is_file(){return "未找到配置"}
  let Ok(s)=fs::read_to_string(&self.file)else{return "配置不可读或格式不兼容"};
  let Ok(cfg)=s.parse::<toml::Table>()else{return "配置不可读或格式不兼容"};
  if self.bak.is_file()&&(s.ends_with(BLOCK)||s.ends_with(&block(true))){return "已配置"}
  if cfg.contains_key("otel"){return "已有遥测配置，保留原设置"}
  if self.bak.exists()&&fs::read_to_string(&self.bak).ok().as_ref()!=Some(&s){return "已有不同备份，请核对"}
  "可接入"
 }
 pub fn status(&self,last:u64)->V{
  let home=PathBuf::from(env::var_os("USERPROFILE").unwrap_or_default());
  let local=PathBuf::from(env::var_os("LOCALAPPDATA").unwrap_or_default());
  let paths=env::var_os("PATH").unwrap_or_default();
  let tools:Vec<_>=["Codex","Claude","Cursor","Qoder","OpenCode"].iter().map(|name|{
    let n=name.to_lowercase();
    let exists=env::split_paths(&paths).any(|dir|["exe","cmd","bat"].iter().any(|x|dir.join(format!("{n}.{x}")).is_file()))||local.join("Programs").join(name).join(format!("{name}.exe")).is_file();
    json!([name,if exists{"发现程序"}else if home.join(format!(".{n}")).is_dir(){"发现目录"}else{"未发现"}])
  }).collect();
  let content=self.consent();
  json!({"state":self.state(),"content":content,"block":block(content),"file":self.file,"tools":tools,"last":last,"backend":"rust","storage":"sqlite"})
 }
 pub fn update(&self,action:&str)->Result<V>{
  let old=fs::read_to_string(&self.file)?;
  let connected=action!="/connect";
  ensure!(self.state()==if connected{"已配置"}else{"可接入"},"unexpected state");
  let mut next=if connected{old.strip_suffix(&block(true)).or_else(||old.strip_suffix(BLOCK)).context("changed config")?.to_owned()}else{old.clone()};
  if action!="/disconnect"{next+=&block(action.ends_with("/on"))}
  next.parse::<toml::Table>()?;
  if !connected{
    if !self.bak.exists(){use std::io::Write;let mut out=fs::File::create_new(&self.bak)?;out.write_all(old.as_bytes())?;out.sync_all()?;}
    ensure!(fs::read_to_string(&self.bak)?==old,"different backup");
  }
  let tmp=self.file.with_extension(format!("tmp-{}",std::process::id()));
  fs::write(&tmp,next)?;
  ensure!(fs::read_to_string(&self.file)?==old,"concurrent change");
  fs::rename(tmp,&self.file)?;
  Ok(json!({"content":self.consent()}))
 }
}
