import AnalysisMode from './analysis-mode'
import RiskView from './risk-view'
import {copilotActivity} from './copilot-activity'
import EnterpriseCopilot from './m365-view'
import {enterprise,personal,isMicrosoft} from './m365-interactions.mjs'
import RecentActivity from './recent-activity'
import AgentShare from './agent-share'
import TrendChart from './trend-chart'
import DialogueView from './dialogue-view'
import MicrosoftHistory from './ms-history-view'
import './console-dark.css'
import {createApp,ref,computed} from 'vue/dist/vue.esm-bundler.js'
type ChatMeta={chat?:boolean,chatKey?:string,chatStatus?:string,all?:number,counted?:number}
type Row=ChatMeta & {source?:string,id:string,user:string,session:string,sessionTitle?:string|null,titleSource?:'native'|'preview'|null,tool:string,time:number,ms:number,ok:boolean,model:string|null,tokens:number|null,alarm?:boolean}
createApp({components:{AnalysisMode,RiskView,EnterpriseCopilot,RecentActivity,TrendChart,AgentShare,MicrosoftHistory,DialogueView},setup(){
const agentSummary=ref({groups:[] as {source:string,session:string}[],loading:true,error:false})
function updateSummary(next:Partial<typeof agentSummary.value>){
 agentSummary.value={...agentSummary.value,...next}
}
const data=ref<Row[]>([]),q=ref(''),mode=ref(''),status=ref('正在连接'),focus=ref('')
async function load(){
try{
const r=await fetch('/events')
if(!r.ok)throw Error()
const rows:Row[]=await r.json()
const history=new Map<string,number[]>()
for(const e of rows.sort((a,b)=>a.time-b.time)){
const k=e.user+'/'+e.session
const times=e.ok?[]:[...(history.get(k)||[]),e.time].slice(-3)
e.alarm=times.length===3&&e.time-times[0]<=300000
history.set(k,times)
}
data.value=rows.reverse()
status.value='本机同步于 '+new Date().toLocaleTimeString()
}catch{status.value='连接失败 · 显示上次数据'}
}
load()
setInterval(load,5000)
const ms=copilotActivity()
const originFilter=ref('')
const fromAgent=(e:{source?:string})=>!originFilter.value||(originFilter.value==='ms'?isMicrosoft(e.source):originFilter.value==='personal'?personal.includes(e.source):(e.source||'codex')===originFilter.value)
const combinedEvents=computed<Row[]>(()=>[...data.value,...ms.items.value.events].sort((a,b)=>(b.time||0)-(a.time||0)))
const rows=computed(()=>combinedEvents.value.filter(e=>fromAgent(e)&&(!focus.value||focus.value===e.user+'/'+e.session)&&[e.user,e.session,e.sessionTitle?.trim()||'未提供标题',e.tool,e.model||'',sourceText(e),e.chatStatus||''].some(x=>x.toLowerCase().includes(q.value.trim().toLowerCase()))&&(!mode.value||(!e.chat&&(mode.value==='fail'?!e.ok:e.alarm)))))
const sandbox=location.port==='17870'
const riskView=ref<any>(null),openRisks=ref(0),messageId=ref('')
const native=sandbox||location.port==='17862',info=ref<any>({}),msg=ref(''),busy=ref(false)
type UsageRow=ChatMeta & {source?:string,id:string,user:string,session:string,model:string|null,time:number,input:number|null,output:number|null,cached:number|null,reasoning:number|null,total:number|null}
const responses=ref<UsageRow[]>([])
const usageError=ref(false)
const fmt=(value:number|null|undefined)=>value==null?'—':value.toLocaleString('zh-CN')
function summarize(list:UsageRow[]){
 const sum=(key:'total'|'input'|'output'|'cached'|'reasoning')=>{
  let result:number|null=null
  for(const item of list)if(item[key]!=null)result=(result??0)+item[key]!
  return result
 }
 return {count:list.length,total:sum('total'),input:sum('input'),output:sum('output'),cached:sum('cached'),reasoning:sum('reasoning')}
}
async function fetchUsage(){
 try{
  const res=await fetch('/usage',{cache:'no-store'})
  if(!res.ok)throw Error()
  responses.value=await res.json()
  usageError.value=false
 }catch{usageError.value=true}
}
const allUsage=computed<UsageRow[]>(()=>[...responses.value,...ms.items.value.usage].sort((a,b)=>(b.time||0)-(a.time||0)))
const bySession=computed(()=>{
 const groups=new Map<string,UsageRow[]>()
 for(const item of allUsage.value){
  const key=item.user+'/'+item.session
  if(!groups.has(key))groups.set(key,[])
  groups.get(key)!.push(item)
 }
 return groups
})
const sessionTotals=computed(()=>new Map(Array.from(bySession.value,([key,items])=>[key,summarize(items)])))
const selectedUsage=computed(()=>bySession.value.get(selected.value)||[])
const matchedUsage=computed(()=>allUsage.value.filter(r=>fromAgent(r)&&(!selected.value||r.user+'/'+r.session===selected.value)&&[r.session,r.model||'',r.user,sourceText(r)].some(v=>v.toLowerCase().includes(term.value.trim().toLowerCase()))))
const amounts=computed(()=>summarize(matchedUsage.value))
const chatAmounts=computed(()=>summarize(matchedUsage.value.filter(r=>r.chat)))
const reportedAmounts=computed(()=>summarize(matchedUsage.value.filter(r=>!r.chat)))
const chatCoverage=computed(()=>matchedUsage.value.reduce((n,r)=>r.chat?n+(r.all||0)-(r.counted||0):n,0))
const displayUser=(e:ChatMeta & {user:string,source?:string})=>e.chat&&e.source!==enterprise?'—':e.user
const recordTime=(t:number)=>t?stamp(t):'时间未知'
const totals=computed(()=>summarize(allUsage.value))
const usageLink=(id:string)=>'#usage?id='+encodeURIComponent(id)
const usage=computed(()=>native?fmt(totals.value.total):rows.value.some(e=>e.tokens!=null)?fmt(rows.value.reduce((n,e)=>n+(e.tokens??0),0)):'—')
if(native){fetchUsage();setInterval(fetchUsage,5000)}
const desktop=ref<any>({github:{},microsoft:{history:[]}})
const ghBody=ref(false),codexPrompt=ref(false),dialogueRef=ref<any>(null),activityRef=ref<any>(null)
async function setCodexBody(){
 if(busy.value)return
 const on=!info.value.content
 if(on&&!codexPrompt.value)return
 busy.value=true
 try{
 const response=await localPost('/dialogues/codex/'+(on?'on':'off'),on)
 if(!response.ok)throw Error()
 msg.value=on?'正文采集已配置，请完全重启 Codex 后发起新对话。':'接收端已停止保存正文。请重启 Codex 让客户端停止发送。'
 codexPrompt.value=false
 }catch{msg.value='配置未能更新，请检查原配置和备份。'}
 finally{busy.value=false;await scan()}
}
const clientBusy=ref(''),clientMessage=ref(''),clientError=ref(''),clientOffline=ref(false)
const provider=ref<any>(null),providerMessage=ref(''),peek=ref(false)
const sourceText=(row:{source?:string})=>{
 if(!native)return '模拟'
 switch(row.source){
  case 'github-copilot':return 'GitHub Copilot'
  case 'microsoft-copilot':
  case 'microsoft-copilot-uia':return 'Copilot 个人版 · 桌面'
  case 'microsoft-copilot-csv':return 'Copilot 个人版 · CSV'
  case enterprise:return 'Copilot 企业版'
  case undefined:
  case 'codex':return 'Codex'
  default:return row.source||'未知来源'
 }
}
const ghState=computed(()=>{
 const c=desktop.value.github
 if(clientOffline.value)return '无法获取状态'
 if(c.installed==null)return '检查中'
 if(!c.enabled)return c.installed?'未接入':'未发现程序'
 if(!c.last)return '等待首次上报'
 return '已收到上报'
})
const msState=computed(()=>{
 const c=desktop.value.microsoft
 if(clientOffline.value||c.error)return '检测失败'
 if(c.installed==null)return '检查中'
 return c.enabled?(c.active?'已开启，运行中':'已开启，未运行'):c.installed?'未启用':'未发现程序'
})
const localPost=(url:string,content=false)=>fetch(url,{method:'POST',headers:{'X-Audit-Action':'local','X-Audit-Content':content?'yes':'no'}})
let clientGeneration=0
async function readClients(){
 if(sandbox)return
 const version=++clientGeneration
 try{
  const r=await fetch('/desktop/status',{cache:'no-store'})
  if(!r.ok)throw Error()
  const result=await r.json()
  if(version===clientGeneration){desktop.value=result;clientOffline.value=false}
 }catch{if(version===clientGeneration)clientOffline.value=true}
}
if(native){readClients();setInterval(()=>{if(!clientBusy.value)readClients()},10000)}
async function changeClient(id:string){
 if(clientBusy.value)return
 const action=desktop.value[id].enabled?'disconnect':'connect'
 clientBusy.value=id
 clientGeneration++
 clientMessage.value=clientError.value=''
 try{
  const response=await localPost('/desktop/'+id+'/'+action,id==='github'&&action==='connect'&&ghBody.value)
  const value=await response.json()
  if(!response.ok){clientError.value=value.error||'操作失败，请刷新状态后重试。';return}
  desktop.value=value
  if(id==='github')ghBody.value=false
  clientMessage.value=action==='disconnect'?'审计已停止，历史记录保留。下次可从此处重新接入。':id==='github'?'已请求启动。请在 GitHub Copilot 中完成登录并执行一次任务。':'已开启运行状态记录。'
 }catch{clientError.value='无法连接本机审计服务，请检查系统状态。'}
 finally{clientBusy.value='';await readClients()}
}
async function showProvider(){
 peek.value=!peek.value
 provider.value=null
 providerMessage.value=''
 if(!peek.value)return
 try{
  const r=await localPost('/desktop/provider')
  if(!r.ok)throw Error()
  const next=(await r.json()).provider
  if(!peek.value)return
  provider.value=next
  if(!provider.value)providerMessage.value='没有可安全显示的接口配置。'
 }catch{providerMessage.value='读取接口信息失败。'}
}
async function copyField(value:string,label:string){
 try{await navigator.clipboard.writeText(value);providerMessage.value=label+'已复制。'}
 catch{providerMessage.value='请选择上面的文字手动复制。'}
}
async function scan(){
 try{const r=await fetch('/status');if(!r.ok)throw Error();info.value=await r.json()}catch{msg.value='无法读取接入状态'}
}
async function change(action:string){
 busy.value=true
 try{const r=await fetch('/'+action,{method:'POST',headers:{'X-Audit-Action':'local'}})
 msg.value=r.ok?'配置已更新，请完全退出并重新打开 Codex。':'配置已变化或无法写入，请检查备份。'
 }finally{busy.value=false;await scan()}
}
if(native){scan();setInterval(scan,10000)}
const preview=ref(false),scanning=ref(false)
async function rescan(){scanning.value=true;msg.value='';await Promise.all([scan(),readClients()]);scanning.value=false;if(!msg.value)msg.value='扫描完成 '+new Date().toLocaleTimeString()}
const policy=ref<any>({}),draft=ref(''),sample=ref(''),result=ref(''),notice=ref('')
async function policyAction(action='status'){
try{
const r=await fetch('/rules/'+action,action==='status'?{}:{method:'POST',headers:{'X-Audit-Action':'local'},body:JSON.stringify(action==='save'?draft.value.split(/\r?\n/).filter(x=>x.trim()):sample.value)})
if(!r.ok)throw Error()
const v=await r.json()
if(action==='test'){result.value=v.matched.join('、')||'未命中';sample.value='';return}
if(!policy.value.words||action==='save')draft.value=v.words.join('\n')
policy.value=v
if(action==='save')notice.value='已保存'
}catch{notice.value='操作失败，请检查服务与词表长度';policy.value.online=false}
}
if(native){policyAction();setInterval(()=>policyAction(),10000)}
const menu=[
 ['overview','审计总览','M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
 ['events','调用记录','M5 3h14v18H5zM9 8h6M9 12h6M9 16h4'],
 ['sessions','会话追溯','M3 4h18v13H9l-6 4zM7 9h10M7 13h6'],
 ['alerts','告警中心','M12 3 2 21h20zM12 9v5m0 3v.5'],
 ['usage','Token 用量','M4 20V10h4v10zm6 0V4h4v16zm6 0V7h4v13z'],
 ['dialogues','对话审计','M3 4h18v13H9l-6 4zM7 9h10M7 13h6'],
 ['history','对话导入','M5 3h9l5 5v13H5zM14 3v6h5M12 11v7m-3-3 3 3 3-3'],
 ['tools','工具接入','M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4'],
 ['rules','敏感规则','M12 2 3 6v6q0 6 9 10 9-4 9-10V6zM8 12l3 3 5-6'],
 ['health','系统状态','M2 12h5l3-8 4 16 3-8h5']
].filter(([name],i)=>sandbox?!['tools','history','health','rules'].includes(name):native||i<4)
const route=ref('overview'),term=ref(''),selected=ref(''),clock=ref(Date.now())
const showEnterprise=ref(false)
function navigate(){
 if(peek.value){peek.value=false;provider.value=null;providerMessage.value=""}
 const [slug,sid]=location.hash.slice(1).split('?')
 route.value=menu.find(m=>m[0]===slug)?.[0]||'overview'
 selected.value=new URLSearchParams(sid).get('id')||''
 messageId.value=new URLSearchParams(sid).get('message')||''
 const src=new URLSearchParams(sid).get('source')||''
 originFilter.value=['events','usage','dialogues'].includes(route.value)&&['ms','personal',enterprise,...personal].includes(src)?src:''
 showEnterprise.value=route.value==='tools'&&new URLSearchParams(sid).get('demo')==='enterprise'
 q.value=term.value=focus.value=mode.value=''
 document.title=menu.find(m=>m[0]===route.value)![1]+' | 乾元ai编程审计'
 window.scrollTo(0,0)
}
window.addEventListener('hashchange',navigate)
navigate()
if(native){
 void ms.refresh()
 setInterval(()=>{if(!document.hidden)void ms.refresh()},5000)
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void ms.refresh()})
}
setInterval(()=>clock.value=Date.now(),30000)
const link=(e:Row|UsageRow)=>e.chatKey?'#dialogues?id='+encodeURIComponent(e.chatKey):'#sessions?id='+encodeURIComponent(e.user+'/'+e.session)
const stamp=(t:number)=>new Date(t).toLocaleString('zh-CN',{hour12:false})
const alerts=computed(()=>data.value.filter(e=>e.alarm))
const sessions=computed(()=>{
 const groups=new Map<string,{id:string,list:Row[],latest:Row|UsageRow,failed:number}>()
 for(const e of combinedEvents.value){
   const id=e.user+'/'+e.session
  if(!groups.has(id))groups.set(id,{id,list:[],latest:e,failed:0})
  const group=groups.get(id)!
  group.list.push(e)
  if(!e.chat&&!e.ok)group.failed++
 }
 for(const [id,items] of bySession.value){
  const latest=items[0]
  const group=groups.get(id)
  if(!group)groups.set(id,{id,list:[],latest,failed:0})
  else if(latest.time>group.latest.time)group.latest=latest
 }
 return [...groups.values()].sort((a,b)=>b.latest.time-a.latest.time)
})
const timeline=computed(()=>sessions.value.find(s=>s.id===selected.value)?.list.slice().reverse()||[])
const bars=computed(()=>{
 const hour=3600000,end=Math.floor(clock.value/hour)*hour
 const a=Array.from({length:24},(_,i)=>({t:end-(23-i)*hour,n:0,bad:0}))
 for(const e of data.value){const b=a[Math.floor((e.time-a[0].t)/hour)];if(b){b.n++;if(!e.ok)b.bad++}}
 const max=Math.max(1,...a.map(b=>b.n))
 return a.map(b=>({...b,height:b.n/max*100}))
})
const visible=computed(()=>route.value==='alerts'?alerts.value:rows.value)
function refresh(){riskView.value?.refresh();if(native)void ms.refresh(true);activityRef.value?.refresh();dialogueRef.value?.fetchPage();load();if(native){fetchUsage();scan();readClients();policyAction()}}
return {sandbox,riskView,openRisks,messageId,showEnterprise,enterprise,originFilter,msFailed:ms.failure,msLoading:ms.loading,displayUser,chatCoverage,chatAmounts,reportedAmounts,recordTime,agentSummary,updateSummary,responses,activityRef,dialogueRef,ghBody,codexPrompt,setCodexBody,desktop,clientBusy,clientMessage,clientError,clientOffline,ghState,msState,changeClient,sourceText,peek,showProvider,copyField,provider,providerMessage,fmt,matchedUsage,usageError,sessionTotals,usageLink,selectedUsage,amounts,refresh,menu,route,term,selected,stamp,link,sessions,alerts,timeline,bars,visible,data,policy,draft,sample,result,notice,policyAction,preview,scanning,rescan,native,info,msg,busy,change,scan,rows,q,mode,status,focus,usage}
},template:`<aside><a class="brand" href="#overview"><span class="wordmark" role="img" aria-label="乾元数创"></span><span>乾元ai编程审计</span></a>
<nav><a v-for="m in menu" :key="m[0]" :href="'#'+m[0]" :aria-current="route===m[0]?'page':undefined"><svg width="19" height="19" viewBox="0 0 24 24"><path :d="m[2]"/></svg>{{m[1]}}<small v-if="m[0]==='alerts'&&(alerts.length+openRisks)">{{alerts.length+openRisks}}</small></a></nav><footer>{{sandbox?'隔离演示':native?'本机工作区':'模拟数据'}}<br>{{sandbox?'仅使用虚构数据':native?'127.0.0.1:17862':'仅供演示'}}</footer></aside>
<div class="workspace" :class="{'is-overview':route==='overview'}"><header><div class="wrap bar"><strong>管理后台</strong><span> / </span>{{menu.find(m=>m[0]===route)[1]}}<span class="sync">{{status}}</span></div></header>
<div class="wrap body"><div class="bar title"><h1>{{menu.find(m=>m[0]===route)[1]}}</h1><span v-if="!native">模拟调用，仅用于测试告警</span><button v-if="route==='tools'" @click="rescan" :disabled="scanning">{{scanning?'扫描中…':'重新扫描'}}</button><button v-else-if="route!=='history'" @click="refresh">刷新数据</button></div>
<p class="qy-demo" v-if="sandbox">本机演示使用虚构数据。重启演示后，处置记录会重置。</p>
<risk-view v-if="native&&(route==='overview'||route==='alerts')" :key="route" ref="riskView" :overview="route==='overview'" :source-text="sourceText" :stamp="stamp" :focus-id="selected" @count="openRisks=$event"></risk-view>
<dialogue-view v-if="native&&route==='dialogues'" ref="dialogueRef" :key="selected+originFilter+messageId" :target-message="messageId" :initial="selected" :initial-source="originFilter===enterprise?enterprise:''"></dialogue-view><template v-if="native&&route==='history'"><p class="explain">这里管理个人版的桌面采集和 CSV 导入。<a href="#tools?demo=enterprise">查看企业版接入</a></p><microsoft-history></microsoft-history></template><template v-if="route==='tools'"><section class="clients" aria-label="Copilot 接入">
<div class="client-head"><h2>Copilot 接入</h2><span>独立控制，退出后保留历史记录</span></div>
<p v-if="clientOffline" role="alert" class="bad">无法读取接入状态。请确认本机审计服务已启动。</p>
<article class="client-entry">
<div class="client-text"><h3>GitHub Copilot <span :class="{online:desktop.github.enabled&&desktop.github.last&&!clientOffline}">{{ghState}}</span></h3>
<p>记录工具、结果、耗时、模型和 Token。正文保存需单独授权。</p>
<p v-if="desktop.github.last">最近上报 {{stamp(desktop.github.last)}}　<a href="#usage">用量明细</a>　<a href="#events">调用记录</a></p>
<p v-else>{{desktop.github.enabled?'请在 GitHub Copilot 中发起一次模型请求，收到后这里会显示时间。':'先完全退出 GitHub Copilot，再从这里启动。重启审计服务或超过 14 天后要重新接入。'}}</p>
</div>
<button class="client-toggle" :disabled="!!clientBusy||clientOffline||(!desktop.github.installed&&!desktop.github.enabled)" @click="changeClient('github')">{{clientBusy==='github'?'处理中…':desktop.github.enabled?'退出审计':'接入并启动'}}</button>
<div class="capture-choice">
<label v-if="!desktop.github.enabled"><input type="checkbox" v-model="ghBody" :disabled="!!clientBusy">本次启动允许保存用户提问和助手回复</label>
<strong v-else>{{desktop.github.content?"正文已授权，可退出审计停止":"本次仅采集元数据"}}</strong>
<a href="#dialogues">查看对话</a>
<p v-if="desktop.github.enabled">切换采集范围时先退出审计并关闭 GitHub Copilot，再按所选范围接入。历史记录保留。</p>
<p v-if="ghBody||desktop.github.content">客户端可能向本机发送工具参数和结果。系统仅将未命中规则的用户和助手正文以明文保存在本机，规则可能漏检。</p>
</div>
<div class="provider-guide">
<button class="show-provider" :aria-expanded="peek" @click="showProvider">{{peek?'收起模型设置':'使用 Codex 的模型接口'}} {{peek?'−':'＋'}}</button>
<div v-if="peek">
<p>打开 GitHub Copilot 的 Settings → Model providers → Add provider，选择 OpenAI 兼容服务。密钥只在客户端填写。模型是否可用以实际调用为准。</p>
<template v-if="provider">
<div class="field"><span>接口地址</span><code>{{provider.baseUrl}}</code><button @click="copyField(provider.baseUrl,'地址')">复制地址</button></div>
<div class="field"><span>模型名称</span><code>{{provider.model}}</code><button @click="copyField(provider.model,'模型')">复制模型名</button></div>
<p>Codex 当前使用 {{provider.wire}} 协议。退出审计后，已添加的提供商仍可在客户端管理。</p>
</template>
<p role="status">{{providerMessage}}</p>
</div></div></article>
<article class="client-entry">
<div class="client-text"><h3>Microsoft Copilot · 个人版 <span :class="{online:desktop.microsoft.enabled&&!clientOffline}">{{msState}}</span></h3>
<p>仅记录本机进程的运行状态变化，每 15 秒检查一次。后台运行不代表用户正在对话。</p>
<p><a class="ms-link" href="#history">接入或退出桌面对话采集</a>　对话采集与运行记录分别授权。</p></div>
<button class="client-toggle" :disabled="!!clientBusy||clientOffline||(!desktop.microsoft.installed&&!desktop.microsoft.enabled)" @click="changeClient('microsoft')">{{clientBusy==='microsoft'?'处理中…':desktop.microsoft.enabled?'退出运行记录':'开启运行记录'}}</button>
<details v-if="desktop.microsoft.history.length" class="runtime-list"><summary>最近运行记录</summary>
<div v-for="item in desktop.microsoft.history" class="line"><time>{{stamp(item.time)}}</time><strong>{{item.state==='running'?'检测到运行':item.state==='off'?'关闭记录':'未检测到运行'}}</strong></div>
</details>
</article>
<enterprise-copilot :start-demo="showEnterprise" @synced="refresh"></enterprise-copilot>
<p v-if="clientMessage||clientError" role="status" :class="{bad:clientError}" class="client-feedback">{{clientError||clientMessage}}</p>
</section><section class="hero">
<div><div class="bar"><i>›_</i><h2>Codex</h2><small>{{info.state||'检测中'}}</small></div>
<p>{{info.file}}</p>
<div class="actions"><button class="primary" v-if="info.state==='可接入'" :disabled="busy" @click="change('connect')">备份并接入 Codex</button><button v-if="info.state==='已配置'" :disabled="busy" @click="change('disconnect')">断开接入</button><button class="ghost" @click="preview=!preview" :aria-expanded="preview">{{preview?'收起配置':'查看配置'}} {{preview?'−':'＋'}}</button></div></div>
<div class="signal"><svg viewBox="0 0 320 72" aria-hidden="true"><path stroke="#505050" stroke-dasharray="4 5" fill="none" d="M32 38H288"/><path :stroke="info.state==='已配置'?'#ffffff':'#505050'" stroke-width="2" fill="none" d="M32 38H70l6-9 8 20 9-34 9 23H160"/><path v-if="info.last" stroke="#ffffff" stroke-width="2" fill="none" d="M160 38H210l8-12 8 24 8-12H288"/><g v-for="(active,j) in [info.state==='可接入'||info.state==='已配置',info.state==='已配置',!!info.last]" :transform="'translate('+(32+j*128)+' 38)'"><circle r="15" :fill="active?'#333333':'#333333'"/><circle r="7" :fill="active?'#ffffff':'#bcbcbc'"/></g></svg><div class="steps"><span>发现配置</span><span>写入配置</span><span>收到上报</span></div><div class="signal-status">{{info.last?'最近上报 '+new Date(info.last).toLocaleString():info.state==='已配置'?'等待首次上报':'尚未收到上报'}}</div></div>
<div v-if="info.state==='已配置'" class="capture-choice wide">
<label v-if="!info.content"><input v-model="codexPrompt" type="checkbox">允许将 Codex 提问和回复保存在本机</label>
<strong v-else>已授权保存 Codex 正文</strong>
<button :disabled="busy||(!info.content&&!codexPrompt)" @click="setCodexBody">{{info.content?"关闭正文采集":"启用正文采集"}}</button>
<a href="#dialogues">查看对话</a>
<p>重启 Codex 后生效。按同轮问答脱敏，未配对时仅留元数据。可见文字以明文保存，规则可能漏检。</p>
</div>
<div class="wide" v-if="preview"><p>保存工具元数据和用量。{{info.content?"已允许上报提问和回复。":"正文上报已关闭。"}}接入前会在配置文件旁创建 .ai-audit.bak 备份。</p><pre>{{info.block}}</pre></div>
<div class="wide" role="status" v-if="msg">{{msg}}</div></section>
<details open><summary>本机扫描结果　{{info.tools?.length||0}} 款工具<span>其他工具仅检测安装情况</span></summary><div class="tools"><div v-for="t in info.tools"><strong>{{t[0]}}</strong><p>{{t[1]}}</p></div></div></details></template><template v-if="route==='rules'"><analysis-mode></analysis-mode><details class="privacy" open><summary>敏感规则管理　<small>{{policy.online?'Collector 在线':'Collector 未连接'}}</small><span>本次运行命中 {{Object.values(policy.hits||{}).reduce((a,b)=>a+b,0)}} 次</span></summary>
<div class="rulebody"><div><h3>审计字段保护</h3><p>下列数字统计工具字段。对话另行检测商业机密、保密措辞、谈判金额和个人信息。姓名、地址等可局部遮盖，商业机密整轮隐藏。</p><div class="hit" v-for="(n,k) in policy.hits"><strong>{{k}}</strong><b>{{n}}</b></div></div>
<div><label>内部敏感词，每行一个<textarea rows="3" v-model="draft" placeholder="输入项目代号等内部词语"></textarea></label><button @click="policyAction('save')">保存词表</button> {{notice}}
<label>按当前模式测试，仅填写虚构样本。集中模式会发送至内网。<input v-model="sample" placeholder="请使用虚构样本" type="password"></label><button @click="policyAction('test')">测试规则</button><output>{{result}}</output></div></div></details></template><main v-if="route==='overview'"><div class="metrics"><div v-for="(v,j) in [data.length,data.filter(e=>!e.ok).length,alerts.length,usage]" :class="{warn:v&&j===1,alarm:v&&j===2}"><svg viewBox="0 0 24 24"><path :d="['M2 12h5l3-8 4 16 3-8h5','M12 2a10 10 0 1 0 .01 0 M9 9l6 6m0-6-6 6','M12 3 2 21h20L12 3Zm0 6v5m0 3v.5','M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10'][j]"/></svg>{{['工具调用','调用失败','连续失败告警','Token 合计'][j]}}<b>{{v}}</b><a v-if="native&&j===3" href="#usage">查看明细</a></div></div>
</main><template v-if="route==='overview'">
<div class="columns" :class="{'overview-charts':native}">
<trend-chart :bars="bars"></trend-chart>
<agent-share v-if="native" v-bind="agentSummary"></agent-share>
<article class="audit-overview"><h2>审计概况</h2><a class="line" href="#sessions">{{native?'调用及用量会话':'会话数'}} <strong>{{sessions.length}}</strong></a><a class="line" href="#alerts">连续失败告警 <strong>{{alerts.length}}</strong></a><a class="line" v-if="native" href="#tools">Codex <strong>{{info.state||'检测中'}}</strong></a><a class="line" v-if="native" href="#health">Collector <strong>{{policy.online?'在线':'未连接'}}</strong></a></article></div>
<recent-activity ref="activityRef" @summary="updateSummary" :events="data" :responses="responses" :native="native" :source-text="sourceText" :stamp="stamp" :link="link" :usage-link="usageLink" :totals="sessionTotals" :fmt="fmt"></recent-activity></template>
<p v-if="native&&usageError" class="bad explain" role="alert">用量同步失败，当前显示上次读取的结果。请刷新重试。</p>
<p v-if="native&&['events','usage'].includes(route)&&(msFailed||msLoading)" class="explain" role="status">{{msFailed?'Copilot 对话暂时无法读取，将自动重试。':'正在读取 Copilot 对话并计算 Token…'}}</p>
<template v-if="route==='usage'">
<main>
<div class="filters">
<select v-if="native" v-model="originFilter" aria-label="按 AI 工具筛选"><option value="">全部 AI 工具</option><option value="ms">Microsoft Copilot 全部</option><option value="personal">Copilot 个人版</option><option value="microsoft-copilot-csv">个人版 · CSV</option><option value="microsoft-copilot-uia">个人版 · 桌面</option><option :value="enterprise">Copilot 企业版</option><option value="codex">Codex</option><option value="github-copilot">GitHub Copilot</option></select>
<input aria-label="搜索用量" type="search" v-model="term" placeholder="搜索来源、会话、模型或用户">
<a v-if="selected" href="#usage">取消会话筛选</a><button v-if="term" @click="term=''">清空搜索</button>
<strong>{{amounts.count}} 条用量记录</strong></div>
<div class="token-strip"><div>Token 合计<b>{{fmt(amounts.total)}}</b></div><div>输入<b>{{fmt(amounts.input)}}</b>其中缓存 {{fmt(amounts.cached)}}</div><div>输出<b>{{fmt(amounts.output)}}</b>其中推理 {{fmt(amounts.reasoning)}}</div></div>
<p class="token-note"><span v-if="reportedAmounts.count">客户端上报 {{fmt(reportedAmounts.total)}} Token。 </span><span v-if="chatAmounts.count">Microsoft Copilot 正文 {{fmt(chatAmounts.total)}} Token（本地计数）<span v-if="chatCoverage">，{{chatCoverage}} 条消息缺少可计数正文</span>。微软未提供计费用量。</span><span v-if="reportedAmounts.count">缓存已含在输入中，推理已含在输出中。</span> 缺失值显示为“—”。</p>
<div class="scroll"><table class="token-table"><thead><tr><th>记录时间</th><th>模型或计数方式</th><th>输入</th><th>其中缓存</th><th>输出</th><th>其中推理</th><th>总计</th><th>会话</th></tr></thead>
<tbody><tr v-for="r in matchedUsage" :key="(r.source||'codex')+'/'+r.id" :data-source="r.source||'codex'"><td>{{recordTime(r.time)}}</td><td>{{r.chat?'正文 Token':r.model||'—'}}<br><small>{{sourceText(r)}}</small><small v-if="r.chat&&r.counted!==r.all"> · 部分正文不可用</small></td><td>{{fmt(r.input)}}</td><td>{{fmt(r.cached)}}</td><td>{{fmt(r.output)}}</td><td>{{fmt(r.reasoning)}}</td><td><strong>{{fmt(r.total)}}</strong></td><td><a :href="link(r)" :title="r.session">{{r.session.length>14?r.session.slice(0,8)+'…'+r.session.slice(-4):r.session}}</a></td></tr></tbody></table></div>
<p v-if="!matchedUsage.length" class="empty">{{term||selected?'没有匹配的用量记录':'等待客户端上报首条响应的 Token 用量'}}</p>
</main></template>
<main v-if="route==='health'"><div class="pad"><h2>本机采集链路</h2>
<div class="line">审计接口 <strong>{{status}}</strong></div><div class="line">Codex 配置 <a href="#tools">{{info.state}}</a></div>
<div class="line">GitHub Copilot <a href="#tools">{{ghState}}</a></div><div v-if="desktop.github.last" class="line">GitHub 最近上报 <strong>{{stamp(desktop.github.last)}}</strong></div><div class="line">Copilot 个人版运行记录 <a href="#tools">{{msState}}</a></div><div class="line">Codex 最近上报 <strong>{{info.last?stamp(info.last):'本次运行尚未收到'}}</strong></div>
<div class="line">OpenTelemetry Collector <strong>{{policy.online?'在线':'未连接，使用本地过滤'}}</strong></div>
<div class="line">敏感规则 <a href="#rules">{{policy.words?.length||0}} 个内部词条</a></div></div></main>
<main v-if="route==='sessions'">
<div class="pad" v-if="selected"><a href="#sessions">返回会话列表</a><h3>{{selected}}</h3><a v-if="native" :href="'#dialogues?id='+encodeURIComponent((sessions.find(s=>s.id===selected)?.latest.source||'codex')+'/'+selected.slice(selected.indexOf('/')+1))">查看该会话的对话</a><section v-if="native" class="token-session"><a :href="usageLink(selected)">会话用量明细</a>
<template v-if="selectedUsage.length"><strong>{{fmt(sessionTotals.get(selected)?.total)}} Token</strong><span>输入 {{fmt(sessionTotals.get(selected)?.input)}}</span><span>输出 {{fmt(sessionTotals.get(selected)?.output)}}</span></template>
<span v-else>该会话暂无用量上报</span></section>
<div class="session-trace" v-if="timeline.length">
<table aria-label="会话工具调用">
<thead><tr><th scope="col">时间</th><th scope="col">调用操作</th><th scope="col">结果</th><th scope="col">耗时</th><th scope="col">模型</th></tr></thead>
<tbody><tr class="trace" v-for="e in timeline">
<td><time>{{stamp(e.time)}}</time></td>
<td><strong>{{e.tool}}</strong></td>
<td><span :class="{bad:!e.ok}">{{e.alarm?'连续失败':e.ok?'成功':'失败'}}</span></td>
<td>{{e.ms==null?'—':e.ms+' ms'}}</td>
<td>{{e.model||'—'}}</td>
</tr></tbody>
</table></div><p v-else>此会话暂无工具调用</p></div>
<template v-else><div class="filters"><input type="search" aria-label="查找会话" placeholder="查找用户或会话" v-model="term"></div>
<div class="scroll"><table><thead><tr><th>会话</th><th>AI 工具</th><th>用户</th><th>调用或对话轮次</th><th>失败次数</th><th v-if="native">会话 Token</th><th>最近活动</th></tr></thead><tbody><tr v-for="s in sessions.filter(s=>s.id.toLowerCase().includes(term.trim().toLowerCase()))"><td><a :href="link(s.latest)">{{s.latest.session}}</a></td><td class="audit-app">{{sourceText(s.latest)}}</td><td>{{displayUser(s.latest)}}</td><td>{{s.list.length}}</td><td>{{s.failed}}</td><td v-if="native"><a :href="usageLink(s.id)">{{fmt(sessionTotals.get(s.id)?.total)}}</a></td><td>{{stamp(s.latest.time)}}</td></tr></tbody></table></div><p class="empty" v-if="!sessions.some(s=>s.id.toLowerCase().includes(term.trim().toLowerCase()))">暂无匹配的会话</p></template></main>
<h2 v-if="route==='alerts'&&native">工具连续失败</h2><p class="explain" v-if="route==='alerts'">同一用户在同一会话中，5 分钟内连续失败 3 次会触发告警。点击会话可查看前后操作。</p><main v-if="['events','alerts'].includes(route)"><template v-if="route==='events'"><p v-if="native" class="token-note">Copilot 按对话轮次展示，点击会话查看问答。会话 Token 为累计值，请勿跨行相加。 <a :href="originFilter&&originFilter!=='codex'&&originFilter!=='github-copilot'?'#usage?source='+originFilter:'#usage'">{{originFilter&&originFilter!=='codex'&&originFilter!=='github-copilot'?'查看对应 Copilot 用量':'全部 Token 用量'}}</a></p><div class="filters"><select v-if="native" v-model="originFilter" aria-label="按 AI 工具筛选"><option value="">全部 AI 工具</option><option value="ms">Microsoft Copilot 全部</option><option value="personal">Copilot 个人版</option><option value="microsoft-copilot-csv">个人版 · CSV</option><option value="microsoft-copilot-uia">个人版 · 桌面</option><option :value="enterprise">Copilot 企业版</option><option value="codex">Codex</option><option value="github-copilot">GitHub Copilot</option></select><input v-model="q" type="search" aria-label="搜索调用" placeholder="搜索会话标题、编号、工具、用户或操作"><select aria-label="调用结果" v-model="mode"><option value="">全部结果</option><option value="fail">失败</option><option value="alarm">告警</option></select><button v-if="focus" @click="focus=''">{{focus}} ×</button><button v-if="focus||mode||q||originFilter" @click="q=mode=focus=originFilter=''">清除筛选</button></div>
</template><div class="scroll"><table><thead><tr><th v-for="h in ['时间','AI 工具','用户','会话','操作或对话','结果','耗时','模型',native?'会话 Token（会话累计值）':'Token','记录 ID']">{{h}}</th></tr></thead>
<tbody><tr v-for="e in visible" :key="(e.source||'codex')+'/'+e.id" :data-source="e.source||'codex'"><td>{{recordTime(e.time)}}</td><td class="audit-app">{{sourceText(e)}}</td><td>{{displayUser(e)}}</td>
<td class="event-session">
  <div class="event-session-name" :class="{'is-missing':!e.sessionTitle?.trim()}" :title="e.sessionTitle?.trim()||undefined">
    <small v-if="e.titleSource==='preview'&&e.sessionTitle?.trim()">预览</small>{{e.sessionTitle?.trim()||'未提供标题'}}
  </div>
  <a :href="link(e)" :title="e.session">{{e.chat?e.session.slice(0,8)+'…'+e.session.slice(-8):e.session}}</a>
</td>
<td class="audit-action">{{e.tool}}</td><td><span v-if="e.chat">{{e.chatStatus}}</span><span v-else :class="{bad:!e.ok}">{{e.alarm?'连续失败':e.ok?'成功':'失败'}}</span></td><td>{{e.ms==null?"—":e.ms+" ms"}}</td><td>{{e.model??'—'}}</td><td v-if="native"><a :href="usageLink(e.user+'/'+e.session)" :title="e.chat?'本机按可见对话正文计数，微软未提供计费用量':'本会话累计用量，跨行不重复计算'">{{fmt(sessionTotals.get(e.user+'/'+e.session)?.total)}}</a></td><td v-else>{{fmt(e.tokens)}}</td><td><span :title="e.id">{{e.chat?e.id.slice(0,8)+'…'+e.id.slice(-6):e.id}}</span></td></tr></tbody></table></div><p v-if="!visible.length" class="empty">{{route==='alerts'?'暂无连续失败告警':data.length?'没有匹配的记录，请调整筛选条件':'暂无调用记录'}}　<a v-if="native&&!data.length" href="#tools">检查工具接入</a></p></main></div></div>`}).mount('#app')
