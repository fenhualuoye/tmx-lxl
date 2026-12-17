// A one-off, foreground CSV import can coexist with an older native service.
// Only the native service writes the archive. No extra listener or background job.
import {createSync,openEdge} from './ms-sync.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import {copilotPorts} from './ms-ports.mjs'
const main=(await copilotPorts()).archive
const headers={Origin:'http://127.0.0.1:17862','X-Audit-Action':'local'}
async function request(route,body,fields={}){
  const res=await fetch(main+route,{
    method:body===undefined?'GET':'POST',headers:{...headers,...fields},body,
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)
  })
  if(!res.ok)throw Error('request')
  return res.json()
}
async function relay(path,data,keep,proof){
  if((await request('/sync')).active)throw Error('active')
  const fields={'Content-Type':'text/csv','X-Keep-Text':keep?'yes':'no'}
  if(proof)fields['X-Preview']=proof
  const result=await request(path,data,fields)
  if(path==='/preview'&&!/^[a-f0-9]{64}$/.test(result.fingerprint))throw Error('preview')
  return result
}
async function once(options){
  const sync=createSync({
    preview:(data,keep)=>relay('/preview',data,keep),
    commit:(data,keep,proof)=>relay('/commit',data,keep,proof)
  },openEdge)
  const cancel=()=>void sync.stop('已取消本次导出。')
  process.once('SIGINT',cancel)
  try{
    await sync.start(options)
    const deadline=Date.now()+300000
    let previous=''
    while(Date.now()<deadline){
      const s=sync.report()
      if(s.phase!==previous)console.log(s.message)
      previous=s.phase
      if(s.last||s.phase==='off'||s.phase==='paused')return s
      await wait(250)
    }
    throw Error('timeout')
  }finally{
    process.off('SIGINT',cancel)
    await sync.stop()
  }
}
async function run(){
  const [verb='status',...args]=process.argv.slice(2)
  if(!['start','status','now','stop','once'].includes(verb))throw Error('args')
  if(args.some(x=>!['--apps','--keep-text','--window','--live'].includes(x))||
     (!['start','once'].includes(verb)&&args.length))throw Error('args')
  if(args.includes('--live')&&verb!=='start')throw Error('args')
  const state=await request('/sync')
  const target=args.includes('--apps')?'apps':'chat'
  const keep=args.includes('--keep-text')
  const background=!args.includes('--window')
  let result=state
  if(verb==='once'){
    if(state.active)throw Error('active')
    result=await once({target,keep,background})
    if(!result.last)process.exitCode=2
  }else if(verb==='start'||verb==='now'){
    if(!['chat','apps'].includes(state.target))throw Error('version')
    if(verb==='start'){
      if(state.active&&(state.target!==target||state.keep!==keep||state.background!==background||state.interval!==(args.includes('--live')?15:60)))throw Error('active')
      const params=new URLSearchParams({target,seconds:args.includes('--live')?'15':'60',keep:keep?'yes':'no',background:background?'yes':'no'})
      result=await request('/sync/start?'+params,'')
    }else result=await request('/sync/now','')
  }else if(verb==='stop')result=await request('/sync/stop','')
  const {summary}=await request('/messages?session=__summary_only__')
  if(verb==='once')console.log(JSON.stringify({target,completed:!!result.last,last:result.last,summary}))
  else console.log(JSON.stringify({sync:result,summary}))
}
run().catch(err=>{
  console.error(({
    args:'可用命令为 status、once、start、now、stop。once 和 start 支持 --apps、--keep-text 和 --window。start --live 每轮间隔 15 秒，网络故障后自动重试。',
    version:'请在乾元主服务下次重启后使用定时同步。当前可用 once 单次导出。',
    timeout:'本次导出等待超时，已停止。',
    active:'已有同步任务，请先检查状态或停止同步。'
  })[err.message]||'无法连接本机同步服务，请检查乾元审计服务的运行状态。')
  process.exitCode=1
})
