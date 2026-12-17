import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {openUsage} from './usage.mjs'
import {clean} from './privacy.mjs'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'audit-usage-'))
function doc(extra={},time='1797408001234000000'){
 const fields={'event.name':'codex.sse_event','event.kind':'response.completed','conversation.id':'session-a',model:'sample',input_token_count:'143587',output_token_count:'312',cached_token_count:127616,reasoning_token_count:128,tool_token_count:143899,output:'PRIVATE_BODY',...extra}
 const attributes=Object.entries(fields).map(([key,v])=>({key,value:typeof v==='number'?{intValue:v}:{stringValue:v}}))
 return clean({resourceLogs:[{scopeLogs:[{logRecords:[{attributes,timeUnixNano:'0',observedTimeUnixNano:time}]}]}]},false)
}
test('replay and reload, no extra cache or reasoning charges',()=>{
 const file=path.join(dir,'one.jsonl')
 const db=openUsage(file)
 db.capture(doc())
 db.capture(doc())
 const copy=openUsage(file)
 copy.capture(doc())
 assert.equal(copy.list().length,1)
 const [r]=copy.list()
 assert.deepEqual([r.input,r.output,r.cached,r.reasoning,r.total],[143587,312,127616,128,143899])
 assert(!fs.readFileSync(file,'utf8').includes('PRIVATE_BODY'))
 copy.capture(doc({},'1797408001235000000'))
 copy.capture(doc({'conversation.id':'session-b'}))
 assert.equal(copy.list().length,3)
})
test('ignore streaming fragments and empty records, preserve zero and missing fields',()=>{
 const db=openUsage(path.join(dir,'two.jsonl'))
 db.capture(doc({'event.kind':'response.delta'}))
 db.capture(doc({input_token_count:null,output_token_count:'bad'}))
 assert.equal(db.list().length,0)
 db.capture(doc({input_token_count:0,output_token_count:'0'}))
 assert.equal(db.list()[0].total,0)
 db.capture(doc({input_token_count:'1',output_token_count:undefined},'1797408001235000000'))
 assert.equal(db.list()[0].total,null)
})
test('response ID hashed and deduplicated across timestamps',()=>{
 const db=openUsage(path.join(dir,'three.jsonl'))
 const extra={response_id:'PRIVATE_RESPONSE'}
 db.capture(doc(extra))
 db.capture(doc(extra,'1797408001245000000'))
 assert.equal(db.list().length,1)
 assert(!JSON.stringify(doc(extra)).includes('PRIVATE_RESPONSE'))
})

