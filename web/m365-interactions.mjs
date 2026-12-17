// No credentials or network access here. The same Graph mapping drives the
// isolated preview and the enterprise connector.
export const enterprise='microsoft-copilot-enterprise'
export const personal=['microsoft-copilot-uia','microsoft-copilot-csv']
export const isMicrosoft=source=>source===enterprise||personal.includes(source)
export const enterpriseAlias=session=>'成员 '+session.split('.')[0].slice(-8)

const field=value=>typeof value==='string'&&value.trim()&&value.length<=1024?value.trim():''
export async function digest(parts){
  const bytes=new TextEncoder().encode(JSON.stringify(parts))
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
}
function cardText(item){
  const sections=[]
  function visit(element,level=0){
    if(!element||level>20)return
    if(Array.isArray(element)){for(const part of element)visit(part,level+1);return}
    if(element.isVisible===false)return
    if(element.type==='TextBlock'&&typeof element.text==='string')sections.push(element.text)
    if(element.type==='RichTextBlock'&&Array.isArray(element.inlines)){
      sections.push(element.inlines.map(span=>typeof span==='string'?span:typeof span?.text==='string'?span.text:'').join(''))
    }
    for(const key of ['body','items','columns'])if(Array.isArray(element[key]))visit(element[key],level+1)
  }
  for(const attachment of Array.isArray(item.attachments)?item.attachments:[]){
    if(attachment?.contentType!=='application/vnd.microsoft.card.adaptive')continue
    try{
      const card=typeof attachment.content==='string'?JSON.parse(attachment.content):attachment.content
      if(card?.type==='AdaptiveCard')visit(card)
    }catch{ /* A malformed card has no readable text. Never follow attachment links. */ }
  }
  return sections.join('\n').trim()
}
export async function mapInteractions(tenant,user,entries,plainText){
  if(!field(tenant)||!field(user)||!Array.isArray(entries))throw Error('schema')
  const account=(await digest([tenant.toLowerCase(),user.toLowerCase()])).slice(0,24)
  const seen=new Map()
  let skipped=0
  for(const item of entries){
    const role=({userprompt:'user',airesponse:'assistant'})[field(item?.interactionType).toLowerCase()]
    if(!['user','assistant'].includes(role)){skipped++;continue}
    const sid=field(item.sessionId),mid=field(item.id),rid=field(item.requestId)
    const time=Date.parse(field(item.createdDateTime))
    if(!sid||!mid||!Number.isFinite(time))throw Error('schema')
    const session=account+'.'+(await digest([account,sid])).slice(0,32)
    const id=await digest([session,mid,role])
    // An absent requestId is not evidence that two adjacent messages match.
    const turn=rid?await digest([session,rid]):id
    const body=item.body?.content
    const kind=(item.body?.contentType||'text').toLowerCase()
    const raw=typeof body==='string'?body.replace(/<attachment\b[^>]*>(?:\s*<\/attachment>)?/gi,''):''
    const value=kind==='text'?raw:kind==='html'?plainText(raw):''
    const text=value.trim()?value:role==='assistant'?cardText(item):null
    const row={source:enterprise,session,id,turn,time,role,text:text?.trim()?text:null}
    const previous=seen.get(id)
    if(previous&&previous.turn!==turn)throw Error('schema')
    if(!previous||row.text)seen.set(id,row)
  }
  return {rows:[...seen.values()].sort((a,b)=>a.time-b.time),skipped}
}
