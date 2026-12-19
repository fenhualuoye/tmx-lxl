import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {masked} from './content-archive.mjs'
import {parse} from 'csv-parse/sync'

// Only already classified, consent-filtered rows reach disk. The queue contains
// pending exports only. Replaying after an interrupted import is idempotent.
const hash=b=>createHash('sha256').update(b).digest('hex')
const columns=['会话编号','时间 UTC','角色','正文','规则命中','消息编号']
const quote=s=>'"'+s.replaceAll('"','""')+'"'
const dangerous=/^(?:['\t\r\n]|[\s\u200b\ufeff]*[=+@\-＝＋＠－])/u
function encode(rows){
 const withTurns=rows.some(r=>r.turn)
 const data=[withTurns?[...columns,'轮次编号']:columns]
 for(const r of rows){
   const s=r.text??''
   data.push([r.session,new Date(r.time).toISOString(),r.role,dangerous.test(s)?"'"+s:s,JSON.stringify(r.hits),r.id,...(withTurns?[r.turn||'']:[])])
 }
 return Buffer.from('\ufeff'+data.map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n')
}
function decode(bytes,keep,check){
 const [header,...records]=parse(bytes,{bom:true,max_record_size:1024*1024})
 if(![columns.join('|'),[...columns,'轮次编号'].join('|')].includes(header?.join('|'))||!records.length)throw Error('csv')
 return records.map(([session,utc,role,value,flags,id,turn])=>{
   if(turn&&!/^[a-f0-9]{64}$/.test(turn))throw Error('turn')
   const time=Date.parse(utc)
   if(!/^[a-f0-9]{64}$/.test(id)||!/^[-a-f0-9]{36}$/.test(session)||!Number.isSafeInteger(time)||
      !['user','assistant'].includes(role))throw Error('row')
   const hits=JSON.parse(flags)
   if(!Array.isArray(hits)||!hits.every(s=>typeof s==='string')||hits.length&&value&&!masked(hits,value))throw Error('flags')
   const text=value.startsWith("'")?value.slice(1):value
   if(text.length>200000)throw Error('size')
   const current=text?check(text):[]
   hits.push(...current)
   return {id,session,time,role,hits,...(turn?{turn}:{}),text:keep===true&&text&&!current.length&&(!hits.length||masked(hits,text))?text:null,
     source:'microsoft-copilot-uia',sourceHash:null,format:'UIA',importedAt:Date.now()}
 })
}
export function liveCsv(folder){
 const out=path.join(folder,'exports')
 const queue=path.join(out,'pending')
 const latest=path.join(out,'Copilot-Live.csv')
 function stage(rows){
   const data=encode(rows)
   const name=hash(data)+'.csv'
   fs.mkdirSync(queue,{recursive:true,mode:0o700})
   const tmp=path.join(queue,randomUUID()+'.part')
   try{
     fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true})
     fs.renameSync(tmp,path.join(queue,name))
   }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
   return Date.now()
 }
 function drain(keep,check,commit,protect){
   if(!fs.existsSync(queue))return null
   const files=fs.readdirSync(queue).filter(name=>/^[0-9a-f]{64}\.csv$/.test(name))
   if(!files.length)return null
   const result={count:0,flagged:0,batches:0,exportedAt:0}
   for(const name of files){
     const file=path.join(queue,name)
     const stat=fs.lstatSync(file)
     if(!stat.isFile()||stat.size>16*1024*1024)throw Error('queue')
     const data=fs.readFileSync(file)
     if(hash(data)+'.csv'!==name)throw Error('checksum')
     let rows=decode(data,keep,check)
     if(protect)rows=protect(rows)
     const info=commit(rows)
     // Refresh the published batch only after the ledger accepted it. Reapply
     // current consent and rules if they changed during recovery.
     const clean=encode(rows)
     if(!clean.equals(data))fs.writeFileSync(file+'.clean',clean,{mode:0o600,flush:true})
     try{
       if(clean.equals(data))fs.renameSync(file,latest)
       else{fs.renameSync(file+'.clean',latest);fs.unlinkSync(file)}
     }catch{
       // An open spreadsheet must never interrupt ingestion.
       result.snapshotLocked=true
       if(fs.existsSync(file+'.clean'))fs.unlinkSync(file+'.clean')
       fs.unlinkSync(file)
     }
     result.batches++
     result.exportedAt=Math.max(result.exportedAt,stat.mtimeMs)
     result.count+=info.count
     result.flagged+=info.flagged
   }
   return result
 }
 return {stage,drain}
}
