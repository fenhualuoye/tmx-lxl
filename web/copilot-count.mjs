// Vue's reactive rows are not cloneable. Only copy eligible text to the local worker.
export function prepareCopilot(turns) {
  let all=0
  const messages=[]
  for(const turn of turns)for(const m of turn.messages){
    all++
    if(m.role!=='user'&&m.role!=='assistant')continue
    if(m.hits?.length||typeof m.text!=='string'||!m.text.trim())continue
    messages.push({id:m.id,role:m.role,text:m.text})
  }
  return {all,messages}
}

export function countCopilot({all,messages},countTokens) {
  const byId=Object.create(null)
  let input=null,output=null
  // Text like <|endoftext|> is part of the message, never a control token.
  const literal={allowedSpecial:new Set(),disallowedSpecial:new Set()}
  for(const m of messages){
    const n=countTokens(m.text,literal)
    byId[m.id]=n
    if(m.role==='user')input=(input??0)+n
    else output=(output??0)+n
  }
  const counted=messages.length
  return {input,output,total:counted?(input??0)+(output??0):null,counted,all,byId}
}
