import {enterprise,enterpriseAlias} from './m365-interactions.mjs'
// The overview only needs one accumulator per session, regardless of the call volume.
export function groupActivity(events,responses,chats){
  const groups=new Map()
  function group(item){
    const source=item.source||'codex'
    const key=source+'/'+item.session
    if(!groups.has(key))groups.set(key,{key,source,session:item.session,calls:0,replies:0,messages:0,marked:0})
    return groups.get(key)
  }
  for(const e of events){
    if(!e.session)continue
    const s=group(e)
    s.calls++
    if(!s.toolRow||e.time>s.toolRow.time)s.toolRow=e
  }
  for(const r of responses){
    if(!r.session)continue
    const s=group(r)
    s.replies++
    if(!s.response||r.time>s.response.time)s.response=r
  }
  for(const g of chats){
    if(!g.session||!g.messages)continue
    const s=group(g)
    s.chat=g
    s.messages=g.messages
    s.marked=g.marked
  }
  return [...groups.values()]
}

export function recentSessions(groups,filter){
  const rows=[]
  for(const s of groups){
    const ms=['microsoft-copilot-uia','microsoft-copilot-csv','microsoft-copilot'].includes(s.source)
    if(filter===enterprise&&(s.source!==enterprise||!s.chat))continue
    if(filter==='ms'&&(!ms||!s.chat))continue
    if(filter==='chat'&&!s.chat)continue
    if(filter==='tool'&&!s.toolRow)continue
    const candidates=filter==='tool'?[s.toolRow]:filter==='all'?[s.chat,s.toolRow,s.response]:[s.chat]
    const latest=candidates.filter(Boolean).reduce((a,b)=>(a.time||0)>=(b.time||0)?a:b)
    const kind=latest===s.chat?'chat':latest===s.toolRow?'tool':'response'
    const user=s.source===enterprise?enterpriseAlias(s.session):s.toolRow?.user||s.response?.user
    rows.push({...s,kind,time:latest.time,latest,user,usageKey:user?user+'/'+s.session:null,
      model:latest.model||s.response?.model||s.toolRow?.model,
      agent:ms?'microsoft-copilot':s.source})
  }
  rows.sort((a,b)=>(b.time||0)-(a.time||0))
  if(filter!=='all')return rows.slice(0,5)
  // A busy agent must never push a different agent's last session out of view.
  const byAgent=new Map()
  for(const row of rows)if(!byAgent.has(row.agent))byAgent.set(row.agent,row)
  return [...byAgent.values()]
}
