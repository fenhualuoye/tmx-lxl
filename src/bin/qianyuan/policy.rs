use anyhow::{Result,ensure};
use serde_json::{Value as V,json};
use std::{fs,path::{Path,PathBuf},sync::LazyLock};
use regex::Regex;
static RULES:LazyLock<Vec<(&'static str,Regex)>>=LazyLock::new(||[
    ("身份证号",r"[1-9][0-9]{5}(19|20)[0-9]{9}[0-9Xx]"),
    ("手机号",r"1[3-9][0-9](?:[ -]?[0-9]){8}"),
    ("数据库密码",r#"(?i)(password|pwd|passwd|db_pass)["' ]*[:=]|(mysql|postgres(ql)?|redis)://[^/]+@"#),
    ("API 密钥",r#"(?i)sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|AKIA[A-Z0-9]{16}|(api[_-]?key|access_token|bearer)["'\s:=]+."#),
].into_iter().map(|(k,v)|(k,Regex::new(v).unwrap())).collect());
pub struct Policy{pub pending:super::pair::Pending,file:PathBuf,pub words:Vec<String>,lower:Vec<String>,pub hits:V,
 pub engine:Option<std::sync::Arc<super::engine::Engine>>}
impl Policy{
 pub fn empty()->Self{Self{file:PathBuf::new(),words:vec![],lower:vec![],hits:json!({}),pending:Default::default(),engine:None}}
 pub fn new(root:&Path)->Result<Self>{
  let file=root.join("audit-words.json");
  let words:Vec<String>=if file.try_exists()?{serde_json::from_slice(&fs::read(&file)?)?}else{vec![]};
  let mut hits=json!({"内部敏感词":0});
  for (key,_) in RULES.iter(){hits[*key]=json!(0)}
  let lower=words.iter().map(|s|s.to_lowercase()).collect();
  Ok(Self{pending:Default::default(),file,words,lower,hits,engine:None})
 }
 pub fn snapshot(&self)->Self{
  Self{pending:Default::default(),file:self.file.clone(),words:self.words.clone(),lower:self.lower.clone(),hits:json!({}),engine:self.engine.clone()}
 }
 pub fn check(&self,s:&str)->Vec<&'static str>{
  let mut found:Vec<_>=RULES.iter().filter(|(_,r)|r.is_match(s)).map(|(k,_)|*k).collect();
  let low=s.to_lowercase();
  if self.lower.iter().any(|w|low.contains(w)){found.push("内部敏感词")}
  found
 }
 pub fn label(&mut self,s:&str,count:bool)->String{
  let found=self.check(s);
  if found.is_empty(){return s.into()}
  if count{for k in found{self.hits[k]=json!(self.hits[k].as_u64().unwrap_or(0)+1)}}
  "redacted".into()
 }
 pub fn change(&mut self,value:V)->Result<()>{
  let input:Vec<String>=serde_json::from_value(value)?;
  ensure!(input.len()<=100,"too many words");
  let mut next=Vec::new();
  for w in input{let s=w.trim().to_owned();ensure!(!s.is_empty()&&w.encode_utf16().count()<=80,"invalid length");if !next.contains(&s){next.push(s)}}
  let tmp=self.file.with_extension(format!("{}.tmp",std::process::id()));
  fs::write(&tmp,serde_json::to_vec(&next)?)?;
  fs::rename(tmp,&self.file)?;
  self.lower=next.iter().map(|w|w.to_lowercase()).collect();
  self.pending.clear();
  self.words=next;
  Ok(())
 }
}
