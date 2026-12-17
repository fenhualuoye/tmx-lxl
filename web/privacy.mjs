import {createHash} from 'node:crypto'
import {usageFields} from './usage.mjs'
import fs from 'node:fs'
const file=new URL('../audit-words.json',import.meta.url)
let words=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]
const rules={'身份证号':/[1-9]\d{5}(19|20)\d{9}[\dXx]/,'手机号':/1[3-9]\d(?:[ -]?\d){8}/,'数据库密码':/(password|pwd|passwd|db_pass)["' ]*[:=]|(mysql|postgres(ql)?|redis):\/\/[^/]+@/i,'API 密钥':/sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|AKIA[A-Z0-9]{16}|(api[_-]?key|access_token|bearer)["'\s:=]+./i,'内部敏感词':{test:x=>words.some(w=>x.toLowerCase().includes(w.toLowerCase()))}}
const hits=Object.fromEntries(Object.keys(rules).map(k=>[k,0]))
function match(x){return Object.keys(rules).filter(k=>rules[k].test(String(x)))}
// OTLP JSON can use the string "0" when the event timestamp is unset.
export function eventNanos(record, attrs) {
  const valid = v => /^\d{1,20}$/.test(String(v)) && BigInt(v) >= 1000000n && BigInt(v) <= 18446744073709551615n
  if (valid(record.timeUnixNano)) return String(record.timeUnixNano)
  const stamp = attrs.find(a => a.key === 'event.timestamp')?.value?.stringValue
  const ms = typeof stamp === 'string' && /^\d{4}-\d\d-\d\dT/.test(stamp) ? Date.parse(stamp) : NaN
  if (ms > 0 && ms <= 18446744073709) return String(BigInt(ms) * 1000000n)
  if (valid(record.observedTimeUnixNano)) return String(record.observedTimeUnixNano)
  return String(BigInt(Date.now()) * 1000000n)
}
export function redactLabel(text){
 const matched=match(text)
 for(const rule of matched)hits[rule]++
 return matched.length?'redacted':text
}
export function clean(doc,count=true){
const logs=[]
for(const g of doc.resourceLogs||[])for(const s of g.scopeLogs||[])for(const l of s.logRecords||[]){
 const attrs=[...(g.resource?.attributes||[]),...(l.attributes||[])]
 const name=attrs.find(a=>a.key==='event.name')?.value?.stringValue||l.eventName||l.body?.stringValue
 if(!/^codex\.[a-z_]+$/.test(name))continue
 const attributes=[{key:'event.name',value:{stringValue:name}}]
 attributes.push(...usageFields(name,attrs))
 const rawTurn=attrs.find(a=>['turn.id','turn_id'].includes(a.key))?.value?.stringValue
 const existing=attrs.find(a=>a.key==='audit.turn')?.value?.stringValue
 const hashed=rawTurn?createHash('sha256').update(JSON.stringify(['turn',rawTurn])).digest('hex'):existing
 if(/^[a-f0-9]{64}$/.test(hashed||''))attributes.push({key:'audit.turn',value:{stringValue:hashed}})
 for(const {key,value} of attrs){
 if(!/^(conversation[._]id|thread\.id|tool[._]name|tool\.success|success|call_id|tool\.call_id|duration_ms|tool\.duration_ms|model)$/.test(key))continue
 const raw=String(value.stringValue??value.boolValue??value.intValue??value.doubleValue??'')
 const found=match(raw)
 if(count)for(const k of found)hits[k]++
 attributes.push({key,value:{stringValue:found.length?'redacted':raw}})
 }
 logs.push({timeUnixNano:eventNanos(l,attrs),attributes})
}
return {resourceLogs:[{scopeLogs:[{logRecords:logs}]}]}
}
export const forward=doc=>fetch('http://127.0.0.1:17863/v1/logs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(doc),signal:AbortSignal.timeout(5000)})
export async function manage(req,reply,host){
if(req.url!=='/rules/status'){
 if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-audit-action']!=='local')return reply({},403)
 let buf=''
 req.setEncoding('utf8')
 for await(const c of req){buf+=c;if(buf.length>16384)return reply({},413)}
 const x=JSON.parse(buf)
 if(req.url==='/rules/test')return reply({matched:match(x)})
 if(req.url!=='/rules/save'||!Array.isArray(x)||x.length>100||x.some(w=>typeof w!=='string'||!w.trim()||w.length>80))return reply({},400)
 const list=[...new Set(x.map(w=>w.trim()))]
 fs.writeFileSync(file,JSON.stringify(list),{mode:0o600})
 words=list
}
let online=false
try{online=(await forward({resourceLogs:[]})).ok}catch{}
reply({words,hits,online})
}

// A current snapshot of local rules for a CSV preview or atomic commit.
export function classifyImportedText(){
 const list=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]
 if(!Array.isArray(list)||list.some(w=>typeof w!=='string'))throw Error('Invalid rules')
 const local=list.map(w=>w.trim().toLowerCase()).filter(Boolean)
 const base=Object.entries(rules).filter(([key])=>key!=='内部敏感词')
 return value=>{
  const text=String(value)
  const matched=base.filter(([,pattern])=>pattern.test(text)).map(([label])=>label)
  const lower=text.toLowerCase()
  if(local.some(word=>lower.includes(word)))matched.push('内部敏感词')
  return matched
 }
}
