import {enterprise,isMicrosoft} from './m365-interactions.mjs'
import {computed, onMounted, onUnmounted, ref, watch} from 'vue/dist/vue.esm-bundler.js'
import {estimateCopilot} from './copilot-estimate'
import {groupActivity,recentSessions} from './recent-sessions.mjs'
import './recent-activity.css'

type ChatSummary = {
  key:string, source:string, session:string, time:number, messages:number, marked:number
}
type Estimate = {total:number|null, counted:number, all:number}
const isCopilot=(row:ChatSummary)=>isMicrosoft(row.source)
const version=(row:ChatSummary)=>JSON.stringify([row.key,row.time,row.messages,row.marked])

async function search(payload:object,signal:AbortSignal){
  const response=await fetch('/dialogues/search',{
    method:'POST',headers:{'X-Audit-Action':'local','Content-Type':'application/json'},
    body:JSON.stringify(payload),cache:'no-store',signal
  })
  if(!response.ok)throw Error()
  return response.json()
}

export default {
 emits:['summary'],
 props:{
  events:{type:Array,required:true}, responses:{type:Array,default:()=>[]}, native:Boolean,
  sourceText:{type:Function,required:true}, stamp:{type:Function,required:true},
  link:{type:Function,required:true}, usageLink:{type:Function,required:true},
  totals:{type:Map,required:true}, fmt:{type:Function,required:true}
 },
 setup(props:any,{emit}:any){
  const filters=[['all','全部'],['chat','对话'],['tool','工具调用'],['ms','Copilot 个人版'],[enterprise,'Copilot 企业版']]
  const filter=ref('all')
  const chats=ref<ChatSummary[]>([])
  const error=ref(false),loading=ref(props.native)
  let request:AbortController|undefined
  let timer:ReturnType<typeof setInterval>|undefined
  async function refresh(){
    if(!props.native||request)return
    const current=new AbortController()
    request=current
    const timeout=setTimeout(()=>current.abort(),10000)
    try{
      // Without a conversation key the audit API only returns group summaries.
      const {groups}=await search({activity:true},current.signal)
      if(!Array.isArray(groups))throw Error()
      if(request!==current)return
      chats.value=groups.filter((g:ChatSummary)=>g.messages>0&&g.key&&g.source&&g.session)
      emit('summary',{groups,loading:false,error:false})
      error.value=false
    }catch{if(request===current){
      error.value=true
      emit('summary',{loading:false,error:true})
    }}
    finally{
      clearTimeout(timeout)
      if(request===current){loading.value=false;request=undefined}
    }
  }
  onMounted(()=>{
    if(!props.native)return
    refresh()
    timer=setInterval(()=>{if(!document.hidden)refresh()},5000)
  })
  const sessions=computed(()=>groupActivity(props.events,props.native?props.responses:[],chats.value))
  const visible=computed(()=>recentSessions(sessions.value,filter.value).map(row=>{
    const chatHref=row.chat?'#dialogues?id='+encodeURIComponent(row.key):undefined
    const toolHref=row.toolRow?props.link(row.toolRow):undefined
    const responseHref=row.response?props.usageLink(row.usageKey):undefined
    const href=row.kind==='chat'?chatHref:row.kind==='tool'?toolHref:responseHref
    return {...row,chatHref,toolHref,responseHref,href,rowKey:row.key}
  }))
  // Keep numeric estimates only. No message bodies or per-message maps in the cache.
  const estimates=ref(new Map<string,Estimate>())
  const pending=new Map<string,AbortController>()
  async function measure(row:ChatSummary,id:string){
    const controller=new AbortController()
    pending.set(id,controller)
    const timeout=setTimeout(()=>controller.abort(),10000)
    try{
      const {detail,groups}=await search({key:row.key,source:row.source,activity:true},controller.signal)
      const current=groups?.find((g:ChatSummary)=>g.key===row.key)
      if(controller.signal.aborted||detail?.key!==row.key||!Array.isArray(detail.turns)||!current||version(current)!==id)return
      clearTimeout(timeout)
      const {total,counted,all}=await estimateCopilot(detail.turns)
      if(controller.signal.aborted)return
      const cache=estimates.value
      cache.set(id,{total,counted,all})
      if(cache.size>25)cache.delete(cache.keys().next().value!)
    }catch{
      // A later refresh may retry a failed local read. Never substitute zero.
    }finally{
      clearTimeout(timeout)
      if(pending.get(id)===controller)pending.delete(id)
    }
  }
  watch(visible,rows=>{
    const wanted=new Map<string,ChatSummary>()
    for(const row of rows)if(row.chat&&isCopilot(row))wanted.set(version(row.chat),row.chat)
    for(const [id,controller] of pending)if(!wanted.has(id)){
      controller.abort()
      pending.delete(id)
    }
    for(const [id,row] of wanted)if(!estimates.value.has(id)&&!pending.has(id))measure(row,id)
  })
  onUnmounted(()=>{
    clearInterval(timer)
    request?.abort()
    request=undefined
    for(const controller of pending.values())controller.abort()
    pending.clear()
  })
  const estimate=(row:{chat?:ChatSummary})=>row.chat&&isCopilot(row.chat)?estimates.value.get(version(row.chat)):undefined
  const short=(value:string)=>value.length>19?value.slice(0,8)+'…'+value.slice(-7):value
  return {enterprise,visible,filter,filters,refresh,loading,error,short,chats,estimate}
 },
 template:`
 <section class="recent-activity" aria-labelledby="recent-heading">
  <div class="activity-heading">
    <h2 id="recent-heading">最近 AI 活动</h2>
    <div v-if="native" class="activity-filter" role="group" aria-label="筛选最近活动">
      <button v-for="[id,label] in filters" :key="id" :aria-pressed="filter===id" @click="filter=id">{{label}}</button>
    </div>
    <span class="activity-scope">{{filter==='all'?'每个 AI 仅显示最近一个会话':'最近 5 个会话'}}</span>
    <div class="activity-links">
      <a v-if="native" href="#dialogues">全部对话</a>
      <a href="#events">全部调用</a>
    </div>
  </div>
  <p class="activity-error" v-if="error&&filter!=='tool'" role="status">
    {{chats.length?'对话更新失败，保留上次读取的记录。':'对话暂时无法加载。'}} <button type="button" @click="refresh">重试</button>
  </p>
  <main>
   <div class="scroll" v-if="visible.length">
    <table aria-label="最近 AI 活动">
     <thead><tr><th>最近时间</th><th>AI 工具</th><th>会话活动</th><th>会话</th><th>用户</th><th>最近结果</th><th>耗时</th><th>模型</th><th><template v-if="native">会话 Token<span class="token-scope">（会话累计值）</span></template><template v-else>Token</template></th><th>最近事件 ID</th></tr></thead>
     <tbody>
      <tr v-for="row in visible" :key="row.rowKey" :data-kind="row.kind">
       <td class="activity-time">{{row.time?stamp(row.time):'时间未知'}}</td>
       <td class="audit-app">{{sourceText(row)}}</td>
       <td class="activity-action">
        <div class="session-counts">
         <a v-if="row.messages" :href="row.chatHref" :title="'查看 '+sourceText(row)+' 完整对话'">{{fmt(row.messages)}} 条消息</a>
         <a v-if="row.calls" :href="row.toolHref" :title="'查看调用轨迹，最近调用 '+row.toolRow.tool">{{fmt(row.calls)}} 次调用</a>
         <a v-if="row.replies" :href="row.responseHref" title="查看会话用量明细">{{fmt(row.replies)}} 次响应</a>
        </div>
       </td>
       <td class="activity-session"><a :href="row.href" :title="row.session">{{short(row.session)}}</a></td>
       <td class="activity-user">{{row.user||'—'}}</td>
       <td class="activity-state">
        <span v-if="row.kind==='tool'" :class="{bad:!row.latest.ok}" :title="row.latest.tool">{{row.latest.alarm?'连续失败':row.latest.ok?'成功':'失败'}}</span>
        <span v-else>{{row.kind==='response'?'已响应':'已记录'}}</span>
        <a v-if="row.marked" class="activity-hit" :href="row.chatHref">命中 {{row.marked}} 条</a>
       </td>
       <td class="activity-metric">{{row.kind==='tool'&&row.latest.ms!=null?row.latest.ms+' ms':'—'}}</td>
       <td class="activity-metric">{{row.model||'—'}}</td>
       <td class="activity-tokens">
        <a v-if="native&&row.usageKey&&totals.get(row.usageKey)?.total!=null" :href="usageLink(row.usageKey)" title="查看会话累计用量">{{fmt(totals.get(row.usageKey).total)}}</a>
        <a v-else-if="row.chat&&estimate(row)?.total!=null" :href="row.chatHref" title="按可见正文在本机计算，不计入已知总量">
          {{fmt(estimate(row).total)}}<small v-if="estimate(row).counted<estimate(row).all">部分消息</small>
        </a>
        <template v-else>{{fmt(row.latest.tokens)}}</template>
       </td>
       <td class="activity-id" :title="row.latest.id||''">{{row.latest.id?short(row.latest.id):'—'}}</td>
      </tr>
     </tbody>
    </table>
   </div>
   <p v-else-if="filter===enterprise" class="empty">{{loading?'正在读取企业版会话…':error?'暂时无法读取企业版会话':'暂无企业版会话'}} <a v-if="!loading" href="#tools?demo=enterprise">查看企业版接入</a></p>
   <p v-else-if="filter==='ms'" class="empty">{{loading?'正在读取 个人版对话…':error?'暂时无法读取 个人版对话':'暂无 个人版对话'}} <a v-if="!loading" href="#history">查看采集状态</a></p>
   <p v-else class="empty">{{loading&&filter!=='tool'?'正在读取活动…':filter==='chat'?(error?'对话暂不可用':'暂无已记录的对话'):filter==='tool'?'暂无工具调用':'暂无 AI 活动'}}</p>
  </main>
 </section>`
}
