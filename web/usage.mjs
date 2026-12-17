import fs from 'node:fs'
import {createHash} from 'node:crypto'

const keys = {
  input: ['input_token_count','input_tokens'],
  output: ['output_token_count','output_tokens'],
  cached: ['cached_token_count','cached_input_tokens'],
  reasoning: ['reasoning_token_count','reasoning_output_tokens'],
  total: ['total_token_count','total_tokens']
}
const fields = new Set(Object.values(keys).flat())
const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex')

// Only pass the numeric fields of completed responses through the privacy boundary.
export function usageFields(name, attrs) {
  if (name !== 'codex.sse_event') return []
  const values = new Map(attrs.map(({key,value})=>[key,value.stringValue ?? value.intValue ?? value.doubleValue]))
  const kind = values.get('event.kind')
  if (!['response.completed','response_completed','completed'].includes(kind)) return []
  const result = []
  for (const key of fields) {
    const v = values.get(key)
    if (v == null || !/^\d{1,15}$/.test(String(v))) continue
    result.push({key,value:{stringValue:String(v)}})
  }
  if (!result.length) return []
  const response = values.get('response.id') ?? values.get('response_id')
  if (typeof response==='string' && response.length > 0 && response.length <= 256)
    result.push({key:'usage.response_hash',value:{stringValue:hash(response)}})
  result.push({key:'event.kind',value:{stringValue:'response.completed'}})
  return result
}

const valid = v => typeof v==='string' && /^[a-zA-Z0-9_.-]{1,96}$/.test(v)
function normalize(record) {
  const a=Object.fromEntries(record.attributes.map(({key,value})=>[key,value.stringValue]))
  if(a['event.name']!=='codex.sse_event'||a['event.kind']!=='response.completed')return
  const session=a['conversation.id']||a.conversation_id||a['thread.id']
  if(!valid(session)||session==='redacted')return
  const model=valid(a.model)?a.model:null
  const counts={}
  for(const [field,names] of Object.entries(keys)){
    const key=names.find(k=>a[k]!==undefined)
    counts[field]=key===undefined?null:Number(a[key])
  }
  const {input,output}=counts
  if(counts.total===null && input!==null && output!==null)counts.total=input+output
  if(counts.total===null && input===null && output===null)return
  const time=Number(BigInt(record.timeUnixNano)/1000000n)
  const fingerprint=a['usage.response_hash'] || [record.timeUnixNano,model,input,output,counts.total]
  const id=hash([session,fingerprint])
  return {id,user:'local',session,model,time,...counts,...(a['audit.turn']?{turn:a['audit.turn']}:{})}
}

export function openUsage(file) {
  const records=new Map()
  if(fs.existsSync(file)){
    for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean)){
      const row=JSON.parse(line)
      records.set(row.id,row)
    }
  }
  function append(row){
    if(!row||records.has(row.id))return
    fs.appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600})
    records.set(row.id,row)
  }
  return {
    append,
    capture(doc){
      for(const group of doc.resourceLogs)for(const scope of group.scopeLogs)for(const log of scope.logRecords){
        append(normalize(log))
      }
    },
    list(){return [...records.values()].sort((a,b)=>b.time-a.time)}
  }
}
