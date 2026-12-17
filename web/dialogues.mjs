import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {classifyImportedText,eventNanos} from './privacy.mjs'

const digest=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const valid=s=>typeof s==='string'&&/^[a-zA-Z0-9_.-]{1,96}$/.test(s)&&s!=='redacted'
const textOf=m=>{
 const parts=m.parts??m.content
 if(typeof parts==='string')return parts
 if(!Array.isArray(parts))return ''
 return parts.filter(p=>['text','input_text','output_text'].includes(p?.type))
   .map(p=>p.content??p.text).filter(t=>typeof t==='string').join('\n')
}
function lastMessage(value,role){
 if(typeof value!=='string'||value.length>4194304)return ''
 try{
   const parsed=JSON.parse(value)
   const messages=Array.isArray(parsed)?parsed:[parsed]
   const selected=messages.findLast(m=>m?.role===role)
   return selected?textOf(selected):''
 }catch{return ''}
}
export const turnHash=raw=>raw?digest('turn',raw):null
export function dialogueLog(directory, rules=classifyImportedText, sink=null){
 const file=path.join(directory,'conversation-audit.jsonl')
 const csv=path.join(directory,'microsoft-history','messages.json')
 const records=new Map()
 if(!sink&&fs.existsSync(file)){
   for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean)){
     const row=JSON.parse(line)
     records.set(row.id,row)
   }
 }
 function save(source,session,time,role,body,turn){
   if(!valid(session)||!Number.isSafeInteger(time)||time<=0||typeof body!=='string'||!body.trim()||/^(?:\[?redacted\]?|<redacted>|\[REDACTED\])$/i.test(body.trim()))return
   const id=digest(source,session,turn||time,role,turn?'':body)
   if(records.has(id))return
   const hits=body.length>200000?['消息过长']:rules()(body)
   const row={id,source,session,time,role,turn,text:hits.length?null:body,hits}
   if(sink){sink(row);return}
   fs.appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600})
   records.set(id,row)
 }
 function codex(doc){
   for(const g of doc.resourceLogs||[])for(const sc of g.scopeLogs||[])for(const record of sc.logRecords||[]){
     const attrs=[...(g.resource?.attributes||[]),...(record.attributes||[])]
     const a=Object.fromEntries(attrs.map(x=>[x.key,x.value?.stringValue]))
     const event=a['event.name']||record.eventName||record.body?.stringValue
     if(!['codex.user_prompt','codex.agent_response'].includes(event))continue
     const session=a['conversation.id']||a.conversation_id||a['thread.id']
     const role=event==='codex.user_prompt'?'user':'assistant'
     const message=role==='user'?a.prompt??a.user_prompt??a['user.prompt']:a.response??a.agent_response??a['agent.response']??a.message??a.response_text
     if(!valid(session)||rules()(session).length)continue
     save('codex',session,Number(BigInt(eventNanos(record,attrs))/1000000n),role,message,turnHash(a['turn.id']||a.turn_id))
   }
 }
 function github({session,turn,start,end,attrs}){
   if(!turn)return
   const input=lastMessage(attrs['gen_ai.input.messages'],'user')
   const output=lastMessage(attrs['gen_ai.output.messages'],'assistant')
   save('github-copilot',session,start,'user',input,turn)
   save('github-copilot',session,end,'assistant',output,turn)
 }
 function list(query,events,usage){
   const match=rules()
   const groups=new Map()
   const sourceOf=v=>v.source??'codex'
   function group(row){
     const key=sourceOf(row)+'/'+row.session
     if(!groups.has(key))groups.set(key,{key,source:sourceOf(row),session:row.session,time:0,items:[],ops:[],uses:[]})
     const entry=groups.get(key)
     entry.time=Math.max(entry.time,row.time||0)
     return entry
   }
   for(const row of events)group(row).ops.push(row)
   for(const row of usage)group(row).uses.push(row)
   const imported=fs.existsSync(csv)?JSON.parse(fs.readFileSync(csv,'utf8')):[]
   for(const row of [...records.values(),...imported]){
     const hits=row.hits?.length?row.hits:row.text?match(row.text):[]
     group(row).items.push({id:row.id,role:row.role,time:row.time,turn:row.turn,hits,text:hits.length?null:row.text})
   }
   const needle=String(query.q||'').slice(0,256).trim().toLowerCase()
   const found=[]
   for(const item of groups.values()){
     if(query.source&&item.source!==query.source)continue
     item.items.sort((a,b)=>(a.time??Infinity)-(b.time??Infinity)||(a.role===b.role?0:a.role==='user'?-1:1))
     const matches=item.items.filter(m=>(!query.flagged||m.hits.length)&&(!needle||m.text?.toLowerCase().includes(needle)||m.hits.some(h=>h.toLowerCase().includes(needle))))
     if(!matches.length&&(query.flagged||needle&&!item.session.toLowerCase().includes(needle)))continue
     const {key,source,session}=item
     // The overview lists calls separately. Later usage and tool events must not redate a chat.
     const time=query.activity===true?item.items.reduce((t,m)=>Math.max(t,m.time||0),0):item.time
     found.push({key,source,session,time,messages:item.items.length,marked:item.items.filter(m=>m.hits.length).length,tools:item.ops.length,first:matches[0]?.id})
   }
   found.sort((a,b)=>b.time-a.time)
   const result={groups:found,detail:null}
   if(!query.key||!found.some(v=>v.key===query.key))return result
   const item=groups.get(query.key)
   const turns=[],byId=new Map()
   for(const m of item.items){
     let current=m.turn?byId.get(m.turn):null
     if(!current&&m.role==='assistant'&&!m.turn&&turns.at(-1)?.messages.at(-1)?.role==='user')current=turns.at(-1)
     if(!current){
       current={id:m.turn||m.id,matched:m.turn?'id':null,messages:[],tools:[],tokens:null,responses:0}
       turns.push(current)
     }
     if(m.turn)byId.set(m.turn,current)
     current.messages.push(m)
   }
   const unlinked={tools:0,responses:0}
   const windows=turns.filter(t=>t.messages.some(m=>m.role==='user'&&m.time)).map(t=>{
     const start=t.messages.find(m=>m.role==='user').time
     const end=t.messages.findLast(m=>m.role==='assistant')?.time
     return {t,start,end}
   }).filter(w=>w.end!=null&&w.end>=w.start)
   function attach(row,tool){
     let t=row.turn&&byId.get(row.turn)
     if(!t&&item.source==='codex'){
       const candidates=windows.filter(w=>row.time>=w.start&&row.time<=w.end&&(!row.turn||!w.t.matched))
       if(candidates.length===1){t=candidates[0].t;t.matched='time'}
     }
     if(!t){unlinked[tool?'tools':'responses']++;return}
     if(tool)t.tools.push({tool:row.tool,ok:row.ok,ms:row.ms,time:row.time})
     else{
       t.responses++
       if(row.total!=null)t.tokens=(t.tokens??0)+row.total
     }
   }
   for(const op of item.ops)attach(op,true)
   for(const u of item.uses)attach(u,false)
   result.detail={key:item.key,turns,unlinked}
   return result
 }
 return {codex,github,list}
}
