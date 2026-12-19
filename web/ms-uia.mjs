import {createHash,randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {createArchive} from './ms-history.mjs'
import {prepareReader,readCopilot} from './ms-reader.mjs'

const digest=value=>createHash('sha256').update(value).digest('hex')
const origin='http://127.0.0.1:17862'
const source='microsoft-copilot-uia'
export function desktopFeed(resume=null){
  // The editor window is shared by all chats. Keep only committed fingerprints
  // and positions in memory, scoped to one consent period and one window.
  const recent=new Map()
  const grace=12000
  let window,active=null,pending=null,interrupted=null
  function clear(){
    resume=null
    recent.clear()
    window=active=pending=interrupted=null
  }
  function select(chat){
    if(active!==chat)pending=null
    active=chat
    recent.delete(chat.session)
    recent.set(chat.session,chat)
    if(recent.size>32)recent.delete(recent.keys().next().value)
  }
  function baseline(keys,thread){
    const prior=thread&&[...recent.values()].find(item=>item.thread===thread)
    if(prior){
      // Visiting a historical fragment must not discard an outstanding question.
      if(prior.waiting){pending=null;return null}
      select(prior)
      prior.offset+=prior.keys.length
      prior.keys=keys
    }else select({session:randomUUID(),keys,offset:0,waiting:false,thread})
    return null
  }
  function match(keys,rows,thread){
    // Match the end of a known chat to the start of the virtualized view.
    // Never decide between different chats using recency or a shared greeting.
    let best=0,chat=null
    for(const item of recent.values()){
      if(thread&&item.thread&&thread!==item.thread)continue
      const previous=item.keys
      // A new thread can vanish with just its submitted question on screen.
      // Reattach a completed answer only to a unique outstanding question.
      const firstReply=item.waiting&&previous.length===1&&keys.length>=2&&rows[1].role==='assistant'
      const minimum=firstReply||item===active&&(item.waiting||previous.length===1)?1:2
      for(let n=Math.min(previous.length,keys.length);n>=Math.max(best,minimum);n--){
        if(!previous.slice(-n).every((key,i)=>key===keys[i]))continue
        chat=n===best?null:item
        best=n
        break
      }
    }
    return {chat,start:best}
  }
  function observe(snapshot,save,at=Date.now()){
    if(snapshot.state!=='ready'){
      pending=null
      if(snapshot.state==='noChat'||snapshot.state==='unavailable'){
        interrupted??=at
        if(at-interrupted>grace)clear()
      }else clear()
      return null
    }
    let rows=snapshot.messages
    if(!Array.isArray(rows)||rows.some(m=>!['user','assistant'].includes(m.role)||typeof m.text!=='string'||!m.text.trim()))throw Error('invalid')
    let keys=rows.map(m=>digest(m.role+'\n'+m.text))
    const thread=/^[a-f0-9]{64}$/.test(snapshot.thread)?snapshot.thread:null
    // A controlled hot restart may carry a one-use, fingerprint-only checkpoint.
    // Normal start/consent never imports the contents of an already open chat.
    if(resume){
      const point=resume
      resume=null
      if(Array.isArray(point.recent)&&point.window===snapshot.window&&at>=point.at&&at-point.at<=60000){
        for(const entry of point.recent.slice(-32)){
          if(!entry.keys.length||entry.keys.some(k=>!/^[a-f0-9]{64}$/.test(k)))continue
          select({...entry})
        }
        window=point.window
        // A fresh view is neutral. Never choose a conversation by its recency.
        active=null
        if(recent.size)active={session:null,keys:[],offset:0,waiting:false}
      }else if(point.window===snapshot.window&&at>=point.at&&at-point.at<=60000&&
        Array.isArray(point.keys)&&point.keys.length>=2&&point.keys.every((key,i)=>keys[i]===key)){
        select({session:point.session,keys:point.keys,offset:point.offset,waiting:point.waiting})
        window=point.window
      }
    }
    const lastUser=rows.findLastIndex(m=>m.role==='user')
    if(!active||snapshot.window!==window||(interrupted!==null&&at-interrupted>grace)){
      clear()
      window=snapshot.window
      return baseline(snapshot.generating?keys.slice(0,lastUser+1):keys,thread)
    }
    interrupted=null
    if(!keys.length){pending=null;return null}
    const known=thread&&[...recent.values()].find(item=>item.thread===thread)
    const {chat,start:anchor}=match(keys,rows,thread)
    // A virtualized document can show only a completed answer after switching.
    // Do not infer its owner from the last focused window.
    if(known&&!chat&&!anchor&&rows.length===1&&rows[0].role==='assistant'){
      if(!known.waiting||snapshot.generating||known.keys.includes(keys[0])){pending=null;return null}
      select(known)
      const signature=digest('reply/'+known.session+'/'+keys[0])
      if(pending?.signature!==signature){pending={signature,at};return null}
      const pos=known.offset+known.keys.length
      const id=digest(source+'/'+known.session+'/'+pos+'/'+keys[0])
      const stats=save([{id,session:known.session,role:'assistant',time:pending.at,text:rows[0].text}])
      known.keys.push(keys[0])
      known.waiting=false
      pending=null
      return stats
    }
    let start=anchor
    if(chat){
      if(thread&&!chat.thread)chat.thread=thread
      select(chat)
    }
    else{
      if(anchor){pending=null;return null}
      // Reopening a shorter fragment of a previous conversation is navigation.
      // Do not let it become a second baseline that could replay its old tail.
      if([...recent.values()].some(item=>(!thread||!item.thread||item.thread===thread)&&item.keys.length>=keys.length&&
         item.keys.join('/').includes(keys.join('/')))){
        pending=null
        return null
      }
      // The UI can expose no articles while loading a different history.
      // A completed pair, even after repeated blanks, is not a submission.
      // A live generation anchors only its last question, never earlier rows.
      if(pending?.live&&pending.thread===thread&&pending.question===keys[lastUser]&&
         pending.prefix===keys.slice(0,lastUser).join('/')){
        start=lastUser
      }else if(snapshot.generating&&lastUser>=0){
        start=lastUser
        baseline(keys.slice(0,start),thread)
      }else return baseline(keys,thread)
    }
    if(snapshot.generating){
      if(lastUser<start){pending=null;return null}
      rows=rows.slice(0,lastUser+1)
      keys=keys.slice(0,lastUser+1)
    }
    if(keys.length===start){pending=null;return null}
    const signature=digest((thread||'')+'/'+(snapshot.generating?'submitted/':'complete/')+keys.join('/'))
    if(pending?.signature!==signature){
      pending={signature,at,thread,live:snapshot.generating||pending?.live&&pending.question===keys[lastUser],
        question:keys[lastUser],prefix:keys.slice(0,lastUser).join('/')}
      return null
    }
    const {session,offset,waiting}=active
    const evicted=active.keys.length-start
    // Never save a reply to a question that predates consent.
    let index=start
    if(!waiting)while(index<rows.length&&rows[index].role!=='user')index++
    const batch=rows.slice(index).map((row,i)=>({
      id:digest(source+'/'+session+'/'+(offset+evicted+index+i)+'/'+keys[index+i]),
      session,role:row.role,time:pending.at+i,text:row.text
    }))
    const stats=batch.length?save(batch):null
    if(batch.length)active.waiting=batch.at(-1).role==='user'
    active.offset+=evicted
    active.keys=keys
    pending=null
    return stats
  }
  return {observe,clear}
}

export function createCapture({archive=createArchive(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')),read=readCopilot,prepare=prepareReader,delay=650,resume=null}={}){
  let job=null
  let state={active:false,phase:'off',keep:false,checked:null,last:null,count:0,flagged:0}
  const status=()=>({...state})
  function stop(){
    if(job){
      const previous=job
      job=null
      clearTimeout(previous.timer)
      previous.abort.abort()
      previous.feed.clear()
      archive.resetPending?.()
      state={...state,active:false,phase:'off',keep:false}
    }
    return status()
  }
  function recorded(stats){
    if(!stats)return
    state.count+=stats.count
    state.flagged+=stats.flagged
    state.last=Date.now()
    state.exportedAt=stats.exportedAt||state.last
    state.batches+=stats.batches||1
    state.snapshotLocked=!!stats.snapshotLocked
  }
  async function poll(s){
    if(job!==s)return
    try{
      if(s.recover){
        recorded(archive.importDesktop?.(state.keep))
        s.recover=false
      }
      if(!s.prepared){await prepare();s.prepared=true}
      if(job!==s)return
      const data=await read(s.abort.signal)
      if(job!==s)return
      state.checked=Date.now()
      state.phase=data.state==='ready'&&data.generating?'generating':data.state
      recorded(s.feed.observe(data,rows=>archive.appendDesktop(rows,state.keep)))
    }catch{
      if(job===s){s.recover=true;state.phase='error'}
    }finally{
      if(job===s){
        s.timer=setTimeout(()=>void poll(s),state.phase==='error'?6000:delay)
        s.timer.unref()
      }
    }
  }
  function start(keep){
    if(job)return status()
    if(typeof keep!=='boolean')throw Error('consent')
    const carry=keep&&resume?.keep===true?resume:null
    job={abort:new AbortController(),feed:desktopFeed(carry),prepared:false,recover:true}
    resume=null
    state={active:true,phase:'starting',keep,checked:null,last:null,count:0,flagged:0,exportedAt:null,batches:0,snapshotLocked:false}
    if(carry?.previous)for(const k of ['count','flagged','last','exportedAt','batches'])state[k]=carry.previous[k]??state[k]
    void poll(job)
    return status()
  }
  return {start,stop,status}
}

export function desktopServer(capture=createCapture()){
  const service=createServer({requestTimeout:6000},(req,res)=>{
    function send(code,value={}){
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      res.end(JSON.stringify(value))
    }
    if(req.headers.host!=='127.0.0.1:'+service.address()?.port||req.headers.origin!==origin)return send(403)
    res.setHeader('Access-Control-Allow-Origin',origin)
    res.setHeader('Vary','Origin')
    if(req.method==='OPTIONS'){
      res.setHeader('Access-Control-Allow-Headers','X-Audit-Action')
      res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS')
      return send(204)
    }
    if(req.headers['x-audit-action']!=='local')return send(403)
    if(req.method==='GET'&&req.url==='/status')return send(200,capture.status())
    if(req.method!=='POST')return send(405)
    if(req.url==='/stop')return send(200,capture.stop())
    if(req.url==='/start?keep=yes'||req.url==='/start?keep=no'){
      const keep=req.url.endsWith('yes')
      const before=capture.status()
      if(before.active&&before.keep!==keep)return send(409)
      return send(200,capture.start(keep))
    }
    return send(404)
  })
  service.on('close',capture.stop)
  return service
}
export function startDesktopServer(capture=createCapture()){
  const service=desktopServer(capture)
  service.on('error',e=>console.error('Microsoft desktop capture:',e.code))
  service.listen(17867,'127.0.0.1',()=>console.log('Microsoft Copilot desktop control listening on 127.0.0.1:17867, capture off'))
  return service
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let resume=null
  if(process.argv.includes('--resume-verified')){
    try{
      const point=JSON.parse(readFileSync(new URL('../target/ms-uia/restart.json',import.meta.url),'utf8'))
      if(point.keep===true&&/^[a-f0-9-]{36}$/.test(point.session)&&
        Array.isArray(point.keys)&&point.keys.every(k=>/^[a-f0-9]{64}$/.test(k))&&
        Number.isSafeInteger(point.offset)&&point.offset>=0)resume=point
    }catch{}
  }
  const service=startDesktopServer(createCapture({resume}))
  let failures=0
  const timer=setInterval(async()=>{
    try{
      const response=await fetch(origin+'/desktop/status',{redirect:'error',signal:AbortSignal.timeout(2400)})
      const current=await response.json()
      if(typeof current.microsoft?.enabled!=='boolean')throw Error('offline')
      failures=0
    }catch{if(++failures>=2)service.close()}
  },4000)
  timer.unref()
  service.once('close',()=>clearInterval(timer))
  process.once('SIGINT',()=>service.close())
  process.once('SIGTERM',()=>service.close())
}
