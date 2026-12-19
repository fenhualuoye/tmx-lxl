import path from 'node:path'
import fs from 'node:fs'
import { chromium } from 'playwright-core'

import {dashboard,dashboardPage,label,findExport,activate} from './ms-export.mjs'

async function downloadCSV(page,control){
  if(!dashboardPage(page))throw Error('login')
  const abort=new AbortController()
  let timer,download
  try{
    const receipt=new Promise((resolve,reject)=>{
      const collect=event=>resolve(event)
      const closed=()=>reject(Error('closed'))
      page.once('close',closed)
      abort.signal.addEventListener('abort',()=>page.off('close',closed),{once:true})
      page.once('download',collect)
      timer=setTimeout(()=>reject(Error('download')),60000)
      abort.signal.addEventListener('abort',()=>page.off('download',collect),{once:true})
    })
    const [ticket]=await Promise.all([receipt,activate(page,control)])
    download=ticket
    if(!/\.csv$/i.test(download.suggestedFilename()))throw Error('format')
    clearTimeout(timer)
    timer=setTimeout(()=>download.cancel().catch(()=>{}),90000)
    const stream=await download.createReadStream()
    if(!stream)throw Error('download')
    const list=[]
    let size=0
    for await(const part of stream){
      size+=part.length
      if(size>16777216)throw Error('size')
      list.push(part)
    }
    if(!size||await download.failure())throw Error('download')
    return Buffer.concat(list)
  }finally{
    clearTimeout(timer)
    abort.abort()
    if(download)await download.delete().catch(()=>{})
  }
}
export async function openEdge({background=false,headless=false,http1=false,compatible=false}={},local=process.env.LOCALAPPDATA){
  const transport=http1?{args:['--disable-http2','--disable-quic']}:{}
  if(compatible&&background){
    transport.args=['--disable-http2','--disable-quic','--no-proxy-server']
    transport.userAgent='Mozilla/5.0'
  }
  if(background){
    if(!local||!path.isAbsolute(local))throw Error('profile')
    const profile=path.join(local,'QianyuanAudit','MicrosoftCopilot')
    // A new profile needs the user's interactive sign-in. Edge alone manages its storage.
    headless=headless&&fs.existsSync(path.join(profile,'Local State'))
    const context=await chromium.launchPersistentContext(profile,{
      channel:'msedge',headless,chromiumSandbox:true,acceptDownloads:true,viewport:null,...transport
    })
    try{
      const page=context.pages()[0]||await context.newPage()
      return {browser:context.browser(),page,close:()=>context.close(),headless}
    }catch(e){await context.close();throw e}
  }
  const browser=await chromium.launch({channel:'msedge',headless:false,chromiumSandbox:true,...transport})
  try{
    const context=await browser.newContext({acceptDownloads:true,viewport:null})
    const page=await context.newPage()
    return {browser,page}
  }catch(e){await browser.close();throw e}
}
const safeErrors={
  ambiguous:'无法唯一确认所选来源的导出项，已暂停。请核对导出来源后重试。',
  blocked:'微软暂未开放导出。请在独立窗口查看页面提示，稍后重试。',
  format:'微软返回的文件不是 CSV。请核对导出项，压缩包请使用手动导入。',
  size:'文件超过 16 MB，请分批手动导入。',
  login:'请在独立窗口登录后回到微软隐私仪表板。',
  download:'下载未完成。请检查网络或微软页面上的提示。',
  archive:'无法导入此 CSV，请核对表头、编码、文件大小和本机目录权限。'
}

export function createSync(archive,launch=openEdge){
  let current=null
  // Edge locks a persistent profile until its previous context has shut down.
  let browsers=Promise.resolve()
  let status={target:'chat',phase:'off',active:false,keep:false,background:false,headless:false,interval:60,last:null,next:null,message:'尚未开启自动同步。'}
  function report(){return {...status}}
  function update(s,fields){if(current===s)Object.assign(status,fields)}
  function later(s,delay,run=tick){
    if(current!==s)return
    clearTimeout(s.timer)
    s.timer=setTimeout(()=>void run(s),delay)
    s.timer.unref()
  }
  async function release(s){
    const close=s.close
    s.close=null
    s.page=null
    if(close)await close()
  }
  async function stop(message='同步已停止，已归档的记录保留。'){
    const s=current
    if(s){
      current=null
      clearTimeout(s.timer)
      status={...status,active:false,keep:false,background:false,headless:false,phase:'off',next:null,message}
      browsers=browsers.then(()=>release(s)).catch(()=>{
        if(!current)status.message='同步已停止，未能确认独立 Edge 已关闭。请检查后重试。'
      })
    }
    await browsers
    return report()
  }
  function closed(s){
    if(current===s)void stop(s.headless?'后台 Edge 已关闭，自动同步已停止。':'独立窗口已关闭，自动同步已停止。')
  }
  function switchEdge(s,headless){
    clearTimeout(s.timer)
    update(s,{phase:'opening',next:null,message:headless?'正在启动后台 Edge。':'正在打开独立 Edge 登录窗口。'})
    browsers=browsers.then(async()=>{
      if(current!==s)return
      await release(s)
      if(current!==s)return
      const session=await launch({background:s.background,headless,http1:!!s.http1,compatible:!!s.compatible})
      const {page,browser}=session
      s.close=session.close||(()=>browser.close())
      if(current!==s)return // stop() has already queued release().
      s.page=page
      s.headless=session.headless??headless
      if(headless&&!s.headless&&s.prompted)throw Error('profile')
      if(s.background&&!s.headless)s.prompted=true
      s.visited.clear()
      update(s,{headless:s.headless})
      const onClosed=()=>{if(s.page===page)closed(s)}
      page.once('close',onClosed)
      browser.once('disconnected',onClosed)
      if(page.isClosed()){closed(s);return}
      void openDashboard(s)
    }).catch(()=>{
      if(current===s)void stop(s.background?'无法启动独立 Edge。请检查 Edge 安装、专用登录目录权限及占用情况后重新开启同步。':'无法启动 Microsoft Edge，请检查本机安装。')
    })
    return browsers
  }
  function pause(s,message){update(s,{phase:'paused',next:null,message})}
  function retry(s,reason,minimum=0){
    if(current!==s)return
    if(s.interval!==15)return pause(s,reason+'，已暂停导出。')
    s.failures=(s.failures||0)+1
    const delay=Math.max(minimum,Math.min(300000,15000*2**Math.min(5,s.failures-1)))
    update(s,{phase:'retrying',next:Date.now()+delay,message:reason+'，将在 '+Math.ceil(delay/1000)+' 秒后重试。'})
    later(s,delay,openDashboard)
  }
  function needLogin(s){
    s.visited.clear()
    s.waitFrom=Date.now()
    if(s.headless){
      if(s.prompted){
        pause(s,'微软未保留登录状态。请停止后重新开启同步，登录时按需选择「保持登录状态」，或改用窗口模式。')
        return
      }
      return switchEdge(s,false)
    }
    update(s,{phase:'login',message:'请在独立 Edge 窗口登录个人微软账户，登录后会自动继续。',next:null})
    later(s,3500)
  }
  function outsideDashboard(s){
    const url=new URL(s.page.url())
    if(url.protocol==='https:'&&['login.live.com','account.live.com','login.microsoftonline.com','login.microsoft.com','account.microsoft.com'].includes(url.hostname))return needLogin(s)
    pause(s,'未能到达微软隐私仪表板，请检查网络后点立即同步。')
  }
  function waitNext(s){
    update(s,{phase:'waiting',next:s.nextExport,message:s.headless?'后台同步已开启，等待下一轮。':'导入完成，等待下一轮。'})
    later(s,s.nextExport-Date.now(),s.headless?openDashboard:tick)
  }
  async function tick(s){
    if(current!==s||s.working||!s.page)return
    s.working=true
    try{
      if(s.page.isClosed()){closed(s);return}
      if(!dashboardPage(s.page))return outsideDashboard(s)
      update(s,{phase:'locating',next:null,message:s.target==='chat'?'正在查找 Microsoft 365 中的 Copilot 聊天导出项。':'正在查找 Copilot 应用的导出项。'})
      const control=await findExport(s.page,s.visited,s.target)
      if(current!==s)return
      if(!control){
        if(s.background&&await label(s.page,/^(?:Sign in(?: with Microsoft| to (?:your )?Microsoft account| to your account)?|登录|登入|立即登录|登录到(?:你的|您的)?\s*(?:Microsoft\s*)?(?:帐户|账户)|登入(?:您的)?\s*Microsoft\s*帳戶|使用\s*Microsoft\s*(?:帐户|账户)?登录)$/i).count()){
          if(current===s)return needLogin(s)
          return
        }
        if(Date.now()-s.waitFrom>45000)throw Error('ambiguous')
        later(s,2200)
        return
      }
      // After a visible export, check the reused session but don't export twice.
      if(s.nextExport>Date.now()){waitNext(s);return}
      update(s,{phase:'exporting',message:'正在从微软导出 CSV，下载完成后将自动去重。'})
      const bytes=await downloadCSV(s.page,control)
      let stats
      try{
        if(current!==s)return
        const plan=await archive.preview(bytes,s.keep)
        if(current!==s)return
        stats=await archive.commit(bytes,s.keep,plan.fingerprint)
        if(current!==s)return
      }catch{throw Error('archive')}
      finally{bytes.fill(0)}
      s.failures=0
      const at=Date.now()
      const last={at,count:stats.count,restored:stats.restored,redacted:stats.redacted||0,duplicates:stats.duplicates,skipped:stats.skipped,flagged:stats.flagged,savedText:stats.savedText}
      s.visited.clear()
      s.waitFrom=s.nextExport=at+s.interval*1000
      update(s,{last})
      if(s.background&&!s.headless)return switchEdge(s,true)
      s.prompted=false
      waitNext(s)
    }catch(e){
      if(current!==s)return
      if(s.page?.isClosed()){closed(s);return}
      if(!s.page)return
      if(!dashboardPage(s.page))return outsideDashboard(s)
      if(e.message==='download'&&s.interval===15)return retry(s,safeErrors.download)
      const detail=s.headless?{
        ambiguous:'后台无法唯一确认所选来源的导出项，已暂停。请核对导出来源后重试。',
        blocked:'微软暂未开放导出。请稍后重试或改用窗口模式查看提示。'
      }[e.message]:null
      pause(s,detail||safeErrors[e.message]||'未能完成导出。请点立即同步重试，或在窗口模式下检查微软隐私仪表板。')
    }finally{s.working=false}
  }
  async function openDashboard(s){
    if(current!==s)return
    update(s,{phase:'opening',next:null,message:'正在打开微软隐私仪表板。'})
    for(let attempt=0;attempt<2;attempt++){
      try{
        const response=await s.page.goto(dashboard,{waitUntil:'commit',timeout:35000})
        if(current!==s)return
        if(response&&response.status()>=400){
          const code=response.status()
          if(code===408||code===429||code>=500){
            const after=await response.headerValue?.('retry-after')
            const ms=after&&/^\d+$/.test(after)?Number(after)*1000:Math.max(0,(Date.parse(after)||0)-Date.now())
            return retry(s,'微软隐私仪表板返回 HTTP '+code,Math.min(2147483647,Math.max(ms,code===429?60000:0)))
          }
          pause(s,'微软隐私仪表板返回 HTTP '+code+'，已暂停导出。')
          return
        }
        break
      }catch(err){
        if(current!==s||!s.page||s.page.isClosed())return
        // Only expose a network code. Navigation errors may include account URLs.
        const code=/net::(ERR_[A-Z0-9_]+)/.exec(err.message)?.[1]||
          (err.name==='TimeoutError'?'TIMEOUT':'NETWORK')
        if(code==='ERR_HTTP2_PROTOCOL_ERROR'&&!s.http1){
          // Change transport only for this dedicated Edge process. Keep TLS verification on.
          s.http1=true
          return switchEdge(s,s.headless)
        }
        if(code==='ERR_ABORTED'){
          const url=new URL(s.page.url())
          if(url.protocol==='https:'&&['account.microsoft.com','login.live.com','login.microsoftonline.com','account.live.com','login.microsoft.com'].includes(url.hostname)){
            if(!dashboardPage(s.page))return outsideDashboard(s)
            break
          }
        }
        if(!attempt&&/^(?:TIMEOUT|ERR_(?:CONNECTION_(?:CLOSED|RESET|TIMED_OUT)|NETWORK_CHANGED|TIMED_OUT|ABORTED))$/.test(code)){
          await new Promise(resolve=>setTimeout(resolve,1500))
          if(current!==s)return
          continue
        }
        if(/^(TIMEOUT|NETWORK|ERR_(HTTP2_PROTOCOL_ERROR|NETWORK_CHANGED|CONNECTION_(?:CLOSED|RESET|REFUSED|TIMED_OUT)|TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED))$/.test(code)){
          // A normal request may still time out after an HTTP/2 retry.
          // Only change the dedicated browser. Edge retains TLS and login control.
          if(s.interval===15&&s.background&&s.headless&&s.http1&&!s.compatible&&code==='TIMEOUT'){
            s.compatible=true
            return switchEdge(s,true)
          }
          return retry(s,'未能加载微软隐私仪表板（'+code+'）')
        }
        pause(s,'未能加载微软隐私仪表板（'+code+'），已暂停导出。')
        return
      }
    }
    s.visited.clear()
    s.waitFrom=Date.now()
    later(s,350)
  }
  async function start({interval=60,keep=false,background=false,target='apps'}={}){
    if(current)return report()
    if(!['apps','chat'].includes(target)||![15,60,300,900].includes(interval)||typeof keep!=='boolean'||typeof background!=='boolean')throw Error('options')
    const s={visited:new Set(),target,interval,keep,background,working:false,waitFrom:Date.now()}
    current=s
    status={target,phase:'opening',active:true,last:null,next:null,interval,keep,background,headless:false,message:'正在启动独立 Edge。'}
    await switchEdge(s,background)
    return report()
  }
  function now(){
    const s=current
    if(!s||s.working||status.phase==='opening')return report()
    clearTimeout(s.timer)
    s.visited.clear()
    s.waitFrom=Date.now()
    s.nextExport=null
    if(status.phase==='retrying'||s.headless||(!dashboardPage(s.page)&&status.phase==='paused'))void openDashboard(s)
    else void tick(s)
    return report()
  }
  return {report,stop,start,now}
}

