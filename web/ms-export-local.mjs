import {collectPages,csvSnapshot} from './ms-archive-csv.mjs'
import {parse} from 'csv-parse/sync'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {classifyImportedText} from './privacy.mjs'
const root=path.dirname(fileURLToPath(import.meta.url))
const out=path.join(root,'..','microsoft-history','exports')
const request=async route=>{
 const r=await fetch('http://127.0.0.1:17866'+route,{headers:{Origin:'http://127.0.0.1:17862','X-Audit-Action':'local'},redirect:'error',signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw Error('无法读取本机归档 '+r.status)
 return r.json()
}
const messages=await collectPages(request)
if(!messages.length)throw Error('没有可导出的归档')
const classify=classifyImportedText()
for(const row of messages)if(row.text&&classify(row.text).length){row.text=null;row.hits=['hidden']}
const csv=csvSnapshot(messages)
const validate=bytes=>{
 const parsed=parse(bytes,{bom:true,from_line:2})
 const match=new Map(messages.map(m=>[m.id,m]))
 if(parsed.length!==messages.length||parsed.some(r=>r.length!==7||!match.has(r[6])||r[0]!==match.get(r[6]).session||r[3]&&match.get(r[6]).hits.length))throw Error('导出校验失败')
 return parsed.length
}
validate(csv)
fs.mkdirSync(out,{recursive:true})
const file=path.join(out,'Copilot-Qianyuan-'+new Date().toISOString().replace(/[-:.]/g,'')+'.csv')
fs.writeFileSync(file,csv,{flag:'wx',mode:0o600})
console.log(JSON.stringify({file,rows:validate(fs.readFileSync(file)),sessions:new Set(messages.map(m=>m.session)).size,questions:messages.filter(m=>m.role==='user').length,answers:messages.filter(m=>m.role==='assistant').length,masked:messages.filter(m=>m.hits.length).length}))
