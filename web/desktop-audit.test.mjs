import test from 'node:test'
import assert from 'node:assert/strict'
import {desktopAdapters,providerHint} from './desktop-audit.mjs'
import {openUsage} from './usage.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import https from 'node:https'
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'qy-adapter-'))
const opts=()=>({directory:temp(),exists:()=>true,sanitize:v=>v,detect:async()=>false,port:0})
test('GitHub HTTPS declares no content, authenticated upload, dedup and revoke',async t=>{
 const config=opts()
 const usage=openUsage(path.join(config.directory,'mock-usage.jsonl'))
 let env
 const events=new Map()
 const client=desktopAdapters({...config,start:async p=>{env=p},writeTool:e=>events.set(e.id,e),writeUsage:usage.append})
 t.after(()=>client.close())
 assert.equal(client.status().github.enabled,false)
 assert.equal(await client.change('github','connect'),'')
 assert.equal(client.status().github.last,0)
 assert.equal(env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT,'NO_CONTENT')
 const ca=fs.readFileSync(env.OTEL_EXPORTER_OTLP_CERTIFICATE)
 assert(!ca.toString().includes('PRIVATE KEY'))
 const span=(op,extra)=>({traceId:'abc123',spanId:op,startTimeUnixNano:'1797408000000000000',endTimeUnixNano:'1797408000045000000',attributes:Object.entries({'gen_ai.operation.name':op,'gen_ai.conversation.id':'private-id','gen_ai.input.messages':'PRIVATE RECORD',...extra}).map(([key,stringValue])=>({key,value:{stringValue}}))})
 const sample={resourceSpans:[{scopeSpans:[{spans:[span('chat',{'gen_ai.usage.input_tokens':'70','gen_ai.usage.output_tokens':'3'}),span('execute_tool',{'gen_ai.tool.name':'readFile'})]}]}]}
 function post(key){
  return new Promise((resolve,reject)=>{
   const req=https.request(env.OTEL_EXPORTER_OTLP_ENDPOINT+'/v1/traces',{ca,method:'POST',agent:false,headers:{'Content-Type':'application/json','x-qy-audit':key}},res=>{res.resume();resolve(res.statusCode)})
   req.on('error',reject)
   req.end(JSON.stringify(sample))
  })
 }
 const ticket=env.OTEL_EXPORTER_OTLP_HEADERS.split('=')[1]
 assert.equal(await post('invalid'),403)
 assert.equal(await post(ticket),200)
 assert.equal(await post(ticket),200)
 assert.equal(events.size,1)
 assert.equal(usage.list().length,1)
 assert.equal(usage.list()[0].total,73)
 assert.equal(usage.list()[0].session,[...events.values()][0].session)
 assert(!JSON.stringify(usage.list()).includes('PRIVATE'))
 assert(client.status().github.last>0)
 assert.equal(await client.change('github','disconnect'),'')
 assert(!fs.existsSync(env.OTEL_EXPORTER_OTLP_CERTIFICATE))
 assert.equal(client.status().github.enabled,false)
 await assert.rejects(()=>post(ticket))
})
test('Microsoft runtime opt in, exit, separate history; already running GitHub preserved',async t=>{
 let detected=0
 const config=opts()
 const client=desktopAdapters({...config,detect:async()=>{detected++;return true}})
 t.after(()=>client.close())
 assert.equal(detected,0)
 assert.equal(await client.change('microsoft','connect'),'')
 assert.equal(client.status().microsoft.active,true)
 assert.match(await client.change('github','connect'),/退出/)
 assert.equal(client.status().microsoft.enabled,true)
 assert.equal(await client.change('microsoft','disconnect'),'')
 assert.deepEqual(client.status().microsoft.history.map(x=>x.state),['off','running'])
 assert.equal(client.status().microsoft.enabled,false)
 const fresh=desktopAdapters(config)
 assert.equal(fresh.status().microsoft.enabled,false)
})
test('provider preview does not return credentials, auth headers or URL parameters',()=>{
 const file=path.join(temp(),'config.toml')
 const put=url=>fs.writeFileSync(file,'model_provider="custom"\nmodel="example"\n[model_providers.custom]\nwire_api="responses"\nbase_url="'+url+'"\napi_key="PRIVATE"')
 put('https://example.invalid/v1')
 assert.deepEqual(providerHint(file),{baseUrl:'https://example.invalid/v1',model:'example',wire:'Responses'})
 put('https://example.invalid/v1?code=PRIVATE')
 assert.equal(providerHint(file),null)
})

