import test from 'node:test'
import assert from 'node:assert/strict'
import {extractRecord,plan} from './codex-recover.mjs'
import {clean} from './privacy.mjs'
import {openUsage} from './usage.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
const session='bafcdaaa-cdab-bcda-bffe-dbeafdaebaca'
const timestamp='2026-12-17T02:40:00.000Z'
const row={type:'token_usage_record',timestamp,payload:{thread_id:session,response_id:'one',usage:{input_tokens:22,output_tokens:8,total_tokens:30,cached_input_tokens:16,reasoning_output_tokens:2},thread_token_usage:{total_tokens:610},turn_id:'turn',model:'demo',text:'OMIT'}}
test('single response, no cumulative snapshots, id matches collector, replay is idempotent',t=>{
  const tmp=mkdtempSync(path.join(tmpdir(),'audit-replay-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const usage=openUsage(path.join(tmp,'usage.jsonl'))
  const record=extractRecord(row,session)
  assert(!JSON.stringify(record).includes('OMIT'))
  const batch=clean({resourceLogs:[{scopeLogs:[{logRecords:[record.record]}]}]},false)
  usage.capture(batch)
  usage.capture(batch)
  const rows=usage.list()
  assert.equal(rows.length,1)
  assert.equal(rows[0].total,30)
  assert.equal(rows[0].id,record.id)
  assert.equal(rows[0].time,Date.parse(timestamp))
  assert.equal(plan([record,record],{events:[],usage:rows}).missing.length,0)
  assert.equal(extractRecord({...row,type:'event_msg'},session),undefined)
  assert.equal(extractRecord(row,session.replace('bafc','deca')),undefined)
})
test('only completed tool metadata is forwarded, overlapping live records win',()=>{
 const p={type:'item_completed',thread_id:session,started_at_ms:Date.parse(timestamp)-100,completed_at_ms:Date.parse(timestamp),item:{type:'CommandExecution',id:'local-1',status:'failed',exit_code:1,command:'OMIT',aggregated_output:'OMIT'}}
 const get=item=>extractRecord({type:'event_msg',timestamp,payload:{...p,item}},session)
 const event=get(p.item)
 assert(!JSON.stringify(event).includes('OMIT'))
 const attrs=Object.fromEntries(event.record.attributes.map(a=>[a.key,a.value.stringValue]))
 assert.equal(attrs.duration_ms,'100')
 assert.equal(attrs.success,'false')
 assert.equal(get({...p.item,type:'UserMessage'}),undefined)
 assert.equal(get({...p.item,status:'inProgress'}),undefined)
 assert.equal(plan([event,event],{events:[],usage:[]}).missing.length,1)
 assert.equal(plan([event],{events:[{id:'native',time:event.time-1}],usage:[]}).missing.length,0)
})
