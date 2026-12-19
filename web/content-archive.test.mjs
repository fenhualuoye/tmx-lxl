import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createArchive} from './ms-history.mjs'
import {protect,csvTurns} from './content-archive.mjs'

function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qy-masked-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const archive=createArchive(dir)
 const session=randomUUID()
 const msg=(role,text)=>({session,id:createHash('sha256').update(randomUUID()).digest('hex'),role,text,time:Date.now()})
 return {dir,archive,msg,home:path.join(dir,'microsoft-history')}
}
const worker=!!process.env.QY_CONTENT_WORKER
test('desktop drops a pending half when the analysis mode changes',{skip:!worker},t=>{
 const {archive,dir,home,msg}=setup(t)
 archive.appendDesktop([msg('user','pending before change')],true)
 fs.writeFileSync(path.join(dir,'audit-mode.json'),'{"mode":"light"}')
 archive.appendDesktop([msg('assistant','answer after change')],true)
 const rows=JSON.parse(fs.readFileSync(path.join(home,'messages.json'),'utf8'))
 assert.equal(rows.length,1)
 assert.equal(rows[0].text,null)
})
test('failed enhanced analysis never retains a body and a repeated import skips the worker',{skip:!worker},t=>{
 const {archive,dir,home}=setup(t)
 const file=path.join(dir,'audit-mode.json')
 const batch=q=>Buffer.from('Conversation,Time,Author,Message\nA,2026-12-18T12:00:00Z,User,'+q)
 const bytes=batch('original')
 archive.commit(bytes,true,archive.preview(bytes,true).fingerprint)
 fs.writeFileSync(file,'{"mode":"standard"}')
 const repeat=archive.preview(bytes,true)
 assert.equal(repeat.duplicates,1)
 assert.equal(repeat.redacted,0)
 const incoming=batch('never store this')
 const proof=archive.preview(incoming,true)
 assert.equal(proof.savedText,0)
 archive.commit(incoming,true,proof.fingerprint)
 const ledger=fs.readFileSync(path.join(home,'messages.json'),'utf8')
 assert.doesNotMatch(ledger,/never store this/)
 assert.match(ledger,/内容检测未完成/)
 assert.equal(archive.list(new URLSearchParams()).items.find(r=>!r.hits.length).text,'original')
})
test('an overlapping CSV masks the old half on commit and never unmasks it on a shorter replay',{skip:!worker},t=>{
 const {archive,home}=setup(t)
 const head='Conversation,Time,Author,Message\n'
 const q='A,2026-12-18T12:00:00Z,User,请核对合同\n'
 const a='A,2026-12-18T12:00:04Z,Copilot,350万元\n'
 const bytes=Buffer.from(head+q+a)
 const read=()=>JSON.parse(fs.readFileSync(path.join(home,'messages.json'),'utf8'))
 for(const line of [a,q]){
   const single=Buffer.from(head+line)
   archive.commit(single,true,archive.preview(single,true).fingerprint)
 }
 const preview=archive.preview(bytes,true)
 assert.equal(preview.count,0)
 assert.equal(preview.redacted,2)
 assert.equal(preview.duplicates,0)
 assert(read().every(row=>row.text))
 archive.commit(bytes,true,preview.fingerprint)
 assert.equal(archive.preview(bytes,true).redacted,0)
 const shorter=Buffer.from(head+q)
 archive.commit(shorter,true,archive.preview(shorter,true).fingerprint)
 const rows=read()
 assert.equal(rows.length,2)
 assert.equal(rows[0].turn,rows[1].turn)
 assert(rows.every(row=>row.text===null&&row.hits.includes('商业机密·业务金额')))
})
test('missing worker fails closed without returning text',t=>{
 const {dir}=setup(t)
 const prev=process.env.QY_CONTENT_WORKER
 try{
   process.env.QY_CONTENT_WORKER=path.join(dir,'absent.exe')
   const safe=protect([{text:'never save',role:'user'}],dir,true)
   assert.equal(safe[0].text,null)
   assert.deepEqual(safe[0].hits,['内容检测未完成'])
 }finally{
   if(prev)process.env.QY_CONTENT_WORKER=prev
   else delete process.env.QY_CONTENT_WORKER
 }
})
test('ambiguous or distant exports stay separate',()=>{
 const rows=[{id:'1',session:'x',role:'user',time:1},{id:'2',session:'x',role:'assistant',time:1},
   {id:'3',session:'y',role:'user',time:3},{id:'4',session:'y',role:'assistant',time:500000}]
 assert.equal(new Set(csvTurns(rows).map(x=>x.turn)).size,4)
})
test('desktop stream never stages a cleartext half and masks aliases before CSV and ledger',{skip:!worker},t=>{
 const {archive,home,msg}=setup(t)
 const q=msg('user','请联系张小明，手机13800000000')
 assert.equal(archive.appendDesktop([q],true),null)
 assert(!fs.existsSync(home))
 assert.equal(archive.appendDesktop([msg('assistant','小明明天出席')],true).count,2)
 for(const file of ['messages.json','exports/Copilot-Live.csv']){
   const s=fs.readFileSync(path.join(home,file),'utf8')
   assert.doesNotMatch(s,/小明|13800000000/)
   assert.match(s,/明天出席/)
   assert.match(s,/姓名已隐藏/)
 }
 const rows=archive.list(new URLSearchParams()).items
 assert.equal(rows[0].turn,rows[1].turn)
 assert.equal(rows[0].turn.length,64)
 archive.appendDesktop([msg('user','不得外传的虚构文档')],true)
 archive.resetPending()
 archive.appendDesktop([msg('assistant','not linked')],true)
 assert.doesNotMatch(fs.readFileSync(path.join(home,'messages.json'),'utf8'),/不得外传|not linked/)
})
test('CSV pairs before first write and keeps harmless public data; opt-out stores no text',{skip:!worker},t=>{
 const {archive,home}=setup(t)
 const bytes=Buffer.from('Conversation,Time,Author,Message\nA,2026-12-18T12:00:00Z,User,请核对合同\nA,2026-12-18T12:00:04Z,Copilot,350万元\nB,2026-12-18T12:00:05Z,User,分析2025年公开财报\n')
 const p=archive.preview(bytes,true)
 assert.equal(p.flagged,2)
 assert.equal(p.savedText,1)
 archive.commit(bytes,true,p.fingerprint)
 const file=path.join(home,'messages.json')
 const s=fs.readFileSync(file,'utf8')
 assert.doesNotMatch(s,/核对合同|350万/)
 assert.match(s,/2025年公开财报/)
 const off=Buffer.from('Conversation,Time,Author,Message\nZ,2026-12-18T13:00:00Z,User,NO-BODY')
 archive.commit(off,false,archive.preview(off,false).fingerprint)
 assert.doesNotMatch(fs.readFileSync(file,'utf8'),/NO-BODY/)
})
