use std::{env,process::{Command,exit},path::PathBuf};
fn main(){
 let args:Vec<_>=env::args().collect();
 let arg=|s:&str|args[args.iter().position(|a|a==s).expect("missing argument")+1].as_str();
 let output=arg("-l");
 let dll=arg("-D");
 let input=arg("-d");
 let path=PathBuf::from(input).with_extension("qy.def");
 let original=std::fs::read_to_string(input).unwrap();
 let data=if original.trim_start().starts_with("LIBRARY"){original}else{format!("LIBRARY {dll}\n{original}")};
 std::fs::write(&path,data).unwrap();
 let lld=env::var_os("QY_LLD").unwrap();
 let mut cmd=Command::new(lld);
 cmd.args(["-flavor","link","/lib","/machine:x64"]).arg(format!("/def:{}",path.display())).arg(format!("/out:{output}"));
 exit(cmd.status().unwrap().code().unwrap_or(1))
}
