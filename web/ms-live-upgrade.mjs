// Live upgrade for a running pre-CSV desktop bridge. New launches use the
// built-in listeners. Never terminate the user's main process.
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {archiveServer} from './ms-history.mjs'
import {createCapture,desktopServer} from './ms-uia.mjs'
import {prepareReader,readCopilot} from './ms-reader.mjs'
import {fileURLToPath} from 'node:url'
import path from 'node:path'

const origin='http://127.0.0.1:17862'
const headers={Origin:origin,'X-Audit-Action':'local'}
async function legacy(port,route,write=false,timeout=3000){
 const r=await fetch('http://127.0.0.1:'+port+route,{
   headers,method:write?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(timeout)})
 if(!r.ok)throw Error('status')
 return r.json()
}
// Hand only the current, explicitly active capture period to the updated worker.
// No prompt text is passed to the new capture or written to a checkpoint file.
async function handoff(){
 const live=await legacy(17869,'/status')
 const sync=await legacy(17868,'/sync')
 const old=await legacy(17867,'/status')
 const base=await legacy(17866,'/sync')
 if(!live.active||!live.keep||!sync.liveCsv||old.active||base.active||
    !Number.isSafeInteger(live.count)||!live.count||live.phase!=='ready'||
    !['opening','retrying','paused','off','waiting'].includes(sync.phase))throw Error('busy')
 const sample=await readCopilot(undefined,false)
 if(sample.state!=='ready'||sample.generating)throw Error('busy')
 const data=JSON.parse(readFileSync(new URL('../microsoft-history/messages.json',import.meta.url),'utf8'))
 const tail=data.filter(r=>r.source==='microsoft-copilot-uia').slice(-live.count)
 if(tail.length!==live.count||Math.abs(tail.at(-1).importedAt-live.last)>10000)throw Error('changed')
 const bySession=new Map()
 for(const row of tail){
   if(!bySession.has(row.session))bySession.set(row.session,[])
   bySession.get(row.session).push(row)
 }
 const recent=[]
 for(const [session,items] of bySession){
   const keys=items.map(m=>m.text&&!m.hits?.length?createHash('sha256').update(m.role+'\n'+m.text).digest('hex'):null)
   if(keys.some(k=>!k))continue
   const waiting=items.at(-1).role==='user'
   if(!waiting&&keys.length<2)continue
   recent.push({session,keys:keys.slice(-8),offset:Math.max(0,keys.length-8),waiting})
 }
 const previous={...live}
 const resume={recent,at:Date.now(),window:sample.window,keep:true,previous}
 const restart='/sync/start?seconds='+sync.interval+'&target='+sync.target+'&keep='+(sync.keep?'yes':'no')+'&background='+(sync.background?'yes':'no')
 if(sync.active)await legacy(17868,'/sync/stop',true,15000)
 let paused=false,transferred=false
 try{
   const current=await legacy(17869,'/status')
   if(!current.active||!current.keep||current.phase!=='ready'||current.count!==live.count||current.last!==live.last)throw Error('changed')
   const off=await legacy(17869,'/stop',true)
   if(off.active)throw Error('busy')
   paused=true
   const native=await legacy(17867,'/start?keep=yes',true)
   if(!native.active||!native.keep)throw Error('native')
   transferred=true
   for(let i=0;i<50;i++){
     await wait(180)
     try{await legacy(17869,'/status')}catch{break}
   }
   const ready=await legacy(17867,'/status')
   if(!ready.active||!ready.keep||ready.phase==='generating'||ready.count!==0)throw Error('native changed')
   const worker=await serve(resume)
   if(sync.active)await legacy(17868,restart,true,16000).catch(()=>console.error('账户同步待重新开启。'))
   return worker
 }catch(err){
   if(paused&&!transferred)await legacy(17869,'/start?keep=yes',true).catch(()=>{})
   if(sync.active&&!transferred)await legacy(17868,restart,true,15000).catch(()=>{})
   throw err
 }
}
export async function serve(resume=null){
 const health=await legacy(17862,'/health')
 const before=await legacy(17867,'/status')
 const previous=await legacy(17866,'/sync')
 if(health.backend!=='rust'||health.preview!==false||previous.active||before.phase==='generating'||
   before.batches!=null||previous.liveCsv===true||typeof before.keep!=='boolean')throw Error('unexpected')
 await prepareReader()
 const sample=await readCopilot(undefined,true)
 if(sample.generating)throw Error('busy')
 const capture=createCapture({resume})
 const live=desktopServer(capture)
 const account=archiveServer()
 let closing=false,timer,handedOff=false,running=false,missed=0
 const stop=()=>{
   if(closing)return
   closing=true
   clearInterval(timer)
   capture.stop()
   live.close()
   account.close()
 }
 try{
   await once(live.listen(17869,'127.0.0.1'),'listening')
   await once(account.listen(17868,'127.0.0.1'),'listening')
   const current=await legacy(17867,'/status')
   if(current.active!==before.active||current.keep!==before.keep||current.phase==='generating')throw Error('changed')
   if(current.active){
     const paused=await legacy(17867,'/stop',true)
     if(paused.active)throw Error('conflict')
     handedOff=true
     capture.start(before.keep)
   }
   timer=setInterval(async()=>{
     if(running||closing)return
     running=true
     try{
       const old=await legacy(17867,'/status')
       const history=await legacy(17866,'/sync')
       const main=await legacy(17862,'/health')
       if(main.backend!=='rust'||main.preview!==false||old.active||history.active||history.liveCsv)stop()
       missed=0
     }catch{if(++missed>=2)stop()}
     finally{running=false}
   },2200)
   process.once('SIGTERM',stop)
   process.once('SIGINT',stop)
   return {stop,capture}
 }catch(error){
   stop()
   if(handedOff)await legacy(17867,'/start?keep='+(before.keep?'yes':'no'),true).catch(()=>{})
   throw error
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const start=process.argv.includes('--handoff')?handoff:serve
 start().catch(()=>{console.error('无法接管实时同步，请检查当前是否正在生成回复以及本机服务状态。');process.exitCode=1})
}
