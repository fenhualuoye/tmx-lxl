import test from 'node:test'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createArchive} from './ms-history.mjs'
import {createCapture,desktopFeed,desktopServer} from './ms-uia.mjs'
import {dialogueLog} from './dialogues.mjs'

const input=text=>({text,role:'user'})
const output=text=>({text,role:'assistant'})
const ready=messages=>({state:'ready',window:'one',messages})
test('baseline, streaming, sensitive output, conversation search and repeated snapshots',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'qy-uia-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const classify=()=>s=>s.includes('private-example')?['测试规则']:[]
  const log=dialogueLog(dir,classify)
  const archive=createArchive(dir,classify)
  const feed=desktopFeed()
  const old=[input('previous'),output('previous-answer')]
  const submit=[...old,input('new question')]
  const pair=[...submit,output('private-example')]
  const accept=(rows,streaming=false)=>feed.observe({...ready(rows),generating:streaming},r=>archive.appendDesktop(r,true))
  accept(old)
  accept(old)
  accept(submit)
  accept([...submit,output('partial')],true)
  accept(pair)
  assert.equal(accept(pair).count,2)
  accept(pair)
  const entry=log.list({source:'microsoft-copilot-uia',q:'new question'},[],[]).groups
  assert.equal(entry.length,1)
  assert.equal(entry[0].messages,2)
  assert.equal(entry[0].marked,1)
  assert.doesNotMatch(readFileSync(path.join(dir,'microsoft-history','messages.json'),'utf8'),/previous|partial|private-example/)
  accept(old)
  accept(old)
  assert.equal(archive.list(new URLSearchParams()).total,2)
})
test('sliding 8-article window keeps the new turn, handles identical later turns and ignores navigation',()=>{
  const feed=desktopFeed(),saved=[]
  const accept=rows=>feed.observe(ready(rows),batch=>saved.push(...batch))
  let rows=['one','two','three','four'].flatMap(s=>[input(s),output('answer '+s)])
  accept(rows)
  for(let i=0;i<2;i++){
    rows=[...rows.slice(2),input('again'),output('ok')]
    accept(rows);accept(rows);accept(rows)
  }
  assert.deepEqual(saved.map(m=>m.text),['again','ok','again','ok'])
  assert.equal(new Set(saved.map(m=>m.id)).size,4)
  assert.equal(new Set(saved.map(m=>m.session)).size,1)
  const other=[input('different chat'),output('older reply')]
  accept(other);accept(other)
  assert.equal(saved.length,4)
})
test('a preceding question stays outside consent, later answer attaches after a slow turn',()=>{
  const feed=desktopFeed(),saved=[]
  const accept=rows=>feed.observe(ready(rows),batch=>saved.push(...batch))
  const history=[input('past')]
  accept(history)
  history.push(output('past reply'))
  accept(history);accept(history)
  history.push(input('new'))
  accept(history);accept(history)
  history.push(output('new reply'))
  accept(history);accept(history)
  assert.deepEqual(saved.map(row=>row.text),['new','new reply'])
  assert.equal(saved[0].session,saved[1].session)
})
test('stop cancels an in-flight read before any write and restart establishes a new baseline',async()=>{
  let resolve
  let count=0
  const capture=createCapture({prepare:async()=>{},read:()=>new Promise(r=>resolve=r),archive:{appendDesktop(){count++}}})
  capture.start(true)
  await new Promise(resolve=>setImmediate(resolve))
  capture.stop()
  resolve(ready([input('old')]))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(capture.status().phase,'off')
  assert.equal(count,0)
})
test('consent is explicit, cross-origin commands fail and status cannot disclose messages',async t=>{
  const c=createCapture({prepare:async()=>{},read:async()=>ready([input('private-example')])})
  const s=desktopServer(c)
  await new Promise(r=>s.listen(0,'127.0.0.1',r))
  t.after(()=>s.close())
  const request=(route,origin='http://127.0.0.1:17862',method='POST')=>fetch('http://127.0.0.1:'+s.address().port+route,{method,headers:{Origin:origin,'X-Audit-Action':'local'}})
  assert.equal((await request('/start?keep=yes','https://example.org')).status,403)
  assert.equal((await request('/start')).status,404)
  assert.equal(c.status().active,false)
  assert.equal((await request('/start?keep=no')).status,200)
  assert.equal((await request('/start?keep=yes')).status,409)
  assert.doesNotMatch(await (await request('/status',undefined,'GET')).text(),/private-example/)
  assert.equal((await (await request('/stop')).json()).active,false)
})
test('a brief missing editor, empty view or partial tree does not swallow the next pair',()=>{
 for(const transient of [{state:'unavailable'},{state:'noChat'},ready([]),ready([input('partial history')])]){
   const feed=desktopFeed(),saved=[]
   let at=10000
   const poll=sample=>feed.observe(sample,batch=>saved.push(...batch),at+=1800)
   const rows=['a','b','c','d'].flatMap(x=>[input('repeat'),output(x)])
   poll(ready(rows))
   const one=[...rows.slice(2),input('repeat'),output('e')]
   poll(ready(one));poll(ready(one))
   poll(transient)
   const next=[...one.slice(2),input('repeat'),output('f')]
   poll(ready(next));poll(ready(next));poll(ready(next))
   assert.deepEqual(saved.map(m=>m.text),['repeat','e','repeat','f'])
   assert.equal(new Set(saved.map(m=>m.session)).size,1)
 }
})
test('stable history and window changes are baselines, never new messages',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(s,at)=>feed.observe(s,batch=>saved.push(...batch),at)
 const a=ready([input('a'),output('a1')])
 const b=ready([input('b'),output('b1')])
 poll(a,1);poll(b,2);poll(b,3);poll(b,4)
 poll({state:'noChat'},10)
 const after=ready([...b.messages,input('c'),output('c1')])
 poll(after,30000);poll(after,31000)
 const switched={...ready([...after.messages,input('d'),output('d1')]),window:'two'}
 poll(switched,32000);poll(switched,34000)
 assert.equal(saved.length,0)
})
test('loading blanks cannot replay a historical pair, a live submission establishes a new chat',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(m,at,generating=false)=>feed.observe({...ready(m),generating},batch=>saved.push(...batch),at)
 const first=[input('history'),output('history reply')]
 const second=[input('other history'),output('unrelated reply')]
 poll(first,1)
 poll([],1000);poll([],3100)
 poll(second,5000);poll(second,7000);poll(second,9000)
 poll([],10000);poll([],11500)
 poll(first,12500);poll(first,14000)
 assert.equal(saved.length,0)
 poll([],15000);poll([],17000)
 const next=[input('new'),output('new reply')]
 poll([next[0]],19000,true)
 poll(next,21000);poll(next,23000);poll(next,25000)
 assert.deepEqual(saved.map(m=>m.text),['new','new reply'])
})
test('A-B-A keeps separate sessions, including the first added pair after a single history read',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(messages,n=1)=>{for(let i=0;i<n;i++)feed.observe(ready(messages),batch=>saved.push(...batch))}
 const pair=s=>[input(s),output(s+' reply')]
 const a=pair('history A'),b=pair('history B')
 const a1=[...a,...pair('first A')],b1=[...b,...pair('first B')]
 poll(a);poll(a1,2)
 poll(b);poll(b1,2)
 const a2=[...a1,...pair('back to A')]
 poll([]);poll(a2,3)
 poll(b1,2);poll(a2,2)
 const b2=[...b1,...pair('back to B')]
 poll(b2,2)
 assert.deepEqual(saved.map(m=>m.text),['first A','first B','back to A','back to B'].flatMap(s=>[s,s+' reply']))
 assert.notEqual(saved[0].session,saved[2].session)
 assert.equal(saved[0].session,saved[4].session)
 assert.equal(saved[2].session,saved[6].session)
 assert.equal(new Set(saved.map(m=>m.id)).size,8)
})
test('an unfamiliar populated chat already generating admits only its new question and final reply',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(messages,generating=false)=>feed.observe({...ready(messages),generating},batch=>saved.push(...batch))
 poll([input('previous'),output('answer')])
 const history=[input('past'),output('old reply'),input('other'),output('earlier')]
 const live=[...history,input('new question')]
 poll([...live,output('streaming')],true)
 poll([...live,output('still changing')],true)
 const final=[...live,output('final')]
 poll(final);poll(final)
 assert.deepEqual(saved.map(m=>m.text),['new question','final'])
})
test('previous consent and one-message partial histories do not replay after a switch',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=messages=>feed.observe(ready(messages),batch=>saved.push(...batch))
 const a=[input('q'),output('a'),input('q2'),output('a2')]
 const b=[input('q3'),output('a3')]
 poll(a);poll(b);poll(b)
 poll(a.slice(0,1));poll(a.slice(0,1))
 poll(a.slice(0,2));poll(a.slice(0,2))
 poll(a);poll(a)
 feed.clear()
 const extra=[...a,input('before next consent'),output('before consent reply')]
 poll(extra);poll(extra)
 assert.equal(saved.length,0)
})
test('streaming a new thread captures a stable question before a changing answer and never stores partials',()=>{
 const feed=desktopFeed(),saved=[]
 let t=0
 const poll=(rows,gen)=>feed.observe({...ready(rows),generating:gen},batch=>saved.push(...batch),t+=2000)
 poll([input('old'),output('old result')],false)
 poll([input('sent'),output('draft')],true)
 poll([input('sent'),output('draft changes')],true)
 assert.deepEqual(saved.map(x=>x.text),['sent'])
 poll([input('sent')],true)
 poll([input('sent'),output('final')],false)
 poll([input('sent'),output('final')],false)
 assert.deepEqual(saved.map(x=>x.text),['sent','final'])
 assert.equal(saved[0].session,saved[1].session)
})
test('consent during an existing stream never retroactively admits the question or its answer',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(rows,gen)=>feed.observe({...ready(rows),generating:gen},batch=>saved.push(...batch))
 poll([input('before consent')],true)
 poll([input('before consent'),output('draft')],true)
 poll([input('before consent'),output('done')],false)
 poll([input('before consent'),output('done')],false)
 assert.equal(saved.length,0)
})
test('the live 8-message sliding window can lose a leading row while waiting for an answer',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(messages,generating)=>feed.observe({...ready(messages),generating},batch=>saved.push(...batch))
 const old=['a','b','c','d'].flatMap(s=>[input('repeat'),output(s)])
 poll(old,false)
 const question=[...old.slice(1),input('repeat')]
 poll(question,true);poll(question,true)
 const next=[...question.slice(1),output('new')]
 poll(next,true);poll(next,false);poll(next,false);poll(next,false)
 assert.deepEqual(saved.map(r=>r.text),['repeat','new'])
})
test('three brand-new chats can finish in a different order after switching windows within the same app',()=>{
 const feed=desktopFeed(),out=[]
 const view=(messages,generating=false)=>{
   for(let n=0;n<2;n++)feed.observe({...ready(messages),generating},batch=>out.push(...batch))
 }
 view([])
 for(const question of ['A','B','C'])view([input(question)],true)
 for(const question of ['A','C','B']){
   view([])
   view([input(question),output('draft')],true)
   view([input(question),output('reply '+question)])
 }
 assert.equal(out.length,6)
 assert.equal(new Set(out.map(m=>m.id)).size,6)
 for(const q of ['A','B','C']){
   const pair=out.filter(m=>m.session===out.find(x=>x.text===q).session)
   assert.deepEqual(pair.map(m=>m.text),[q,'reply '+q])
 }
})
test('a lone historical question cannot authorize collection of a past reply',()=>{
 const feed=desktopFeed(),out=[]
 const view=messages=>feed.observe(ready(messages),batch=>out.push(...batch))
 view([input('already asked')])
 view([input('other'),output('different')])
 for(let i=0;i<3;i++)view([input('already asked'),output('past reply')])
 assert.equal(out.length,0)
})
test('a late response after A-B-A stays attached to the original submitted question',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=(messages,generating=false)=>feed.observe({...ready(messages),generating},batch=>saved.push(...batch))
 const a=[input('old A'),output('reply A')]
 const b=[input('old B'),output('reply B')]
 poll(a)
 const sent=[...a,input('sent on A')]
 poll(sent,true);poll(sent,true)
 poll(b);poll(b);poll([]);poll([])
 poll([...sent,output('answer in progress')],true)
 const done=[...sent,output('completed answer')]
 poll(done);poll(done);poll(b);poll(done);poll(done)
 assert.deepEqual(saved.map(m=>m.text),['sent on A','completed answer'])
 assert.equal(saved[0].session,saved[1].session)
})
test('switching between two full sliding views captures only each new tail after a blank',()=>{
 const feed=desktopFeed(),saved=[]
 const poll=messages=>feed.observe(ready(messages),batch=>saved.push(...batch))
 const full=label=>['a','b','c','d'].flatMap(x=>[input('same prompt'),output(label+x)])
 const a=full('one'),b=full('two')
 poll(a);poll(b);poll(b);poll([]);poll([])
 const first=[...a.slice(2),input('same prompt'),output('one new')]
 poll(first);poll(first)
 const next=[...b.slice(2),input('same prompt'),output('two new')]
 poll(next);poll(next);poll(first);poll(first)
 assert.deepEqual(saved.map(m=>m.text),['same prompt','one new','same prompt','two new'])
 assert.notEqual(saved[0].session,saved[2].session)
})
test('a running-service handoff can reconnect pending first turns without guessing between duplicates',()=>{
 const make=(text,session)=>({session,keys:[createHash('sha256').update('user\n'+text).digest('hex')],waiting:true,offset:0})
 const checkpoint={at:1000,window:'one',recent:[make('pending','A'),make('same','B'),make('same','C')]}
 const issue=(source,question)=>{
   const feed=desktopFeed(source),out=[]
   const current=ready([input(question),output('done')])
   for(let n=0;n<4;n++)feed.observe(current,batch=>out.push(...batch),2000+200*n)
   return out.map(m=>[m.session,m.text])
 }
 assert.deepEqual(issue(checkpoint,'pending'),[['A','done']])
 assert.deepEqual(issue(checkpoint,'same'),[])
 assert.deepEqual(issue({...checkpoint,window:'other'},'pending'),[])
 assert.deepEqual(issue({...checkpoint,at:-100000},'pending'),[])
 assert.deepEqual(issue(null,'pending'),[])
})
test('the desktop document identifier pairs answer-only views after switching even with identical questions',()=>{
 const feed=desktopFeed(),out=[]
 const visit=(thread,messages,generating=false,n=2)=>{
   for(let i=0;i<n;i++)feed.observe({...ready(messages),thread:thread.repeat(64),generating},batch=>out.push(...batch))
 }
 visit('a',[])
 visit('a',[input('same')],true)
 visit('b',[input('same')],true)
 visit('c',[output('unrelated historical answer')])
 visit('a',[output('draft')],true)
 visit('b',[output('second')])
 visit('a',[output('first')])
 visit('a',[output('first')])
 visit('b',[output('second')])
 assert.deepEqual(out.map(m=>m.text),['same','same','second','first'])
 assert.notEqual(out[0].session,out[1].session)
 assert.equal(out[0].session,out[3].session)
 assert.equal(out[1].session,out[2].session)
})
test('a changed document cannot confirm another thread’s pending snapshot or replay an existing answer',()=>{
 const feed=desktopFeed(),out=[]
 const visit=(thread,messages,generating=false)=>feed.observe({...ready(messages),thread:thread.repeat(64),generating},batch=>out.push(...batch))
 visit('a',[input('before'),output('old')])
 visit('a',[input('before'),output('old'),input('new')],true)
 visit('b',[input('before'),output('old'),input('new')],true)
 assert.equal(out.length,0)
 visit('b',[input('before'),output('old'),input('new')],true)
 visit('b',[output('old')]);visit('b',[output('old')])
 visit('a',[output('unrelated')]);visit('a',[output('unrelated')])
 assert.deepEqual(out.map(m=>m.text),['new'])
})
test('a verified restart continues only the observed session and only its new tail',()=>{
 const old=[input('history'),output('reply')]
 const current=ready([...old,input('next'),output('now')])
 const point={at:1000,session:'known',window:'one',offset:6,waiting:false,
 keys:old.map(m=>createHash('sha256').update(m.role+'\n'+m.text).digest('hex'))}
 for(const [source,expected] of [[point,2],[{...point,window:'other'},0],[{...point,at:-100000},0],[{...point,keys:point.keys.slice().reverse()},0]]){
   const feed=desktopFeed(source),saved=[]
   for(let i=0;i<4;i++)feed.observe(current,batch=>saved.push(...batch),2000+i*2000)
   assert.equal(saved.length,expected)
   if(expected)assert.deepEqual(saved.map(x=>[x.session,x.text]),[['known','next'],['known','now']])
 }
})
