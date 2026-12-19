import {enterprise,isMicrosoft} from './m365-interactions.mjs'
import {ref,computed,onMounted,onUnmounted,nextTick} from 'vue/dist/vue.esm-bundler.js'
import {estimateCopilot,type CopilotEstimate} from './copilot-estimate'
import './dialogues.css'

const names:Record<string,string>={codex:'Codex','github-copilot':'GitHub Copilot','microsoft-copilot-uia':'Copilot 个人版 · 桌面','microsoft-copilot-csv':'Copilot 个人版 · CSV',[enterprise]:'Copilot 企业版'}
const stamp=(time:number)=>time?new Date(time).toLocaleString('zh-CN',{hour12:false}):'时间未知'
const tokenCount=(n:number|null|undefined)=>n==null?'—':n.toLocaleString('zh-CN')
function sameMessages(before:any,after:any){
  if(!before||!after||before.key!==after.key||before.turns.length!==after.turns.length)return false
  return before.turns.every((turn:any,i:number)=>{
    const next=after.turns[i].messages
    return turn.messages.length===next.length&&turn.messages.every((m:any,j:number)=>
      m.id===next[j].id&&m.role===next[j].role&&m.text===next[j].text&&m.hits.length===next[j].hits.length)
  })
}
export default {
 props:{initial:String,initialSource:String,targetMessage:String},
 setup(props:{initial:string,initialSource:string,targetMessage:string}){
  const list=ref<any[]>([]), detail=ref<any>(null), key=ref(props.initial||'')
  const pending=ref(true), error=ref(''), flagged=ref(false),source=ref(props.initialSource||''),word=ref(''),applied=ref('')
  const selected=computed(()=>list.value.find(x=>x.key===key.value))
  const turns=computed(()=>detail.value?.turns||[])
  const microsoft=computed(()=>isMicrosoft(selected.value?.source))
  const estimate=ref<CopilotEstimate|null>(null),estimateFailed=ref(false)
  let calculation=0
  function setDetail(next:any){
    const unchanged=microsoft.value&&!estimateFailed.value&&sameMessages(detail.value,next)
    detail.value=next
    if(unchanged)return
    const request=++calculation
    estimate.value=null
    estimateFailed.value=false
    if(!next||!microsoft.value)return
    estimateCopilot(next.turns).then(result=>{
      if(request===calculation)estimate.value=result
    }).catch(()=>{if(request===calculation)estimateFailed.value=true})
  }
  let latest=0, timer:ReturnType<typeof setInterval>|null=null
  function highlight(text:string){
    const needle=applied.value.toLowerCase()
    const found=needle?text.toLowerCase().indexOf(needle):-1
    return found<0?[text,'','']:[text.slice(0,found),text.slice(found,found+needle.length),text.slice(found+needle.length)]
  }
  async function fetchPage(jump=false){
    const version=++latest
    pending.value=true
    try{
      const payload={key:key.value,source:source.value,q:applied.value,flagged:flagged.value}
      const r=await fetch('/dialogues/search',{method:'POST',headers:{'X-Audit-Action':'local','Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store'})
      if(!r.ok)throw Error()
      const result=await r.json()
      if(version!==latest)return
      error.value=''
      list.value=result.groups
      if(!selected.value)key.value=''
      setDetail(selected.value?result.detail:null)
      if(jump&&selected.value){
        await nextTick()
        const box=document.getElementById('transcript')
        if(box)box.scrollTop=0
        if(props.targetMessage||applied.value||flagged.value)document.getElementById('msg-'+(props.targetMessage||selected.value.first))?.scrollIntoView({block:'nearest'})
      }
    }catch{if(version===latest){error.value='读取对话失败，请检查本机服务后重试。';setDetail(null)}}
    finally{if(version===latest)pending.value=false}
  }
  function search(){
    key.value=''
    applied.value=word.value.trim()
    setDetail(null)
    fetchPage()
  }
  function open(k:string){setDetail(null);key.value=k;fetchPage(true)}
  function reset(){source.value=word.value='';flagged.value=false;search()}
  onMounted(()=>{fetchPage(true);timer=setInterval(()=>{if(!pending.value)fetchPage()},12000)})
  onUnmounted(()=>{latest++;calculation++;if(timer)clearInterval(timer)})
  return {enterprise,list,detail,turns,names,stamp,key,selected,word,flagged,source,pending,error,highlight,open,reset,search,fetchPage,microsoft,estimate,estimateFailed,tokenCount}
 },
 template:`
 <main class="talk">
  <form class="talk-filters" @submit.prevent="search">
   <select v-model="source" @change="search" aria-label="按来源筛选"><option value="">全部来源</option><option v-for="(label,id) in names" :value="id">{{label}}</option></select>
   <input v-model="word" maxlength="256" type="search" aria-label="搜索对话" placeholder="关键词、规则名称或会话编号">
   <label><input type="checkbox" v-model="flagged" @change="search">仅看敏感命中</label>
   <button class="ink" type="submit">搜索</button><button type="button" @click="reset">重置</button>
  </form>
  <div class="talk-shortcuts"><span>共 {{list.length}} 个会话</span><a href="#tools">管理正文授权</a><a href="#history">同步个人版</a><a href="#tools?demo=enterprise">企业版接入</a></div>
  <p v-if="error" class="bad" role="alert">{{error}}</p>
  <div class="talk-grid">
   <div class="talk-list" aria-label="会话列表">
    <button type="button" v-for="item in list" :key="item.key" :aria-pressed="item.key===key" @click="open(item.key)">
     <b>{{names[item.source]}}</b><time>{{stamp(item.time)}}</time>
     <span :title="item.session">会话 {{item.session.slice(-10)}}</span>
     <span>{{item.messages?item.messages+' 条消息':'仅元数据'}} <strong v-if="item.marked">命中 {{item.marked}}</strong></span>
    </button>
    <p v-if="!list.length&&!pending" class="empty">没有匹配的会话</p>
   </div>
   <section class="transcript" id="transcript" aria-label="对话内容">
    <template v-if="selected&&detail">
     <div class="talk-title"><h2>{{names[selected.source]}}</h2><span>{{selected.session}}</span></div>
     <div v-if="microsoft" class="talk-estimate">
      <div class="talk-counts" role="status">
       <b>正文 Token</b>
       <template v-if="estimate">
        <span>输入 <b>{{tokenCount(estimate.input)}}</b></span>
        <span>输出 <b>{{tokenCount(estimate.output)}}</b></span>
        <span>合计 <b>{{tokenCount(estimate.total)}}</b></span>
        <span class="talk-coverage">已计入 {{estimate.counted}} / {{estimate.all}} 条消息</span>
       </template>
       <span v-else>{{estimateFailed?'计算失败，请刷新数据重试。':'正在计算…'}}</span>
      </div>
      <p v-if="estimate&&!estimate.counted">暂无可计入的问答正文。</p>
      <p>本机仅统计未命中规则的可见问答，跳过已脱敏消息、系统提示、重复上下文和附件。微软未提供实际用量。</p>
      <p>{{selected.source===enterprise?'时间取自 Microsoft Graph，问答按请求编号关联。':selected.source==='microsoft-copilot-uia'?'桌面聊天时间为本机采集时间。':'个人账户 CSV 按对话标题分组。'}}</p>
     </div>
     <p v-if="!turns.length" class="empty">该会话没有保存正文。<a href="#tools">查看采集设置</a></p>
     <article class="exchange" v-for="turn in turns" :key="turn.id">
      <div v-for="m in turn.messages" :key="m.id" :id="'msg-'+m.id" class="utterance" :class="{mine:m.role==='user'}" :style="m.id===targetMessage?{outline:'2px solid #f6c16c',outlineOffset:'-2px'}:{}">
       <div class="talk-meta">
        <span>{{m.role==='user'?'用户':m.role==='assistant'?'助手':'未知角色'}}</span><time>{{stamp(m.time)}}</time>
        <span v-if="microsoft&&estimate&&estimate.byId[m.id]!=null">{{tokenCount(estimate.byId[m.id])}} Token</span>
       </div>
       <strong class="hit-text" v-if="m.hits.length">{{m.text?'局部脱敏':'正文已隐藏'}}　{{m.hits.join('、')}}</strong>
       <p v-if="m.text"><template v-for="(part,i) in highlight(m.text)"><mark v-if="i===1">{{part}}</mark><template v-else>{{part}}</template></template></p>
       <span v-else-if="!m.hits.length">正文未保存</span>
      </div>
      <div v-if="turn.responses||turn.tools.length" class="turn-facts">
       <span>{{turn.matched==='id'?'按标识关联':'按时间关联'}}</span>
       <span v-if="turn.responses">{{turn.responses}} 次模型响应，{{turn.tokens==null?'用量未提供':turn.tokens.toLocaleString()+' Token'}}</span>
       <details v-if="turn.tools.length"><summary>{{turn.tools.length}} 次工具调用</summary>
       <div v-for="t in turn.tools">{{stamp(t.time)}}　{{t.tool}}　{{t.ok?'成功':'失败'}}　{{t.ms==null?'':t.ms+' ms'}}</div></details>
      </div>
     </article>
     <p v-if="detail.unlinked.tools||detail.unlinked.responses" class="talk-note">未关联到具体轮次的记录有 {{detail.unlinked.tools}} 次工具调用和 {{detail.unlinked.responses}} 次模型响应。<a :href="'#sessions?id='+encodeURIComponent('local/'+selected.session)">查看会话追溯</a></p>
    </template>
    <p v-else class="empty">{{pending?'正在读取…':'选择一个会话回看问答。未开启正文采集时，仅显示操作记录。'}}</p>
   </section>
  </div>
 </main>`
}
