// Read-only: verify real Copilot chat markers against the local archive,
// SQLite, Rust dialogue endpoint and filtered UI. Never submits a prompt.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {copilotPorts} from '../web/ms-ports.mjs'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const require=createRequire(path.join(root,'web','package.json'))
const {chromium}=require('playwright-core')
const {countTokens}=require('gpt-tokenizer/encoding/o200k_base')
const runId=process.argv[2]
if(!/^[A-Z0-9]{6,12}$/.test(runId||''))throw Error('Provide the test ID')
const requested=process.argv[3]||'uia'
if(!['uia','csv'].includes(requested))throw Error('Source must be uia or csv')
const source='microsoft-copilot-'+requested
const base='http://127.0.0.1:17862'
const headers={Origin:base,'X-Audit-Action':'local','Content-Type':'application/json'}
const read=async(url,payload)=>{
 const r=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(12000),...(payload?{method:'POST',body:JSON.stringify(payload)}:{})})
 if(!r.ok)throw Error('Audit service returned '+r.status)
 return r.json()
}
const ports=await copilotPorts(), sync=await read(ports.archive+'/sync')
console.log(JSON.stringify({runId,source,account:sync.phase,accountFinished:!!sync.last}))
const tag='QY-'+runId+'-'
const ledger=JSON.parse(fs.readFileSync(path.join(root,'microsoft-history/messages.json'),'utf8'))
const db=new DatabaseSync(path.join(root,'data/audit.sqlite3'),{readOnly:true})
const rows=db.prepare('SELECT payload FROM messages WHERE source=? ORDER BY time,rowid').all(source).map(x=>JSON.parse(x.payload))
db.close()
const sessions={},ids=new Set(),totals=new Map(),turns=[]
for(const step of ['A1','A2','B1','A3']){
 const match=rows.filter(m=>m.role==='user'&&m.text?.includes(tag+step))
 assert.equal(match.length,1,step+' must have one prompt in '+source)
 const user=match[0],key=source+'/'+user.session
 const {detail}=await read(base+'/dialogues/search',{source,key})
 const matching=detail?.turns.filter(t=>t.messages.some(m=>m.id===user.id))||[]
 assert.equal(matching.length,1,step+' must have one turn')
 const pair=matching[0].messages
 assert(pair.length===2&&pair[0].role==='user'&&pair[1].role==='assistant'&&pair[1].text?.includes('OK-'+runId+'-'+step),step+' mismatched answer')
 for(const row of pair){
  assert(!ids.has(row.id),'duplicate message')
  ids.add(row.id)
  assert(ledger.some(m=>m.id===row.id&&m.source===source&&m.session===user.session&&m.text===row.text),'archive mismatch')
 }
 const [input,output]=pair.map(m=>countTokens(m.text))
 totals.set(key,(totals.get(key)||0)+input+output)
 sessions[step]=key
 turns.push({step,key,id:user.id,input,output})
}
assert(sessions.A1===sessions.A2&&sessions.A1===sessions.A3&&sessions.B1!==sessions.A1,'Wrong assignment after switching')
const b=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
try{
 const p=await b.newPage({viewport:{width:1620,height:960}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.name))
 p.setDefaultTimeout(16000)
 await p.goto(base+'/#events?source=ms')
 const filter=p.getByRole('combobox',{name:'按 AI 工具筛选'})
 await filter.waitFor()
 assert.equal(await filter.inputValue(),'ms')
 await filter.selectOption(source)
 await p.locator('tbody tr[data-source="'+source+'"]').first().waitFor()
 for(const turn of turns){
  const tr=p.locator('tbody tr[data-source="'+source+'"]').filter({has:p.locator('span[title="'+turn.id+'"]')})
  assert.equal(await tr.count(),1,turn.step+' missing from calls')
  const target=await tr.locator('a[href^="#dialogues?id="]').getAttribute('href')
  assert(target&&decodeURIComponent(target.split('=')[1])===turn.key,'Bad dialogue link')
  const token=tr.locator('a[href^="#usage?id="]')
  assert.equal(Number((await token.innerText()).replaceAll(',','')),totals.get(turn.key))
 }
 for(const [key,total] of totals){
  await p.goto(base+'/#usage?id='+encodeURIComponent(key))
  const table=p.locator('.token-table tbody tr[data-source="'+source+'"]')
  await table.first().waitFor()
  const values=await table.evaluateAll(list=>list.map(row=>[2,4,6].map(i=>Number(row.cells[i].innerText.replaceAll(',','')))))
  const expected=turns.filter(t=>t.key===key)
  assert.equal(values.length,expected.length,'Expected isolated test conversation')
  for(const [input,output,sum] of values){
    const at=expected.findIndex(t=>t.input===input&&t.output===output)
    assert(at>=0&&input+output===sum,'Incorrect token split')
    expected.splice(at,1)
  }
  assert.equal(values.reduce((n,r)=>n+r[2],0),total)
 }
 assert.equal(errors.length,0)
 console.log(JSON.stringify({verified:true,runId,source,unique:ids.size,turns:turns.map(({step,input,output})=>({step,input,output})),A:totals.get(sessions.A1),B:totals.get(sessions.B1),sameA:true,distinctB:true,returnedToA:true}))
}finally{await b.close()}
