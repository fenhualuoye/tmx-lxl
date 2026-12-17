use std::{io::{self,Write,BufRead,BufReader},net::TcpStream};
fn main()->Result<(),Box<dyn std::error::Error>>{
for line in io::stdin().lock().lines(){
let line=line?;
if line.trim().is_empty(){continue}
let e=ai_audit::parse(&line)?;
let body=serde_json::to_string(&e)?;
let mut s=TcpStream::connect("127.0.0.1:17861")?;
s.set_read_timeout(Some(std::time::Duration::from_secs(5)))?;
write!(s,"POST /events HTTP/1.1\r\nHost: 127.0.0.1:17861\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",body.len(),body)?;
let mut status=String::new();
BufReader::new(s).read_line(&mut status)?;
if !status.starts_with("HTTP/1.1 2"){return Err("upload failed, check ID and replay input".into())}
println!("OK {}",e.id);
}Ok(())}

