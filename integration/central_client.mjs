// Only the Rust service supplies this preconfigured endpoint. No proxies or redirects.
import https from 'node:https'
import fs from 'node:fs'
import {isIPv4} from 'node:net'

const limit=512*1024
const url=new URL(process.env.QY_CENTER_URL)
const token=process.env.QY_CENTER_TOKEN
const host=url.hostname
if(url.protocol!=='https:' || url.pathname!=='/v1/sanitize' || url.search || url.hash ||
   url.username || url.password || !isIPv4(host) ||
   !/^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) ||
   !/^[!-~]{32,256}$/.test(token||'')) process.exit(1)
const ca=process.env.QY_CENTER_CA?fs.readFileSync(process.env.QY_CENTER_CA):undefined

function inspect(data){
  return new Promise((resolve,reject)=>{
    const req=https.request(url,{method:'POST',ca,rejectUnauthorized:true,minVersion:'TLSv1.2',
      headers:{'Content-Type':'application/json','Content-Length':data.length,Authorization:'Bearer '+token},
      signal:AbortSignal.timeout(9000)},res=>{
      if(res.statusCode!==200){res.destroy();return reject(Error())}
      let n=0
      const chunks=[]
      res.on('error',reject)
      res.on('data',chunk=>{
        n+=chunk.length
        if(n>limit){res.destroy();reject(Error())}
        else chunks.push(chunk)
      })
      res.on('end',()=>resolve(Buffer.concat(chunks)))
    })
    req.on('error',reject)
    req.end(data)
  })
}
function write(data){
  const header=Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  process.stdout.write(Buffer.concat([header,data]))
}
write(Buffer.from('{"ready":true}'))
let buffer=Buffer.alloc(0)
for await(const chunk of process.stdin){
  buffer=Buffer.concat([buffer,chunk])
  while(buffer.length>=4){
    const len=buffer.readUInt32LE()
    if(len<1||len>limit)process.exit(1)
    if(buffer.length<4+len)break
    const input=buffer.subarray(4,4+len)
    buffer=buffer.subarray(4+len)
    try{write(await inspect(input))}catch{write(Buffer.from('null'))}
  }
}
