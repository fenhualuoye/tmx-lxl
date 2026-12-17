import {dialogueLog} from './dialogues.mjs'
import {openUsage} from './usage.mjs'
import {desktopAdapters} from './desktop-audit.mjs'
import {clean,forward,manage,redactLabel} from './privacy.mjs'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import toml from '@iarna/toml'
import {fileURLToPath} from 'node:url'
const base=path.dirname(fileURLToPath(import.meta.url)),test=process.argv.includes('--test'),port=test?17864:17862,host='127.0.0.1:'+port
const home=test?fs.mkdtempSync(path.join(base,'../target/config-test-')):process.env.CODEX_HOME||path.join(process.env.USERPROFILE,'.codex')
const file=path.join(home,'config.toml'),bak=file+'.ai-audit.bak',log=test?path.join(home,'events.jsonl'):path.join(base,'../native-events.jsonl')
const block='\n# AI Audit local\n[otel]\nlog_user_prompt = false\nlog_agent_responses = false\n[otel.tool_result]\nmax_bytes = 0\n[otel.exporter.otlp-http]\nendpoint = "http://'+host+'/v1/logs"\nprotocol = "json"\n'
const fullBlock=block.replace('log_user_prompt = false','log_user_prompt = true').replace('log_agent_responses = false','log_agent_responses = true')
function activeBlock(text){return [block,fullBlock].find(x=>text.endsWith(x))}
function withContent(){try{return activeBlock(read())===fullBlock&&fs.existsSync(bak)}catch{return false}}
function consent(on){
 if(state()!=='已配置')throw Error('not managed')
 const old=read(),previous=activeBlock(old)
 if(!previous)throw Error('changed')
 const updated=old.slice(0,-previous.length)+(on?fullBlock:block)
 toml.parse(updated)
 const tmp=file+'.'+crypto.randomUUID()
 try{fs.writeFileSync(tmp,updated,{flag:'wx',mode:0o600});if(read()!==old)throw Error('changed');fs.renameSync(tmp,file)}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
const read=()=>fs.readFileSync(file,'utf8')
function state(){
 if(!fs.existsSync(file))return '未找到配置'
 try{
 const src=read(),cfg=toml.parse(src)
 if(activeBlock(src)&&fs.existsSync(bak))return '已配置'
 if(cfg.otel!==undefined)return '已有遥测配置，保留原设置'
 if(fs.existsSync(bak)&&fs.readFileSync(bak,'utf8')!==src)return '已有不同备份，请核对'
 return '可接入'
 }catch{return '配置不可读或格式不兼容'}
}
function change(on){
 if(state()!==(on?'可接入':'已配置'))throw Error()
 const old=read(),next=on?old+block:old.slice(0,-activeBlock(old).length)
 toml.parse(next)
 if(on&& !fs.existsSync(bak))fs.copyFileSync(file,bak,fs.constants.COPYFILE_EXCL)
 if(on&&fs.readFileSync(bak,'utf8')!==old)throw Error()
 const tmp=file+'.'+crypto.randomUUID()
 fs.writeFileSync(tmp,next,{flag:'wx',mode:0o600})
 if(read()!==old)throw Error()
 fs.renameSync(tmp,file)
}
function scan(){
 const tools=['Codex','Claude','Cursor','Qoder','OpenCode']
 return tools.map(name=>{
 const n=name.toLowerCase()
 const hit=(process.env.PATH||'').split(';').some(dir=>dir&&['.exe','.cmd','.bat'].some(ext=>fs.existsSync(path.join(dir,n+ext))))||fs.existsSync(path.join(process.env.LOCALAPPDATA,'Programs',name,name+'.exe'))
 return [name,hit?'发现程序':fs.existsSync(path.join(process.env.USERPROFILE,'.'+n))?'发现目录':'未发现']
 })
}
const usage=openUsage(path.join(path.dirname(log),'native-usage.jsonl'))
const rows=new Map()
if(fs.existsSync(log))for(const line of fs.readFileSync(log,'utf8').split('\n').filter(Boolean)){const e=JSON.parse(line);rows.set(e.id,e)}
function saveTool(entry){
 if(rows.has(entry.id))return
 fs.appendFileSync(log,JSON.stringify(entry)+'\n',{mode:0o600})
 rows.set(entry.id,entry)
}
const dialogues=dialogueLog(path.dirname(log))
const desktop=desktopAdapters({writeDialogue:dialogues.github,directory:path.dirname(log),configPath:file,sanitize:redactLabel,writeTool:saveTool,writeUsage:usage.append})
let last=0
function ingest(doc){
for(const g of doc.resourceLogs||[])for(const s of g.scopeLogs||[])for(const l of s.logRecords||[]){
 const a=Object.fromEntries([...(g.resource?.attributes||[]),...(l.attributes||[])].map(({key,value})=>[key,Object.values(value)[0]]))
 const name=a['event.name']||l.eventName||l.body?.stringValue
 if(typeof name!=='string'||!name.startsWith('codex.'))continue
 last=Date.now()
 if(name!=='codex.tool_result')continue
 const safe=v=>typeof v==='string'&&/^[a-z0-9_.-]{1,96}$/i.test(v)?v:null
 const session=safe(a['conversation.id']||a.conversation_id||a['thread.id'])
 const time=Number(BigInt(l.timeUnixNano||l.observedTimeUnixNano)/1000000n)
 const tool=safe(a.tool_name||a['tool.name'])
 const success=String(a.success??a['tool.success'])
 if(!tool||!session||!Number.isSafeInteger(time)||time<=0||!['true','false'].includes(success))continue
 const id=crypto.createHash('sha256').update(JSON.stringify([session,a.call_id||a['tool.call_id']||[l.timeUnixNano,tool]])).digest('hex').slice(0,24)
 if(rows.has(id))continue
 const ms=Number(a.duration_ms??a['duration_ms']??a['tool.duration_ms'])
 const e={id,user:'local',...(a['audit.turn']?{turn:a['audit.turn']}:{}),session,time,tool,ok:success==='true',ms:Number.isFinite(ms)?ms:null,model:safe(a.model),tokens:null}
 saveTool(e)
}}
const server=http.createServer(async(req,res)=>{
 const reply=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
 try{
 const url=req.url
 if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return reply({},403)
 if(url.startsWith('/dialogues/')){
  if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-audit-action']!=='local')return reply({},403)
  if(url==='/dialogues/codex/on'||url==='/dialogues/codex/off'){
   if(url.endsWith('/on')&&req.headers['x-audit-content']!=='yes')return reply({},403)
   consent(url.endsWith('/on'));return reply({content:withContent()})
  }
  if(url!=='/dialogues/search')return reply({},404)
  const body=[];let bytes=0
  for await(const c of req){if((bytes+=c.length)>4096)return reply({},413);body.push(c)}
  const query=JSON.parse(Buffer.concat(body).toString()||'{}')
  return reply(dialogues.list(query,[...rows.values()],usage.list()))
 }
 if(url.startsWith('/desktop/'))return await desktop.route(req,reply,host)
 if(url.startsWith('/rules/'))return await manage(req,reply,host)
 if(req.method==='GET'&&url==='/'){
 res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','X-Frame-Options':'DENY','Cache-Control':'no-store'})
 return res.end(fs.readFileSync(path.join(base,'dist/index.html')))
 }
 if(req.method==='GET'&&url==='/usage')return reply(usage.list())
 if(req.method==='GET'&&url==='/events')return reply([...rows.values()])
 if(req.method==='GET'&&url==='/status')return reply({state:state(),last,file,block:withContent()?fullBlock:block,content:withContent(),tools:scan()})
 if(req.method==='POST'&&['/v1/logs','/filtered/v1/logs'].includes(url)&&!req.headers.origin&&req.headers['content-type']?.startsWith('application/json')){
 const chunks=[];let n=0
 for await(const c of req){if((n+=c.length)>4194304)return reply({},413);chunks.push(c)}
 const filtered=url==='/filtered/v1/logs'
 const input=JSON.parse(Buffer.concat(chunks).toString())
 if(!filtered&&withContent())dialogues.codex(input)
 const doc=clean(input,!filtered)
 // Capture sanitized usage once on the local ingress, independent of Collector availability.
 if(!filtered)usage.capture(doc)
 if(filtered)ingest(doc)
 else{
 try{if(!(await forward(doc)).ok)ingest(doc)}catch{ingest(doc)}
 }
 return reply({})
 }
 if(req.method==='POST'&&['/connect','/disconnect'].includes(url)&&req.headers.origin==='http://'+host&&req.headers['x-audit-action']==='local'){
 change(url==='/connect');last=0;return reply({})
 }
 reply({},404)
 }catch{reply({},409)}
})
if(test){
 const original='model = "demo"\n'
 fs.writeFileSync(file,original)
 change(true)
 if(state()!=='已配置')throw Error('connect')
 consent(true)
 if(!withContent()||state()!=='已配置')throw Error('opt in')
 consent(false)
 if(withContent())throw Error('opt out')
 consent(true)
 change(false)
 if(read()!==original)throw Error('restore')
 fs.writeFileSync(file,original+'[otel]\n')
 if(state()==='可接入')throw Error('conflict')
 const attributes=Object.entries({'event.name':'codex.tool_result','conversation.id':'sample',tool_name:'Read',success:'true',output:'SECRET'}).map(([key,stringValue])=>({key,value:{stringValue}}))
 const record={attributes,timeUnixNano:'1797408001000000000'}
 ingest({resourceLogs:[{scopeLogs:[{logRecords:[record,record]}]}]})
 if(rows.size!==1||fs.readFileSync(log,'utf8').includes('SECRET'))throw Error('filter')
 const assert = (await import('node:assert/strict')).default
 const observed = '1797408001000123456'
 const eventAt = '2026-12-16T08:00:00.234Z'
 const stamp = {key:'event.timestamp',value:{stringValue:eventAt}}
 const batch = (timeUnixNano, withStamp) => clean({resourceLogs:[{scopeLogs:[{logRecords:[{ timeUnixNano, observedTimeUnixNano:observed, attributes:[...attributes.filter(a=>a.key!=='conversation.id'),{key:'conversation.id',value:{stringValue:'zero-time-test'}},...(withStamp?[stamp]:[])] }]}]}]},false)
 const noStamp = batch('0',false)
 assert.equal(noStamp.resourceLogs[0].scopeLogs[0].logRecords[0].timeUnixNano,observed)
 assert.equal(batch('1797408000000000001',true).resourceLogs[0].scopeLogs[0].logRecords[0].timeUnixNano,'1797408000000000001')
 const timed = batch('0',true)
 assert(!JSON.stringify(timed).includes('SECRET'))
 ingest(timed)
 ingest(timed)
 const saved = [...rows.values()].filter(e=>e.session==='zero-time-test')
 assert.equal(saved.length,1)
 assert.equal(saved[0].time,Date.parse(eventAt))
 console.log('PASS timestamp fallback, precision, privacy and deduplication')
 console.log('PASS config restore conflict OTLP dedup filtering')
}else {
 server.listen(port,'127.0.0.1',()=>{
  import('./ms-history.mjs').then(m=>m.startArchive()).catch(()=>console.error('Microsoft CSV module unavailable'))
  import('./ms-uia.mjs').then(m=>m.startDesktopServer()).catch(()=>console.error('Microsoft desktop module unavailable'))
 })
 process.once('exit',()=>desktop.close())
}



