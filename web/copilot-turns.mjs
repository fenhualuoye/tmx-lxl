import {enterprise,enterpriseAlias} from './m365-interactions.mjs'
// Copilot reports messages. Keep them separate from instrumented tool calls and
// provider usage. Only numbers, timestamps and opaque references leave this file.
export function copilotTurns(group, turns, counts) {
  const {source,session,key}=group
  const events=[],usage=[]
  const ids=new Set()
  let ordinal=0
  for(const turn of turns){
    const messages=turn.messages.filter(m=>m.id&&!ids.has(m.id)&&ids.add(m.id))
    if(!messages.length)continue
    const question=messages.find(m=>m.role==='user')
    const answer=messages.find(m=>m.role==='assistant')
    if(!question&&!answer)continue
    const sum=role=>{
      const values=messages.filter(m=>m.role===role).map(m=>counts.byId[m.id]).filter(Number.isFinite)
      return values.length?values.reduce((s,n)=>s+n,0):null
    }
    const input=sum('user'),output=sum('assistant')
    const total=input===null&&output===null?null:(input??0)+(output??0)
    const first=question??answer
    const time=first.time??null
    const id=first.id
    const status=!question?'仅有回复':answer?'已记录问答':'仅有提问'
    const common={id,session,source,user:source===enterprise?enterpriseAlias(session):source,model:null,time,chat:true,chatKey:key,chatStatus:status,
      counted:messages.filter(m=>Number.isFinite(counts.byId[m.id])).length,all:messages.length}
    const title=(source===enterprise?'企业对话 · ':'Copilot 对话 · ')+session.slice(-8)
    events.push({...common,tool:question?'对话 · 第 '+(++ordinal)+' 轮':'对话回复',sessionTitle:title,ms:null,tokens:total})
    usage.push({...common,input,output,total,cached:null,reasoning:null})
  }
  return {events,usage}
}
