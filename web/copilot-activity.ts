import {shallowRef,ref} from 'vue/dist/vue.esm-bundler.js'
import {estimateCopilot} from './copilot-estimate'
import {copilotTurns} from './copilot-turns.mjs'

import {isMicrosoft as microsoft} from './m365-interactions.mjs'
async function query(params:object){
 const r=await fetch('/dialogues/search',{method:'POST',headers:{'X-Audit-Action':'local','Content-Type':'application/json'},
   body:JSON.stringify(params),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)})
 if(!r.ok)throw Error()
 return r.json()
}
export function copilotActivity(){
 const items=shallowRef<{events:any[],usage:any[]}>({events:[],usage:[]})
 const failure=ref(false),loading=ref(true)
 let cache=new Map<string,any>(),busy=false,lastFull=0
 async function refresh(force=false){
  if(busy)return
  busy=true
  try{
   const {groups}=await query({activity:true})
   const ms=groups.filter((g:any)=>microsoft(g.source)&&g.messages>0)
   const next=new Map<string,any>()
   const full=force||Date.now()-lastFull>60000
   let index=0
   async function read(){
    while(index<ms.length){
     const g=ms[index++]
     const version=JSON.stringify([g.key,g.messages,g.time,g.marked,g.first])
     const hit=cache.get(version)
     if(hit&&!full){next.set(version,hit);continue}
     const {detail}=await query({key:g.key,source:g.source,activity:true})
     if(detail?.key!==g.key||!Array.isArray(detail.turns))throw Error()
     const counts=await estimateCopilot(detail.turns)
     next.set(version,copilotTurns(g,detail.turns,counts))
    }
   }
   await Promise.all([read(),read()])
   const parts=[...next.values()]
   const records={events:parts.flatMap(p=>p.events),usage:parts.flatMap(p=>p.usage)}
   if(JSON.stringify(items.value)!==JSON.stringify(records))items.value=records
   cache=next
   if(full)lastFull=Date.now()
   failure.value=false
  }catch{failure.value=true}
  finally{loading.value=false;busy=false}
 }
 return {items,refresh,failure,loading}
}
