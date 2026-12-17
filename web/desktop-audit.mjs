import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import https from 'node:https'
import { spawn, spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import toml from '@iarna/toml'
import { createTraceParser } from './github-traces.mjs'

const exec = promisify(execFile)
const ghFile='E:\\develop\\apps\\GitHubCopilot\\github.exe'
const msFile='C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\copilotapp.exe'
const openssl='E:\\develop\\apps\\Git\\usr\\bin\\openssl.exe'
const windowsShell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
const github='github-copilot', microsoft='microsoft-copilot'
const loopback='127.0.0.1'
const here=(p)=>fs.existsSync(p)&&fs.statSync(p).isFile()

// Only return a non-secret URL on an explicit user request. No auth files or provider headers.
export function providerHint(configPath) {
  try {
    const config=toml.parse(fs.readFileSync(configPath,'utf8'))
    const p=config.model_providers?.[config.model_provider]
    const u=new URL(p?.base_url || config.openai_base_url)
    if (u.username||u.password||u.search||u.hash||!/^\/(v1\/?)?$/.test(u.pathname))return null
    if (!['http:','https:'].includes(u.protocol))return null
    if (!/^[a-z0-9._-]{1,64}$/i.test(config.model||''))return null
    return {baseUrl:u.href.replace(/\/$/,''),model:config.model,wire:p?.wire_api==='responses'?'Responses':'待确认'}
  }catch{return null}
}
async function running(kind){
  const name=kind===github?'github':'copilotapp'
  const executable=kind===github?ghFile:msFile
  const script="$p=Get-Process -Name "+name+" -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '"+executable+"' }; if($p){'yes'}else{'no'}"
  const {stdout}=await exec(windowsShell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:8000})
  if(!['yes','no'].includes(stdout.trim()))throw Error('process status unavailable')
  return stdout.trim()==='yes'
}
function startGithub(params){
  const env={}
  const keep=/^(systemroot|windir|userprofile|localappdata|appdata|temp|tmp|programdata|programfiles(?:\(x86\))?|programw6432|path|pathext|comspec|homedrive|homepath|username|userdomain|computername|public|allusersprofile|os|processor_architecture|number_of_processors|commonprogramfiles(?:\(x86\))?|lang|systemdrive)$/i
  for(const [name,value] of Object.entries(process.env))if(keep.test(name))env[name]=value
  return new Promise((resolve,reject)=>{
    const child=spawn(ghFile,[],{env:{...env,...params},cwd:path.dirname(ghFile),shell:false,detached:true,stdio:'ignore'})
    child.once('error',reject)
    child.once('spawn',()=>{child.unref();resolve()})
  })
}
function certificate() {
  const args=['req','-new','-x509','-newkey','rsa:2048','-nodes','-keyout','-','-out','-',
    '-subj','/CN=Qianyuan Local Audit','-addext','subjectAltName=IP:127.0.0.1',
    '-addext','basicConstraints=critical,CA:FALSE','-addext','extendedKeyUsage=serverAuth','-days','30']
  const result=spawnSync(openssl,args,{windowsHide:true,timeout:12000,encoding:'utf8'})
  const cert=result.stdout?.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/)?.[0]
  const key=result.stdout?.match(/-----BEGIN PRIVATE KEY-----[^]*?-----END PRIVATE KEY-----/)?.[0]
  if(result.status!==0||!key||!cert)throw Error('TLS unavailable')
  return {key,cert}
}
export function desktopAdapters({directory,configPath,sanitize,writeTool,writeUsage,writeDialogue,port=17865,detect=running,start=startGithub,exists=here,period=15000}){
  const lifecycle=path.join(directory,'copilot-runtime.jsonl')
  let gh=null,ms=null,changing=false
  const lastStates=fs.existsSync(lifecycle)?fs.readFileSync(lifecycle,'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-24).map(line=>JSON.parse(line)):[]
  function addState(state){
    const row={source:microsoft,state,time:Date.now()}
    fs.appendFileSync(lifecycle,JSON.stringify(row)+'\n',{mode:0o600})
    lastStates.push(row)
    if(lastStates.length>24)lastStates.shift()
  }
  async function observe(handle){
    if(handle!==ms||handle.pending)return
    handle.pending=true
    try{
      const active=await detect(microsoft)
      if(ms!==handle)return
      if(active!==handle.active)addState(active?'running':'stopped')
      handle.active=active
      handle.checked=Date.now()
      handle.error=false
    }catch{if(ms===handle)handle.error=true}
    finally{handle.pending=false}
  }
  function disconnectMS(){
    if(!ms)return
    clearInterval(ms.interval)
    ms=null
    addState('off')
  }
  function disconnectGH(handle=gh){
    if(!handle||handle!==gh)return
    gh=null
    clearTimeout(handle.expiry)
    handle.server.close()
    handle.server.closeAllConnections()
    try{fs.unlinkSync(handle.pem)}catch{}
  }
  async function connectGH(content=false){
    if(!exists(ghFile))return '未找到 GitHub Copilot 桌面程序。'
    if(!here(openssl))return '缺少本机证书生成工具。'
    if(await detect(github))return '请先完全退出 GitHub Copilot，再点接入并启动。'
    const credentials=certificate()
    const pem=path.join(directory,'gh-otel-'+randomBytes(8).toString('hex')+'.pem')
    const ticket=randomBytes(24).toString('hex')
    const parse=createTraceParser(sanitize,content&&writeDialogue?writeDialogue:null)
    const handle={pem,content,last:0,received:0,server:null,expiry:null}
    const server=https.createServer({...credentials,maxHeaderSize:16384,requestTimeout:12000},async(req,res)=>{
      const finish=code=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{}')}
      if(gh!==handle||req.headers.origin||req.headers['x-qy-audit']!==ticket)return finish(403)
      if(req.method!=='POST'||!['/v1/traces','/v1/metrics'].includes(req.url))return finish(404)
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return finish(415)
      try{
        const parts=[]
        let size=0
        for await(const part of req){
          if((size+=part.length)>4194304)return finish(413)
          parts.push(part)
        }
        if(gh!==handle)return finish(403)
        if(req.url==='/v1/metrics')return finish(200)
        let raw=Buffer.concat(parts)
        if(req.headers['content-encoding']==='gzip')raw=gunzipSync(raw,{maxOutputLength:4194304})
        const data=JSON.parse(raw.toString('utf8'))
        if(!Array.isArray(data.resourceSpans))return finish(400)
        const result=parse(data)
        for(const entry of result.events)writeTool(entry)
        for(const entry of result.usage)writeUsage(entry)
        if(result.accepted>0){handle.last=Date.now();handle.received+=result.accepted}
        finish(200)
      }catch{finish(400)}
    })
    handle.server=server
    try{
      fs.writeFileSync(pem,credentials.cert+'\n',{flag:'wx',mode:0o600})
      await new Promise((resolve,reject)=>{
        server.once('error',reject)
        server.listen(port,loopback,resolve)
      })
      gh=handle
      handle.expiry=setTimeout(()=>disconnectGH(handle),14*86400000)
      handle.expiry.unref()
      server.on('error',()=>disconnectGH(handle))
      const endpoint='https://'+loopback+':'+server.address().port
      await start({
        COPILOT_OTEL_ENABLED:'true',COPILOT_OTEL_EXPORTER_TYPE:'otlp-http',
        OTEL_EXPORTER_OTLP_ENDPOINT:endpoint,OTEL_EXPORTER_OTLP_PROTOCOL:'http/json',
        OTEL_EXPORTER_OTLP_CERTIFICATE:pem,OTEL_EXPORTER_OTLP_HEADERS:'x-qy-audit='+ticket,
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT:content?'SPAN_ONLY':'NO_CONTENT',
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT:'false'
      })
      return ''
    }catch(err){
      if(gh===handle)disconnectGH(handle)
      else{server.close();try{fs.unlinkSync(pem)}catch{}}
      return err.code==='EADDRINUSE'?'17865 端口被占用，未启动采集。':'无法启动 GitHub Copilot，请检查安装和证书。'
    }
  }
  function status(){
    return {github:{installed:exists(ghFile),enabled:!!gh,content:!!gh?.content,last:gh?.last||0,received:gh?.received||0},
      microsoft:{installed:exists(msFile),enabled:!!ms,active:ms?.active??null,error:!!ms?.error,checked:ms?.checked||0,history:[...lastStates].reverse()}}
  }
  async function change(product,action,content=false){
    if(changing)return '接入操作正在进行，请稍后重试。'
    if(!['github','microsoft'].includes(product)||!['connect','disconnect'].includes(action))return '不支持该操作。'
    changing=true
    try{
      if(product==='github'){
        if(action==='disconnect')disconnectGH()
        else if(!gh)return await connectGH(content)
      }else if(action==='disconnect')disconnectMS()
      else if(!ms){
        if(!exists(msFile))return '未找到 Microsoft Copilot。'
        const handle={active:null,checked:0,error:false,pending:false}
        ms=handle
        await observe(handle)
        if(handle.error){ms=null;return '无法检测本机程序状态，未开启记录。'}
        handle.interval=setInterval(()=>observe(handle),period)
        handle.interval.unref()
      }
      return ''
    }catch{return '操作未完成，请检查本机程序和目录权限。'}
    finally{changing=false}
  }
  async function route(req,reply,host){
    const url=req.url
    if(req.method==='GET'&&url==='/desktop/status')return reply(status())
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-audit-action']!=='local')return reply({},403)
    if(url==='/desktop/provider')return reply({provider:providerHint(configPath)})
    const m=/^\/desktop\/(github|microsoft)\/(connect|disconnect)$/.exec(url)
    if(!m)return reply({},404)
    const error=await change(m[1],m[2],req.headers['x-audit-content']==='yes')
    return reply({error,...status()},error?409:200)
  }
  return {status,change,route,close(){disconnectGH();disconnectMS()}}
}
