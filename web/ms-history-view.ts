import { ref, computed, onMounted, onUnmounted } from 'vue/dist/vue.esm-bundler.js'
import './ms-history.css'
import {collectPages,csvSnapshot} from './ms-archive-csv.mjs'

import {copilotPorts} from './ms-ports.mjs'
let cached:ReturnType<typeof copilotPorts>|undefined
let recheck=0
function ports(){
 if(!cached||Date.now()>recheck){cached=copilotPorts();recheck=Date.now()+5000}
 return cached
}
const labels:Record<string,string>={user:'用户',assistant:'Copilot',unknown:'未知'}
const statsLabels:Record<string,string>={count:'新增消息',restored:'补回正文',questions:'提问',answers:'回复',duplicates:'重复',flagged:'规则命中',undated:'时间缺失',skipped:'已跳过'}
const formatTime=(t:number|null)=>t==null?'时间未知':new Date(t).toLocaleString('zh-CN',{hour12:false})
async function request(route:string,form?:{file:File,keep:boolean,proof?:string}){
 const headers:Record<string,string>={'X-Audit-Action':'local'}
 if(form){
  headers['Content-Type']='text/csv'
  headers['X-Keep-Text']=form.keep?'yes':'no'
  if(form.proof)headers['X-Preview']=form.proof
 }
 let result
 try{
  result=await fetch((await ports()).archive+route,{method:form?'POST':'GET',headers,body:form?.file,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'})
 }catch{throw Error('本地导入服务暂时无法连接，请检查审计服务后重试。')}
 const json=await result.json()
 if(!result.ok)throw Error(json.error||'操作未完成，请重新预览。')
 return json
}

export default {
 setup(){
  const picker=ref<HTMLInputElement|null>(null), file=ref<File|null>(null)
  const keep=ref(true), preview=ref<any>(null), busy=ref(false), message=ref(''), error=ref('')
  const archive=ref<any>({items:[],page:1,pages:1,total:0,summary:{count:0,flagged:0}})
  const role=ref(''), hits=ref(false), group=ref(''), fetching=ref(false), listError=ref('')
  const inputLabel=computed(()=>file.value?file.value.name:'选择 Microsoft Copilot 导出的 CSV')
  let seq=0
  async function refresh(page=1){
    const id=++seq
    listError.value=''
    fetching.value=true
    const filters=new URLSearchParams({page:String(page),role:role.value,hits:hits.value?'1':'0',session:group.value})
    try{
      const result=await request('/messages?'+filters)
      if(id===seq)archive.value=result
    }catch(e){if(id===seq)listError.value=(e as Error).message}
    finally{if(id===seq)fetching.value=false}
  }
  function invalidate(){
    preview.value=null
    message.value=error.value=''
  }
  function choose(){
    invalidate()
    file.value=picker.value?.files?.[0]||null
    if(file.value&&(!/\.csv$/i.test(file.value.name)||!file.value.size||file.value.size>16777216)){
      file.value=null
      if(picker.value)picker.value.value=''
      error.value='请选择不超过 16 MB 的非空 CSV 文件。'
    }
  }
  function cancel(){
    invalidate()
    keep.value=true
    file.value=null
    if(picker.value)picker.value.value=''
  }
  async function submit(confirm=false){
    const chosen=file.value
    if(!chosen||busy.value||(confirm&&!preview.value?.count&&!preview.value?.restored&&!preview.value?.redacted))return
    busy.value=true
    error.value=message.value=''
    try{
      const stats=await request(confirm?'/commit':'/preview',{file:chosen,keep:keep.value,proof:confirm?preview.value.fingerprint:undefined})
      if(confirm){
        cancel()
        message.value='新增 '+stats.count+' 条消息，补充脱敏 '+(stats.redacted||0)+' 条，跳过重复 '+stats.duplicates+' 条，保存正文 '+stats.savedText+' 条。'
        role.value=group.value=''
        hits.value=false
        await refresh()
      }else preview.value=stats
    }catch(e){preview.value=null;error.value=(e as Error).message}
    finally{busy.value=false}
  }
  function setGroup(key:string){
    group.value=key
    hits.value=false
    role.value=''
    refresh()
  }
  const sync=ref<any>({phase:'off',active:false,last:null,interval:60,keep:false})
  const target=ref('chat'),interval=ref(15),pending=ref(false),syncError=ref(''),syncReady=ref(false)
  const syncLabel:Record<string,string>={off:'已停止',opening:'正在打开',login:'等待登录',locating:'查找导出入口',exporting:'正在导出',waiting:'等待下一轮',retrying:'网络重试中',paused:'已暂停'}
  const showBody=ref(true),background=ref(true)
  let timer:ReturnType<typeof setInterval>|undefined
  let generation=0
  async function syncRequest(action=''){
    if(pending.value)return
    const rev=++generation
    if(action)pending.value=true
    try{
      const suffix=action==='start'?'/start?target='+target.value+'&seconds='+interval.value+'&keep='+(showBody.value?'yes':'no')+'&background='+(background.value?'yes':'no'):action?'/'+action:''
      const options:RequestInit={headers:{'X-Audit-Action':'local'},cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}
      const root=(await ports()).archive
      const state=await fetch(root+'/sync',options)
      if(!state.ok)throw Error()
      const current=await state.json()
      if(!current.target&&action!=='stop'){
        if(rev!==generation)return
        sync.value=current
        syncReady.value=false
        syncError.value='当前服务仍在运行旧版脚本。重启乾元审计服务后可启用新版自动同步。'
        return
      }
      const response=action?await fetch(root+'/sync'+suffix,{...options,method:'POST'}):null
      if(response&&!response.ok)throw Error()
      const v=response?await response.json():current
      if(action!=='stop'&&!['chat','apps'].includes(v.target))throw Error()
      if(rev!==generation)return
      syncError.value=''
      syncReady.value=true
      const updated=v.last&&(v.last.count||v.last.restored||v.last.redacted)&&v.last.at!==sync.value.last?.at
      if(v.active){target.value=v.target;interval.value=v.interval;showBody.value=v.keep;background.value=!!v.background}
      sync.value=v
      if(updated)await refresh(group.value?archive.value.page:1)
    }catch{if(rev===generation)syncError.value='无法读取同步状态。请检查本机导入服务，或关闭独立 Edge 窗口停止同步。'}
    finally{if(action)pending.value=false}
  }
  onMounted(()=>{refresh();syncRequest();timer=setInterval(()=>syncRequest(),2000)})
  onUnmounted(()=>{clearInterval(timer);generation++;seq++;file.value=null;preview.value=null})
  const live=ref<any>({active:false,phase:'checking',count:0})
  const liveKeep=ref(false),liveBusy=ref(false),liveError=ref('')
  const liveLabels:Record<string,string>={checking:'检查中',off:'未接入',starting:'正在接入',ready:'正在采集',generating:'等待回复完成',closed:'等待客户端',multiple:'请保留一个窗口',noChat:'等待聊天窗口',unavailable:'窗口不可读',error:'读取失败，正在重试'}
  let liveTimer:ReturnType<typeof setInterval>|undefined,liveVersion=0
  async function liveRequest(action='status'){
    if(liveBusy.value)return
    const revision=++liveVersion
    const writing=action!=='status'
    if(writing)liveBusy.value=true
    try{
      const suffix=action==='start'?'start?keep='+(liveKeep.value?'yes':'no'):action
      const response=await fetch((await ports()).desktop+'/'+suffix,{method:writing?'POST':'GET',
        headers:{'X-Audit-Action':'local'},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(4500)})
      if(!response.ok)throw Error()
      const next=await response.json()
      if(revision!==liveVersion)return
      const changed=next.last&&live.value.last!==next.last
      live.value=next
      if(next.active)liveKeep.value=next.keep
      liveError.value=''
      if(changed)await refresh(group.value?archive.value.page:1)
    }catch{
      if(revision===liveVersion)liveError.value='无法连接桌面采集服务，请检查乾元审计是否正在运行。'
    }finally{if(writing)liveBusy.value=false}
  }
  onMounted(()=>{liveRequest();liveTimer=setInterval(()=>liveRequest(),1200)})
  onUnmounted(()=>{clearInterval(liveTimer);liveVersion++})
  const exporting=ref(false),exportMessage=ref('')
  async function exportArchive(){
    if(exporting.value)return
    exporting.value=true
    exportMessage.value=''
    try{
      const items=await collectPages(request,{role:role.value,hits:hits.value?'1':'0',session:group.value})
      if(!items.length){exportMessage.value='当前筛选没有可导出的消息。';return}
      const csv=csvSnapshot(items)
      const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
      const link=document.createElement('a')
      link.href=url
      link.download='Copilot-Qianyuan-'+new Date().toISOString().replace(/[-:.]/g,'')+'.csv'
      document.body.append(link)
      try{link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
      exportMessage.value='已生成 '+items.length+' 条本机记录，含当前筛选的所有页。'
    }catch{exportMessage.value='导出未完成，请刷新列表后重试。'}
    finally{exporting.value=false}
  }
  return {exporting,exportMessage,exportArchive,live,liveLabels,liveKeep,liveError,liveBusy,liveRequest,sync,pending,target,interval,background,showBody,syncLabel,syncError,syncReady,syncRequest,picker,file,keep,preview,busy,message,error,archive,role,hits,group,fetching,listError,inputLabel,labels,statsLabels,formatTime,choose,cancel,invalidate,submit,refresh,setGroup}
 },
 template:`
 <div class="ms-import">
 <details class="ms-export-options" open>
 <summary>Microsoft Copilot · 个人版同步</summary>
 <main class="ms-auto">
  <div class="ms-heading"><h2>个人微软账户 CSV</h2><strong role="status">{{syncError?'状态未知':syncReady?syncLabel[sync.phase]:'检查中'}}</strong></div>
  <p>乾元在专用 Edge 中下载微软账户的聊天历史并自动导入。同步间隔从上一轮完成时算起，微软更新历史可能有延迟。</p>
  <div class="ms-options">
    <label>导出来源 <select v-model="target" :disabled="pending||sync.active"><option value="chat">Microsoft 365 聊天</option><option value="apps">Copilot 应用</option></select></label>
    <label>同步间隔 <select v-model.number="interval" :disabled="pending||sync.active"><option :value="15">15 秒 · 断网自动重试</option><option :value="60">1 分钟</option><option :value="300">5 分钟</option><option :value="900">15 分钟</option></select></label>
    <label class="ms-check"><input type="checkbox" v-model="background" :disabled="pending||sync.active">记住登录并后台同步</label>
    <label class="ms-check"><input type="checkbox" v-model="showBody" :disabled="pending||sync.active">保存对话正文</label>
  </div>
  <p v-if="showBody" class="ms-warn">脱敏后可见的提问和回复将以明文保存在本机。重复导入时可补回缺失正文。规则可能漏检。</p>
  <p v-else>仅记录时间、角色、分组和规则命中情况。</p>
  <div class="ms-actions">
    <button class="ms-primary" v-if="!sync.active" :disabled="pending||!syncReady||!!syncError" @click="syncRequest('start')">{{showBody?'开启账户自动同步':'仅同步账户元数据'}}</button>
    <template v-else><button class="ms-primary" :disabled="pending||!syncReady||['opening','exporting'].includes(sync.phase)" @click="syncRequest('now')">立即同步</button>
    <button :disabled="pending" @click="syncRequest('stop')">停止同步</button></template>
    <span :class="{'ms-warn':syncError||['paused','retrying'].includes(sync.phase)}">{{syncError||sync.message}}</span>
  </div>
  <p v-if="background">{{sync.headless?"使用后台 Edge，无需保留可见窗口。":"首次使用需在专用 Edge 登录个人微软账户。完成首次导出后，窗口会自动关闭。"}} 独立 Edge 配置保留在本机，登录过期时需要重新验证。点“停止同步”可结束后台进程。</p>
<p v-else>临时登录模式下关闭独立窗口会停止同步。</p>
<a class="ms-link" href="#dialogues">统一查看对话</a>
  <p v-if="syncReady&&!sync.last&&sync.active" class="ms-warn" role="status">本次尚未收到微软账户 CSV。{{live.active?'当前新增记录来自桌面窗口。':'桌面采集已关闭。'}}</p>
  <div v-if="sync.last" class="ms-report">
    <time>最近一次账户导入 {{formatTime(sync.last.at)}}</time><strong>新增 {{sync.last.count}} 条</strong>
    <span>补回正文 {{sync.last.restored||0}} 条</span><span v-if="sync.last.redacted">补充脱敏 {{sync.last.redacted}} 条</span><span>重复 {{sync.last.duplicates}} 条</span><span>命中规则 {{sync.last.flagged}} 条</span>
    <time v-if="sync.next">下次导出 {{formatTime(sync.next)}}</time>
  </div>
 </main>
 </details>
 <main class="ms-auto ms-live">
  <div class="ms-heading"><h2>桌面窗口采集</h2><strong role="status">{{liveError?'状态未知':liveLabels[live.phase]}}</strong></div>
  <p>乾元读取 Copilot 桌面窗口中新增的问答，写入本机 Copilot-Live.csv 后导入。切换太快时可能漏掉回复。</p>
  <div class="ms-options">
   <label class="ms-check"><input type="checkbox" v-model="liveKeep" :disabled="live.active||liveBusy">保存对话正文</label>
   <span>{{liveKeep?'局部脱敏后可见的文字以明文保存在本机。':'仅保存时间、角色、分组和敏感规则命中情况。'}}</span>
  </div>
  <div class="ms-actions">
   <button v-if="live.active" class="ms-primary" :disabled="liveBusy" @click="liveRequest('stop')">停止桌面采集</button>
   <button v-else class="ms-primary" :disabled="liveBusy||live.phase==='checking'||!!liveError" @click="liveRequest('start')">{{liveKeep?'开启桌面采集':'仅同步元数据'}}</button>
   <a class="ms-link" href="#dialogues">查看对话审计</a>
   <span v-if="liveError" role="alert" class="ms-warn">{{liveError}}</span>
   <span v-else-if="live.active&&live.phase==='ready'">正在监听桌面聊天，消息稳定后自动导入。</span>
   <span v-else-if="!live.active">退出后保留本机已有记录。</span>
  </div>
  <div class="ms-report" v-if="live.active||live.last">
   <strong>桌面本次导入 {{live.count}} 条</strong><span>敏感命中 {{live.flagged||0}} 条</span>
   <time v-if="live.exportedAt">最近生成本机 CSV {{formatTime(live.exportedAt)}}</time>
   <span v-if="live.snapshotLocked" class="ms-warn">已导入，最新 CSV 被占用。关闭文件后，下次导出会更新。</span>
   <time v-if="live.last">最近导入 {{formatTime(live.last)}}</time>
   <time v-if="live.checked">最近检查 {{formatTime(live.checked)}}</time>
  </div>
 </main>

 <main class="ms-surface">
  <div class="ms-heading"><h2>手动导入 CSV</h2><a href="https://account.microsoft.com/privacy" target="_blank" rel="noreferrer noopener">打开微软隐私仪表板 ↗</a></div>
  <p>在微软隐私仪表板中选择对应的 Copilot 产品，导出聊天历史。下载后选择 CSV 文件，若是压缩包请先解压。</p>
  <div class="ms-file">
    <input ref="picker" hidden type="file" accept=".csv,text/csv" @change="choose" :disabled="busy">
    <button type="button" :disabled="busy" @click="picker.click()">{{file?'重新选择':'选择文件'}}</button>
    <div><strong>{{inputLabel}}</strong><p>只在本机处理，支持 UTF-8，单次最多 16 MB、5 万条。</p></div>
    <button class="ms-primary" :disabled="!file||busy" @click="submit(false)">{{busy?'处理中…':'预览导入'}}</button>
  </div>
  <label class="ms-check"><input type="checkbox" v-model="keep" @change="invalidate" :disabled="busy">保存经敏感规则处理的正文</label>
  <p v-if="keep" class="ms-warn">脱敏后可见的文字将以明文保存在本机。规则无法识别所有敏感信息，请先核对文件。</p>
  <p v-else>本次仅保存元数据。下次勾选保存正文并重新导入，可补回未命中规则的消息。</p>
  <div v-if="preview" class="ms-proof">
    <h3>导入预览</h3>
    <dl><div v-for="(label,key) in statsLabels" :key="key"><dt>{{label}}</dt><dd>{{preview[key]}}</dd></div></dl>
    <p v-if="preview.format==='C'">该格式只有提问，无法恢复回复和原始会话。</p>
    <p v-if="preview.unknown">有 {{preview.unknown}} 条消息的角色无法识别。</p>
    <p>本次将保存 {{preview.savedText}} 条正文。个人信息可局部遮盖，商业机密会整轮隐藏。</p>
    <p v-if="preview.redacted">本次问答匹配后，将对已有的 {{preview.redacted}} 条消息补充脱敏。隐藏的正文无法在后台恢复。</p>
    <p v-if="!preview.count&&!preview.restored&&!preview.redacted">没有可更新的消息，请检查重复和跳过数量。</p>
    <div class="ms-actions"><button v-if="preview.count||preview.restored||preview.redacted" class="ms-primary" :disabled="busy" @click="submit(true)">确认导入 {{preview.count+preview.restored+(preview.redacted||0)}} 条</button>
    <button :disabled="busy" @click="cancel">取消</button></div>
  </div>
  <p v-if="message||error" role="status" :class="error?'ms-warn':'ms-ok'">{{error||message}}</p>
 </main>
 <main class="ms-list">
  <div class="ms-heading"><h2>对话回看</h2><span>共 {{archive.summary.count}} 条，命中 {{archive.summary.flagged}} 条</span></div>
  <p>点击“查看对话”按时间阅读问答。同名对话可能合并，无时区的时间按 UTC 解析。CSV 未提供真实 Token 用量。</p>
  <div class="ms-actions">
    <select aria-label="按角色筛选" v-model="role" @change="refresh()"><option value="">全部角色</option><option v-for="(name,key) in labels" :value="key">{{name}}</option></select>
    <label class="ms-check"><input type="checkbox" v-model="hits" @change="refresh()">只看命中</label>
    <button v-if="group" @click="setGroup('')">返回全部分组</button>
    <button :disabled="fetching" @click="refresh(archive.page)">{{fetching?'读取中…':'刷新列表'}}</button>
    <button class="ms-primary" :disabled="exporting||fetching||!archive.total" @click="exportArchive" title="导出当前筛选的全部页面，隐藏敏感消息正文">{{exporting?'正在导出…':'导出本机 CSV'}}</button>
  </div>
  <p v-if="exportMessage" role="status">{{exportMessage}}</p>
  <p v-if="listError" role="alert" class="ms-warn">{{listError}}</p>
  <div v-else-if="archive.items.length" class="ms-records">
    <article v-for="item in archive.items" :key="item.id" :class="{'ms-bubble':group,'ms-from-user':item.role==='user'}">
     <div><strong>{{labels[item.role]}}</strong><time>{{formatTime(item.time)}}</time></div>
     <div class="ms-copy"><strong v-if="item.hits.length" class="ms-warn">{{item.text?'局部脱敏':'已隐藏'}} · {{item.hits.join('、')}}</strong>
      <p v-if="item.text">{{item.text}}</p><span v-else-if="!item.hits.length">正文未保存</span>
      <details><summary>记录来源</summary><p v-if="item.source==='microsoft-copilot-uia'">Microsoft Copilot 桌面客户端 · 采集时间 {{formatTime(item.importedAt)}}</p><p v-else>导入时间 {{formatTime(item.importedAt)}}<br>文件 SHA-256　{{item.sourceHash}}</p></details>
     </div>
     <button v-if="!group&&item.format!=='C'" @click="setGroup(item.session)" :title="item.session">查看对话 {{item.session.slice(-8)}}</button>
    </article>
    <div class="ms-actions"><button :disabled="archive.page<=1||fetching" @click="refresh(archive.page-1)">上一页</button><span>第 {{archive.page}} / {{archive.pages}} 页，共 {{archive.total}} 条</span><button :disabled="archive.page>=archive.pages||fetching" @click="refresh(archive.page+1)">下一页</button></div>
  </div>
  <p v-else-if="!fetching" class="empty">{{archive.summary.count?'没有匹配的消息，请调整筛选。':'尚无对话，请开启同步或选择文件。'}}</p>
 </main>
 </div>`
}
