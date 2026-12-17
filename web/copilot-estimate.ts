import CopilotWorker from './copilot-worker.ts?worker&inline'
import {prepareCopilot} from './copilot-count.mjs'

export type CopilotEstimate={
  input:number|null,output:number|null,total:number|null,
  counted:number,all:number,byId:Record<string,number>
}
type Job={resolve:(value:CopilotEstimate)=>void,reject:()=>void}
const jobs=new Map<number,Job>()
let worker:Worker|undefined
let sequence=0
let idle:ReturnType<typeof setTimeout>|undefined

function stop(){
  clearTimeout(idle)
  worker?.terminate()
  worker=undefined
  for(const job of jobs.values())job.reject()
  jobs.clear()
}

function start():Worker{
  const instance=new CopilotWorker()
  instance.onmessage=({data})=>{
    const job=jobs.get(data.id)
    if(!job)return
    jobs.delete(data.id)
    if(data.result)job.resolve(data.result)
    else job.reject()
    if(!jobs.size)idle=setTimeout(stop,30000)
  }
  instance.onerror=instance.onmessageerror=stop
  return instance
}

export async function estimateCopilot(turns:any[]):Promise<CopilotEstimate>{
  const payload=prepareCopilot(turns)
  if(!payload.messages.length)return {input:null,output:null,total:null,counted:0,all:payload.all,byId:{}}
  clearTimeout(idle)
  const local=worker??=start()
  const id=++sequence
  // postMessage clones the request synchronously. The pending map holds only callbacks.
  local.postMessage({id,payload})
  return new Promise<CopilotEstimate>((resolve,reject)=>jobs.set(id,{resolve,reject}))
}
