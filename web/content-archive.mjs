import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import path from 'node:path'

const turnKey=id=>createHash('sha256').update('turn/'+id).digest('hex')
const partial=new Set(['姓名','地址','邮箱','手机号','身份证号','银行卡','疑似对外分享'])
export const masked=(hits,text)=>!!text&&hits.every(k=>partial.has(k))&&/\[(姓名|地址|邮箱|手机号|身份证号|银行卡)已隐藏\]/.test(text)

// Never forward a raw message via command-line arguments, files or logs.
export function protect(rows,dir,keep,localOnly=false){
  if(!rows.length)return rows
  const worker=process.env.QY_CONTENT_WORKER||path.join(dir,'target','debug','qianyuan.exe')
  try{
    const result=spawnSync(worker,[keep===true&&!localOnly?'--sanitize-batch':'--sanitize-local'],{
      input:JSON.stringify(rows),encoding:'utf8',windowsHide:true,cwd:dir,
      timeout:95000,maxBuffer:64*1024*1024,stdio:['pipe','pipe','ignore']
    })
    if(result.status!==0)throw Error()
    const clean=JSON.parse(result.stdout)
    if(!Array.isArray(clean)||clean.length!==rows.length)throw Error()
    return rows.map((row,i)=>{
      const {text,hits}=clean[i]
      if(!Array.isArray(hits)||!hits.every(x=>typeof x==='string')||
          !(text===null||typeof text==='string'))throw Error()
      return {...row,hits,text:keep&&(!hits.length||masked(hits,text))?text:null}
    })
  }catch{
    return rows.map(r=>({...r,text:null,hits:[...new Set([...(r.hits||[]),'内容检测未完成'])]}))
  }
}

// Pair only adjacent, ordered questions and responses inside the same source.
// A CSV title is not a verified account. Ties, unknown roles and undated
// messages never participate in cross-message alias detection.
export function csvTurns(rows){
  const groups=new Map()
  for(const row of rows){
    if(!groups.has(row.session))groups.set(row.session,new Map())
    groups.get(row.session).set(row.id,row)
  }
  const turns=new Map()
  for(const messages of groups.values()){
    const sorted=[...messages.values()].sort((a,b)=>a.time-b.time)
    for(let i=1;i<sorted.length;i++){
      const q=sorted[i-1],a=sorted[i]
      if(q.role!=='user'||a.role!=='assistant'||q.time==null||a.time==null||
         a.time<=q.time||a.time-q.time>300000||sorted[i-2]?.time===q.time||sorted[i+1]?.time===a.time)continue
      turns.set(q.id,turnKey(q.id))
      turns.set(a.id,turnKey(q.id))
    }
  }
  for(const row of rows)row.turn=turns.get(row.id)||turnKey(row.id)
  return rows
}

// UIA may deliver the question before generation finishes. Hold it until its
// own reply arrives. Expiry and stop release pending text without staging it.
export function deskTurns(){
  const pending=new Map()
  function clear(key){
    clearTimeout(pending.get(key)?.timer)
    pending.delete(key)
  }
  return {
    reset(){for(const k of pending.keys())clear(k)},
    take(rows){
      const ready=[]
      for(const row of rows){
        const key=row.session
        const prev=pending.get(key)?.row
        clear(key)
        if(row.role==='user'){
          if(prev)ready.push({...prev,text:null,turn:turnKey(prev.id)})
          if(pending.size>=64||row.text.length>65536){ready.push({...row,text:null,turn:turnKey(row.id)});continue}
          pending.set(key,{row,timer:setTimeout(()=>clear(key),300000).unref()})
        }else if(prev){
          const turn=turnKey(prev.id)
          ready.push({...prev,turn},{...row,turn})
        }else ready.push({...row,text:null,turn:turnKey(row.id)})
      }
      return ready
    }
  }
}
