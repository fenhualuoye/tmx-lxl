import {protect,csvTurns,deskTurns} from './content-archive.mjs'
import {createSync} from './ms-sync.mjs'
import {liveCsv} from './ms-live-csv.mjs'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMicrosoftCSV } from './ms-csv.mjs'
import { classifyImportedText } from './privacy.mjs'

const base = path.dirname(fileURLToPath(import.meta.url))
const digest = data => createHash('sha256').update(data).digest('hex')
const limit = 16 * 1024 * 1024
const publicError = (status, message) => Object.assign(new Error(message), {status, publicMessage:message})
const summary = rows => ({
  count:rows.length,
  groups:new Set(rows.map(r=>r.session)).size,
  questions:rows.filter(r=>r.role==='user').length,
  answers:rows.filter(r=>r.role==='assistant').length,
  unknown:rows.filter(r=>r.role==='unknown').length,
  flagged:rows.filter(r=>r.hits.length).length,
  undated:rows.filter(r=>r.time==null).length,
  savedText:rows.filter(r=>r.text!=null).length
})

// Microsoft exports have neither the desktop session ID nor a shared message ID.
// Reconcile only one-to-one matches on role, full text and a close timestamp.
// Keep ambiguous repeats, redactions and undated items separate.
function overlaps(incoming,current,other){
  const index=new Map(),candidate=new Map(),counts=new Map()
  function key(r){
    if(!r.text||!Number.isSafeInteger(r.time)||r.hits.length||r.role==='unknown')return null
    return digest(r.role+'\n'+r.text.replace(/\r\n?/g,'\n').trim())
  }
  for(const r of current){
    if(r.source!==other)continue
    const k=key(r)
    if(!k)continue
    if(!index.has(k))index.set(k,[])
    index.get(k).push(r)
  }
  for(const r of incoming){
    const k=key(r)
    if(!k||!index.has(k)||candidate.has(r.id))continue
    const matches=index.get(k).filter(m=>Math.abs(m.time-r.time)<=30000)
    if(matches.length!==1)continue
    const opposite=matches[0].id
    candidate.set(r.id,opposite)
    counts.set(opposite,(counts.get(opposite)||0)+1)
  }
  return new Set([...candidate].filter(([,id])=>counts.get(id)===1).map(([id])=>id))
}

export function createArchive(directory, classify=classifyImportedText) {
  const secure=classify===classifyImportedText
  const pairs=deskTurns()
  let captureMode
  function modeStamp(){
    try{
      const s=fs.statSync(path.join(directory,'audit-mode.json'),{bigint:true})
      return String(s.ino)+'/'+String(s.mtimeNs)
    }catch(e){
      if(e.code==='ENOENT')return 'default'
      pairs.reset()
      throw e
    }
  }
  const ledger = path.join(directory,'microsoft-history','messages.json')
  function read() {
    if (!fs.existsSync(ledger)) return []
    const rows=JSON.parse(fs.readFileSync(ledger,'utf8'))
    if(!Array.isArray(rows))throw Error('Invalid ledger')
    return rows
  }
  function persist(rows) {
    fs.mkdirSync(path.dirname(ledger),{recursive:true,mode:0o700})
    const tmp=ledger+'.'+randomUUID()+'.tmp'
    try{
      fs.writeFileSync(tmp,JSON.stringify(rows),{mode:0o600,flag:'wx',flush:true})
      fs.renameSync(tmp,ledger)
    }finally{
      if(fs.existsSync(tmp))fs.unlinkSync(tmp)
    }
  }
  function analyze(data,keep) {
    if(!data.length||data.length>limit)throw publicError(413,'请选择非空的 CSV 文件，最大 16 MB。')
    const current=read()
    const oldRows=new Map(current.map(r=>[r.id,r]))
    const seen=new Set(oldRows.keys())
    const restore=new Map()
    const redactions=new Map()
    const hash=digest(data)
    const check=classify()
    let parsed
    try {
      parsed=secure?parseMicrosoftCSV(data,()=>[],true):parseMicrosoftCSV(data,check,keep)
      if(secure){
        const rows=csvTurns(parsed.rows)
        // A history export can contain the entire account on every sync. Reuse
        // previously processed turns unless new context changes the pairing.
        const needed=new Set()
        for(const row of rows){
          const old=oldRows.get(row.id)
          if(!old||old.turn!==row.turn||(keep&&old.text==null&&!old.hits.length))needed.add(row.turn)
        }
        const changed=protect(rows.filter(r=>needed.has(r.turn)),directory,keep)
        let i=0
        parsed.rows=rows.map(r=>{
          if(needed.has(r.turn))return changed[i++]
          const old=oldRows.get(r.id)
          return {...r,text:keep?old.text:null,hits:old.hits,unchanged:true}
        })
      }
    }
    catch { throw publicError(422,'无法识别文件，请使用微软导出的 UTF-8 CSV，检查表头、引号和行数。') }
    const next=[]
    const matched=overlaps(parsed.rows,current,'microsoft-copilot-uia')
    // A later export can supply the other half of an already imported message.
    // Recheck only actual pairs. Never repopulate text that was hidden before.
    const roles=new Map()
    if(secure)for(const {turn,role} of parsed.rows){
      roles.set(turn,(roles.get(turn)||0)|(role==='user'?1:role==='assistant'?2:0))
    }
    for(const row of parsed.rows){
      if(!seen.has(row.id)&&matched.has(row.id))continue
      if(seen.has(row.id)){
        if(row.unchanged)continue
        const old=oldRows.get(row.id)
        if(old?.source==='microsoft-copilot-csv'&&roles.get(row.turn)===3&&row.hits.length&&!row.hits.includes('内容检测未完成')){
          const hits=[...new Set([...old.hits,...row.hits])]
          const text=old.text==null?null:!old.hits.length||old.text===row.text?row.text:null
          if(old.text!==text||old.hits.length!==hits.length||old.turn!==row.turn){
            redactions.set(row.id,{hits,text,turn:row.turn})
          }
        }else if(keep&&old&&old.text==null&&!old.hits.length&&!row.hits.length&&row.text!=null){restore.set(row.id,row.text)}
        continue
      }
      seen.add(row.id)
      const {id,session,time,role,hits}=row
      next.push({id,session,time,role,hits,text:keep?row.text:null,...(row.turn?{turn:row.turn}:{})})
    }
    const stats={format:parsed.format,skipped:parsed.skipped,duplicates:parsed.rows.length-next.length-restore.size-redactions.size,hash,keep,...summary(next),restored:restore.size,redacted:redactions.size}
    stats.savedText+=restore.size
    stats.flagged+=redactions.size
    const fingerprint=digest(JSON.stringify([stats,next,[...restore],[...redactions],secure?modeStamp():null]))
    return {stats,current,next,fingerprint,restore,redactions}
  }
  const csv=liveCsv(path.dirname(ledger))
  function importDesktop(keep){
    return csv.drain(keep,classify(),rows=>{
      const current=read()
      const seen=new Set(current.map(r=>r.id))
      const matched=overlaps(rows,current,'microsoft-copilot-csv')
      const next=rows.filter(r=>!matched.has(r.id)&&!seen.has(r.id)&&seen.add(r.id))
      if(next.length)persist([...current,...next])
      return summary(next)
    },secure?rows=>protect(rows,directory,keep,true):null)
  }
  return {
    importDesktop,
    resetPending(){pairs.reset()},
    appendDesktop(rows,keep=false){
      const mode=modeStamp()+'/'+String(keep)
      if(mode!==captureMode){pairs.reset();captureMode=mode}
      const check=classify()
      const next=[]
      for(const row of rows){
        const {id,session,time,role,text}=row
        if(!/^[a-f0-9]{64}$/.test(id)||!/^[-a-f0-9]{36}$/.test(session)||!Number.isSafeInteger(time)||
           !['user','assistant'].includes(role)||typeof text!=='string'||!text.trim())throw Error('invalid desktop message')
        const hits=secure?[]:text.length>200000?['消息过长']:check(text)
        if(!Array.isArray(hits)||!hits.every(s=>typeof s==='string'))throw Error('classification failed')
        next.push({id,session,time,role,hits,text:secure||keep===true&&!hits.length?text:null})
      }
      if(!next.length)return summary([])
      const safe=secure?protect(pairs.take(next),directory,keep===true):next
      if(!safe.length)return null
      csv.stage(safe)
      return importDesktop(keep)
    },
    preview(data,keep=false){
      const {stats,fingerprint}=analyze(data,keep)
      return {...stats,fingerprint}
    },
    commit(data,keep,fingerprint) {
      const result=analyze(data,keep)
      if(!fingerprint||fingerprint!==result.fingerprint)
        throw publicError(409,'文件、已有记录或规则已变化，请重新预览。')
      const {stats,current,next,restore,redactions}=result
      if(!next.length&&!restore.size&&!redactions.size)return stats
      for(const row of current){
        if(restore.has(row.id))row.text=restore.get(row.id)
        if(row.source==='microsoft-copilot-csv'&&redactions.has(row.id))Object.assign(row,redactions.get(row.id))
      }
      const importedAt=Date.now()
      const batch=next.map(row=>({...row,source:'microsoft-copilot-csv',sourceHash:stats.hash,format:stats.format,importedAt}))
      persist([...current,...batch])
      return stats
    },
    list(params) {
      const all=read()
      const group=params.get('session')
      const role=params.get('role')
      const onlyHits=params.get('hits')==='1'
      const accessible=all.filter(r=>(!group||r.session===group)&&(!role||r.role===role)&&(!onlyHits||r.hits.length))
      const rank={user:0,assistant:1,unknown:2}
      accessible.sort((a,b)=>{
        if(a.time==null||b.time==null)return Number(a.time==null)-Number(b.time==null)
        return (group?a.time-b.time:b.time-a.time)||rank[a.role]-rank[b.role]
      })
      const pageSize=25
      const pages=Math.max(1,Math.ceil(accessible.length/pageSize))
      const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10)||1))
      const check=classify()
      let items=accessible.slice((page-1)*pageSize,page*pageSize).map(row=>{
        if(row.text==null)return row
        const hits=check(row.text)
        return hits.length?{...row,text:null,hits}:row
      })
      if(secure)items=protect(items,directory,true,true)
      return {summary:summary(all),total:accessible.length,page,pages,items}
    }
  }
}

export function archiveServer(directory=path.join(base,'..'),classify,launch) {
  const archive=createArchive(directory,classify)
  const sync=createSync(archive,launch)
  const origin='http://127.0.0.1:17862'
  const service=createServer({requestTimeout:30000},async(req,res)=>{
    const send=(status,value)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      res.end(JSON.stringify(value))
    }
    try{
      if(req.headers.host!=='127.0.0.1:'+service.address().port||req.headers.origin!==origin)return send(403,{})
      res.setHeader('Access-Control-Allow-Origin',origin)
      res.setHeader('Vary','Origin')
      if(req.method==='OPTIONS'){
        res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Audit-Action, X-Keep-Text, X-Preview')
        return send(204,{})
      }
      if(req.headers['x-audit-action']!=='local')return send(403,{})
      const url=new URL(req.url,origin)
      if(req.method==='GET'&&url.pathname==='/sync')return send(200,{...sync.report(),liveCsv:true})
      if(req.method==='POST'&&url.pathname==='/sync/stop')return send(200,await sync.stop())
      if(req.method==='POST'&&url.pathname==='/sync/now')return send(200,sync.now())
      if(req.method==='POST'&&url.pathname==='/sync/start'){
        const target=url.searchParams.get('target')??'apps'
        if(!['chat','apps'].includes(target)||url.searchParams.getAll('target').length>1)return send(400,{error:'请选择一个有效的导出来源。'})
        const interval=Number(url.searchParams.get('seconds'))
        const keep=url.searchParams.get('keep')
        const background=url.searchParams.get('background')??'no'
        if(![15,60,300,900].includes(interval)||!['yes','no'].includes(keep)||!['yes','no'].includes(background)||url.searchParams.getAll('background').length>1)return send(400,{error:'同步选项无效。'})
        return send(200,await sync.start({target,interval,keep:keep==='yes',background:background==='yes'}))
      }
      if(req.method==='GET'&&url.pathname==='/messages')return send(200,archive.list(url.searchParams))
      if(req.method!=='POST'||!['/preview','/commit'].includes(url.pathname))return send(404,{})
      if(!/^text\/csv(?:;|$)/i.test(req.headers['content-type']||''))return send(415,{error:'请选择 CSV 文件。'})
      if(Number(req.headers['content-length'])>limit)throw publicError(413,'文件不能超过 16 MB。')
      let size=0
      const chunks=[]
      for await(const c of req){
        if((size+=c.length)>limit)throw publicError(413,'文件不能超过 16 MB。')
        chunks.push(c)
      }
      const data=Buffer.concat(chunks)
      const keep=req.headers['x-keep-text']==='yes'
      if(url.pathname==='/preview')return send(200,archive.preview(data,keep))
      return send(200,archive.commit(data,keep,req.headers['x-preview']))
    }catch(e){
      send(e.publicMessage?e.status:500,{error:e.publicMessage||'本地导入失败，请检查文件权限和敏感规则配置。'})
    }
  })
  service.once('close',()=>void sync.stop())
  return service
}

export function startArchive() {
  const server=archiveServer()
  server.on('error',err=>console.error('Microsoft CSV local listener:',err.code))
  server.listen(17866,'127.0.0.1')
  return server
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const server=startArchive()
  const pid=Number(process.argv[2])
  if(Number.isInteger(pid)&&pid>0){
    setInterval(()=>{
      try{process.kill(pid,0)}catch{server.close()}
    },1500).unref()
  }
}

