import {test} from 'node:test'
import {EventEmitter} from 'node:events'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {createArchive,archiveServer} from './ms-history.mjs'
const bytes=Buffer.from('Conversation,Time,Author,Message\r\nT,2026-12-16T09:02:03Z,User,confidential\r\nT,2026-12-16T09:02:04Z,Copilot,plain reply\r\nT,2026-12-16T09:02:04Z,Copilot,plain reply')
function dir(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qy-csv-check-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 return root
}
const filter=()=>text=>text.includes('confidential')?['演示词']:[]

test('local endpoint requires preview, rejects foreign origins and changed choices, retains no text by default',async t=>{
 const folder=dir(t)
 const server=archiveServer(folder,filter)
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 t.after(()=>server.close())
 const origin='http://127.0.0.1:17862'
 const url='http://127.0.0.1:'+server.address().port
 const headers={Origin:origin,'X-Audit-Action':'local','Content-Type':'text/csv'}
 const post=(route,h={})=>fetch(url+route,{method:'POST',headers:{...headers,...h},body:bytes})
 assert.equal((await post('/preview',{Origin:'http://localhost:8080'})).status,403)
 const p=await (await post('/preview')).json()
 assert.equal(p.count,2)
 assert.equal(p.duplicates,1)
 assert.equal(p.flagged,1)
 assert.equal(p.savedText,0)
 assert(!JSON.stringify(p).includes('confidential'))
 assert.equal((await post('/commit',{'X-Preview':p.fingerprint,'X-Keep-Text':'yes'})).status,409)
 assert.equal(fs.readdirSync(folder).length,0)
 const consent={'X-Preview':p.fingerprint}
 assert.equal((await post('/commit',consent)).status,200)
 assert.equal((await post('/commit',consent)).status,409)
 const history=await (await fetch(url+'/messages?hits=1',{headers})).json()
 assert.equal(history.total,1)
 assert.equal(history.summary.count,2)
 assert.equal((await (await post('/preview')).json()).count,0)
 const saved=fs.readFileSync(path.join(folder,'microsoft-history','messages.json'),'utf8')
 assert(!saved.includes('confidential')&&!saved.includes('plain reply'))
})
test('optional text, changing rules and restart',t=>{
 const folder=dir(t)
 const db=createArchive(folder,filter)
 const p=db.preview(bytes,true)
 assert.equal(p.savedText,1)
 db.commit(bytes,true,p.fingerprint)
 const reopened=createArchive(folder,filter)
 assert.equal(reopened.preview(bytes).count,0)
 const items=reopened.list(new URLSearchParams()).items
 assert.equal(items.find(r=>r.hits.length).text,null)
 assert.equal(items.find(r=>!r.hits.length).text,'plain reply')
 const stricter=createArchive(folder,()=>()=>['规则更新'])
 assert(stricter.list(new URLSearchParams()).items.every(row=>row.text===null))
})
test('invalid CSV never writes or includes text from a row in the error',t=>{
 const folder=dir(t)
 const db=createArchive(folder,filter)
 assert.throws(()=>db.preview(Buffer.from('bad,fields\nconfidential,unknown')),e=>e.status===422&&!e.message.includes('confidential'))
 assert.equal(fs.readdirSync(folder).length,0)
})

test('restore existing metadata once, do not restore blocked messages or invent replies',t=>{
 const folder=dir(t)
 const archive=createArchive(folder,filter)
 const original=archive.preview(bytes,false)
 archive.commit(bytes,false,original.fingerprint)
 const restore=archive.preview(bytes,true)
 assert.equal(restore.count,0)
 assert.equal(restore.restored,1)
 assert.equal(restore.savedText,1)
 archive.commit(bytes,true,restore.fingerprint)
 assert.equal(archive.preview(bytes,true).restored,0)
 const records=archive.list(new URLSearchParams())
 assert.equal(records.total,2)
 assert.equal(records.items.find(row=>row.role==='user').text,null)
 assert.equal(records.items.find(row=>row.role==='assistant').text,'plain reply')
 const group=records.items[0].session
 assert.deepEqual(archive.list(new URLSearchParams({session:group})).items.map(r=>r.role),['user','assistant'])
})

test('sync API requires explicit background consent and stops when the login window closes',async t=>{
 const calls=[]
 let page
 const server=archiveServer(dir(t),filter,async options=>{
   calls.push(options)
   page=Object.assign(new EventEmitter(),{isClosed:()=>false,goto:async()=>{},url:()=>'https://login.live.com/'})
   const browser=Object.assign(new EventEmitter(),{close:async()=>{}})
   return {browser,page,headless:false}
 })
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 t.after(()=>server.close())
 const request=(path,method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/sync'+path,
   {method,headers:{Origin:'http://127.0.0.1:17862','X-Audit-Action':'local'}})
 const start='/start?seconds=60&keep=yes'
 for(const invalid of ['','true','yes&background=no'])assert.equal((await request(start+'&background='+invalid)).status,400)
 assert.equal(calls.length,0)
 assert.equal((await (await request(start)).json()).background,false)
 await request('/stop')
 const explicit=await (await request(start+'&background=yes')).json()
 assert.equal(explicit.background,true)
 assert.equal(explicit.headless,false)
 await request(start+'&background=yes')
 assert.deepEqual(calls.map(x=>x.background),[false,true])
 page.emit('close')
 const stopped=await (await request('','GET')).json()
 assert.equal(stopped.active,false)
 assert.match(stopped.message,/关闭/)
 assert.equal(stopped.next,null)
})
