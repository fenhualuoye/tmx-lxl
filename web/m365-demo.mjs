import {mapInteractions} from './m365-interactions.mjs'

const examples=[
  ['A','整理周会的三项行动。','周三复核库存，周四确认发货，周五回访客户。'],
  ['A','哪一项最早到期？','周三的库存复核最早到期。'],
  ['B','把本月培训排成两场。','第一场讲入职流程，第二场演练客户支持。'],
  ['A','给我写一条周三的提醒。','请在今天下班前完成库存复核，并同步差异清单。']
]
export async function sampleSessions(extra=false){
  const entries=examples.slice(0,extra?4:3).flatMap(([sessionId,q,a],i)=>
    [q,a].map((content,j)=>({
      id:'message-'+i+'-'+j,sessionId,requestId:'question-'+i,
      createdDateTime:new Date(Date.UTC(2026,11,17,1,30+i*2,j*4)).toISOString(),
      interactionType:j?'aiResponse':'userPrompt',body:{contentType:'text',content}
    })))
  const {rows}=await mapInteractions('demo-tenant','demo-member',entries.reverse(),s=>s)
  const groups=new Map()
  for(const m of rows){
    if(!groups.has(m.session))groups.set(m.session,new Map())
    const turns=groups.get(m.session)
    if(!turns.has(m.turn))turns.set(m.turn,{id:m.turn,messages:[]})
    turns.get(m.turn).messages.push(m)
  }
  return [...groups].map(([session,turns],index)=>({
    session,title:index?'培训排期':'周会行动清单',letter:index?'B':'A',turns:[...turns.values()]
  }))
}
