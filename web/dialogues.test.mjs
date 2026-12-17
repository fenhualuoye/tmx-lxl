import {test} from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {dialogueLog,turnHash} from './dialogues.mjs'
import {createTraceParser} from './github-traces.mjs'
import {clean} from './privacy.mjs'
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qy-conversations-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const classify=()=>v=>v.includes('SECRET')?['敏感词']:[]
 return {dir,db:dialogueLog(dir,classify)}
}
const attrs=obj=>Object.entries(obj).map(([key,stringValue])=>({key,value:{stringValue}}))
const record=(name,time,body,extra={})=>({timeUnixNano:String(time*1000000),attributes:attrs({'event.name':name,'conversation.id':'a',...body,...extra})})
const batch=(...logs)=>({resourceLogs:[{scopeLogs:[{logRecords:logs}]}]})
test('Codex dedup, keyword search, blocked text absent, prompt not forwarded',t=>{
 const {dir,db}=fixture(t)
 const data=batch(record('codex.user_prompt',100,{prompt:'find-me',arguments:'NOT LOGGED'},{'turn.id':'id-1'}),record('codex.agent_response',120,{response:'SECRET'},{'turn.id':'id-1'}))
 db.codex(data)
 db.codex(data)
 assert(!JSON.stringify(clean(data,false)).includes('find-me'))
 assert(!/NOT LOGGED|SECRET/.test(fs.readFileSync(path.join(dir,'conversation-audit.jsonl'),'utf8')))
 const result=db.list({q:'FIND-ME',key:'codex/a'},[{session:'a',turn:turnHash('id-1'),tool:'read',time:108}], [{session:'a',turn:turnHash('id-1'),time:115,total:17}])
 assert.equal(result.groups[0].messages,2)
 assert.equal(result.groups[0].marked,1)
 assert.equal(result.detail.turns[0].tokens,17)
 assert.equal(result.detail.turns[0].tools.length,1)
 assert.equal(db.list({q:'SECRET'},[],[]).groups.length,0)
})
test('time fallback restricted to completed user / reply pairs, unknown usage stays null',t=>{
 const {db}=fixture(t)
 db.codex(batch(record('codex.user_prompt',101,{prompt:'test'}),record('codex.agent_response',105,{response:'ok'})))
 const result=db.list({key:'codex/a'},[{session:'a',time:103,tool:'test'},{session:'a',time:106,tool:'next'}],[])
 assert.equal(result.detail.turns[0].matched,'time')
 assert.equal(result.detail.turns[0].tokens,null)
 assert.equal(result.detail.unlinked.tools,1)
})
test('GitHub only captures the final user text and assistant text from root, never tool results',t=>{
 const {dir,db}=fixture(t)
 const parse=createTraceParser(x=>x,db.github)
 const span=(op,p)=>({traceId:'abc123',spanId:op,startTimeUnixNano:'101000000',endTimeUnixNano:'103000000',attributes:attrs({'gen_ai.operation.name':op,'gen_ai.conversation.id':'s',...p})})
 const content={'gen_ai.input.messages':JSON.stringify([{role:'system',content:'DO_NOT_SAVE'},{role:'user',parts:[{type:'text',content:'question'},{type:'tool_call',content:'DO_NOT_SAVE'}]}]),'gen_ai.output.messages':JSON.stringify([{role:'assistant',content:'answer'}])}
 const data={resourceSpans:[{scopeSpans:[{spans:[span('invoke_agent',content),span('execute_tool',{'gen_ai.tool.name':'read'}),span('chat',{'gen_ai.usage.input_tokens':'100','gen_ai.usage.output_tokens':'4'})]}]}]}
 const result=parse(data)
 const key='github-copilot/'+result.events[0].session
 const view=db.list({key},result.events,result.usage)
 assert.equal(view.detail.turns[0].tokens,104)
 assert.deepEqual(view.detail.turns[0].messages.map(m=>m.text),['question','answer'])
 assert(!fs.readFileSync(path.join(dir,'conversation-audit.jsonl'),'utf8').includes('DO_NOT_SAVE'))
})
test('CSV view isolated from live sources and searchable by text and hit',t=>{
 const {dir,db}=fixture(t)
 fs.mkdirSync(path.join(dir,'microsoft-history'))
 fs.writeFileSync(path.join(dir,'microsoft-history','messages.json'),JSON.stringify([{source:'microsoft-copilot-csv',role:'user',id:'1',text:'sample',hits:[],session:'csv',time:103}]))
 const d=db.list({key:'microsoft-copilot-csv/csv',q:'sample'},[],[])
 assert.equal(d.detail.turns[0].messages[0].text,'sample')
 assert.equal(d.detail.turns[0].tokens,null)
 assert.equal(db.list({source:'codex'},[],[]).groups.length,0)
})
