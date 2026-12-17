import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID,createHash} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {createArchive} from './ms-history.mjs'
import {liveCsv} from './ms-live-csv.mjs'
import {createSync} from './ms-sync.mjs'
const stamp=Date.parse('2026-12-17T06:00:00Z')
function setup(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qy-live-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const home=path.join(root,'microsoft-history')
 const live=path.join(home,'exports','Copilot-Live.csv')
 const archive=createArchive(root,()=>value=>value.includes('sensitive')?['rule']:[])
 const session=randomUUID()
 const msg=(text,role='user',time=stamp)=>({id:createHash('sha256').update(randomUUID()).digest('hex'),session,text,role,time})
 return {archive,root,home,live,msg}
}
test('real CSV round trip keeps order, text and stable IDs, hides sensitive and disabled content',t=>{
 const {archive,home,live,msg}=setup(t)
 const rows=[msg('=start,"hello"\r\nnext'),msg("'quote",'assistant',stamp+1),msg('sensitive', 'user',stamp+2)]
 const first=archive.appendDesktop(rows,true)
 assert.equal(first.count,3)
 assert.equal(first.flagged,1)
 const contents=fs.readFileSync(live,'utf8')
 assert.match(contents,/"'=start,/)
 assert.doesNotMatch(contents,/sensitive/)
 const report=archive.list(new URLSearchParams({session:rows[0].session}))
 assert.deepEqual(report.items.map(r=>r.text),[rows[0].text,rows[1].text,null])
 assert.equal(archive.appendDesktop(rows,true).count,0)
 assert.equal(archive.appendDesktop([msg('keep-off')],false).count,1)
 for(const file of [live,path.join(home,'messages.json')])assert.doesNotMatch(fs.readFileSync(file,'utf8'),/keep-off|sensitive/)
 assert.equal(fs.readdirSync(path.join(home,'exports','pending')).length,0)
})
test('after a failed ledger write, recover CSV on restart with current rules, once only',t=>{
 const {archive,home,live,msg}=setup(t)
 const writer=liveCsv(home)
 const item={...msg('newly-sensitive'),hits:[]}
 writer.stage([item])
 assert.throws(()=>writer.drain(true,()=>[],()=>{throw Error('offline')}),/offline/)
 assert.equal(archive.importDesktop(true).count,1)
 assert.equal(archive.importDesktop(true),null)
 assert.doesNotMatch(fs.readFileSync(live,'utf8'),/newly-sensitive/)
 assert.equal(archive.list(new URLSearchParams()).items[0].text,null)
 writer.stage([{...msg('changed-consent'),hits:[]}])
 assert.equal(archive.importDesktop(false).count,1)
 assert.doesNotMatch(fs.readFileSync(live,'utf8'),/changed-consent/)
})
test('account/desktop overlap in both directions, historical and ambiguous repeats survive',t=>{
 const make=(time='06:00:00')=>Buffer.from('Conversation,Time,Author,Message\nA,2026-12-17T'+time+'Z,User,hello')
 const save=(a,b)=>a.commit(b,true,a.preview(b,true).fingerprint)
 const a=setup(t),b=setup(t),c=setup(t)
 a.archive.appendDesktop([a.msg('hello')],true)
 assert.equal(save(a.archive,make()).count,0)
 assert.equal(save(a.archive,make('07:00:00')).count,1)
 assert.equal(save(b.archive,make()).count,1)
 assert.equal(b.archive.appendDesktop([b.msg('hello')],true).count,0)
 c.archive.appendDesktop([c.msg('hello'),c.msg('hello')],true)
 assert.equal(save(c.archive,make()).count,1)
})
test('fast account mode backs off on throttling, manual retry recovers and stop cancels timer',async t=>{
 let attempts=0
 const sync=createSync({},async()=>{
   const page=Object.assign(new EventEmitter(),{isClosed:()=>false,url:()=> 'https://login.live.com/',
     goto:async()=>++attempts===1?{status:()=>429,headerValue:async()=>'90'}:{status:()=>200}})
   return {page,browser:new EventEmitter(),close:async()=>page.emit('close')}
 })
 t.after(()=>sync.stop())
 await sync.start({interval:15,target:'chat'})
 const until=async phase=>{
  for(let i=0;i<80&&sync.report().phase!==phase;i++)await new Promise(r=>setTimeout(r,20))
  assert.equal(sync.report().phase,phase)
 }
 await until('retrying')
 assert(sync.report().next-Date.now()>88000)
 sync.now()
 await until('login')
 assert.equal(attempts,2)
 await sync.stop()
 assert.equal(sync.report().next,null)
})
