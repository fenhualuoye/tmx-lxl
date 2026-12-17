// Import only completed, allow-listed metadata from one explicitly selected Codex rollout.
// No prompt text, tool arguments, output, task instructions or cumulative usage snapshots.
import {createHash} from 'node:crypto'
import {createReadStream, statSync} from 'node:fs'
import {createInterface} from 'node:readline'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const base='http://127.0.0.1:17862'
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const label=v=>typeof v==='string'&&/^[a-zA-Z0-9_.-]{1,96}$/.test(v)&&v!=='redacted'
const number=v=>Number.isSafeInteger(v)&&v>=0&&v<1e15
const fields=['input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens','total_tokens']
const isId=v=>typeof v==='string'&&v.length>0&&v.length<=256
export function extractRecord(row,session){
  const p=row?.payload
  if(!uuid.test(session)||p?.thread_id!==session)return
  const attrs={'conversation.id':session}
  if(isId(p.turn_id))attrs['turn.id']=p.turn_id
  let kind,id,time=Date.parse(row.timestamp)
  if(row.type==='token_usage_record'){
    if(!isId(p.response_id)||!p.usage)return
    Object.assign(attrs,{'event.name':'codex.sse_event','event.kind':'response.completed','response.id':p.response_id})
    for(const key of fields)if(number(p.usage[key]))attrs[key]=p.usage[key]
    if(!['input_tokens','output_tokens','total_tokens'].some(k=>k in attrs))return
    if(label(p.model))attrs.model=p.model
    kind='usage'
    id=digest([session,digest(p.response_id)])
  }else if(row.type==='event_msg'&&p.type==='item_completed'){
    const i=p.item
    if(!isId(i?.id)||!['completed','failed'].includes(i.status))return
    const tool=i.type==='CommandExecution'?'exec_command':i.type==='McpToolCall'&&label(i.tool)?i.tool:null
    if(!tool)return
    time=p.completed_at_ms??time
    Object.assign(attrs,{'event.name':'codex.tool_result',tool_name:tool,success:i.status==='completed'&&(!Number.isInteger(i.exit_code)||i.exit_code===0),call_id:i.id})
    if(number(p.started_at_ms)&&number(time-p.started_at_ms))attrs.duration_ms=time-p.started_at_ms
    kind='events'
    id=digest([session,i.id]).slice(0,24)
  }else return
  if(!number(time)||time<=0)return
  const attributes=Object.entries(attrs).map(([key,value])=>({key,value:{stringValue:String(value)}}))
  return {kind,id,time,record:{timeUnixNano:String(BigInt(time)*1000000n),attributes}}
}
async function local(route,doc){
  const r=await fetch(base+route,{redirect:'error',signal:AbortSignal.timeout(10000),
    ...(doc?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(doc)}:{})})
  if(!r.ok)throw Error('Local audit returned '+r.status)
  return r.json()
}
async function snapshot(session){
  const [events,usage,status]=await Promise.all([local('/events'),local('/usage'),local('/status')])
  if(status.state!=='已配置')throw Error('请先在乾元接入 Codex')
  return {events:events.filter(x=>x.session===session),usage:usage.filter(x=>x.session===session)}
}
export function plan(rows,known){
  const unique=new Map(rows.map(row=>[row.id,row]))
  const existing=[...known.events,...known.usage]
  const ids=new Set(existing.map(x=>x.id))
  // If native logs have resumed or overlap this session, leave that interval to OTLP.
  const firstLive=existing.reduce((min,x)=>!unique.has(x.id)?Math.min(min,x.time):min,Infinity)
  const missing=[...unique.values()].filter(x=>!ids.has(x.id)&&x.time<firstLive)
  return {missing,live:firstLive!==Infinity,already:[...unique.keys()].filter(id=>ids.has(id)).length}
}
async function collect(file,session){
  const rows=[]
  let invalid=0,header=false
  const stream=createInterface({input:createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity})
  for await(const line of stream){
    if(!line.trim())continue
    let row
    try{row=JSON.parse(line)}catch{invalid++;continue}
    if(row.type==='session_meta'){
      if((row.payload?.id??row.payload?.session_id)!==session)throw Error('会话编号不符')
      header=true
    }
    const event=extractRecord(row,session)
    if(event)rows.push(event)
  }
  if(!header||invalid>1)throw Error('无法核验会话文件')
  return rows
}
async function run(){
 const [file,...options]=process.argv.slice(2)
 const id=path.basename(file||'').match(/^rollout-.*-([a-f0-9-]{36})\.jsonl$/i)?.[1]
 if(!uuid.test(id)||options.some(x=>!['--apply','--follow'].includes(x)))throw Error('node codex-recover.mjs <指定会话文件> [--apply] [--follow]')
 const apply=options.includes('--apply'),follow=options.includes('--follow')
 if(follow&&!apply)throw Error('跟随单个会话需指定 --apply')
 let lastSize=-1,lastChange=Date.now()
 do{
   const size=statSync(file).size
   if(size!==lastSize){
     const rows=await collect(file,id)
     const known=await snapshot(id)
     const {missing,live,already}=plan(rows,known)
     const n=missing.filter(x=>x.kind==='events').length
     console.log(JSON.stringify({apply,already,tools:n,responses:missing.length-n,live}))
     if(apply&&missing.length){
       for(let i=0;i<missing.length;i+=100){
         const logRecords=missing.slice(i,i+100).map(x=>x.record)
         await local('/v1/logs',{resourceLogs:[{scopeLogs:[{logRecords}]}]})
       }
       const after=await snapshot(id)
       const ids=new Set([...after.events,...after.usage].map(x=>x.id))
       if(missing.some(x=>!ids.has(x.id)))throw Error('补录结果与预览不一致，已停止')
       console.log(JSON.stringify({verified:missing.length,tools:after.events.length,responses:after.usage.length}))
     }
     if(live)return
     lastSize=size
     lastChange=Date.now()
   }
   if(!follow||Date.now()-lastChange>30*60000)return
   await delay(5000)
 }while(true)
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 run().catch(e=>{console.error(e.message);process.exitCode=1})
}
