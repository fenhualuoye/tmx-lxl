import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from 'vue/dist/vue.esm-bundler.js'
import {enterprise} from './m365-interactions.mjs'
import {sampleSessions} from './m365-demo.mjs'
import {estimateCopilot} from './copilot-estimate'
import './m365.css'

const issue:Record<string,string>={
 config:'请在乾元服务端配置租户、应用、成员的对象 ID 和应用密钥。',
 busy:'已有同步任务在运行，请稍后刷新。',
 auth:'微软登录失败，请核对租户、应用和密钥有效期。',
 http401:'应用身份验证失败，请核对应用权限。',http403:'访问被拒绝，请核对管理员授权和成员的 Copilot 许可。',
 http404:'未找到目标成员或接口，请核对组织和成员 ID。',http429:'微软正在限流，请稍后重试。',
 limit:'本次数据超过同步上限，未写入本批数据。',schema:'微软的返回格式无法识别，本批数据未写入。',
 paging:'分页校验未通过，本批数据未写入。',network:'无法访问 Microsoft Graph，请检查网络。',
 worker:'同步程序未启动或已超时，请检查服务端运行环境。'
}
export default {
  props:{startDemo:Boolean},emits:['synced'],
  setup(props:{startDemo:boolean},{emit}:any){
    const state=ref<any>(null),mode=ref(''),keep=ref(false),busy=ref(false)
    const message=ref(''),success=ref(false),legacy=ref(false),unavailable=ref(false)
    const samples=ref<any[]>([]),idx=ref(0),extra=ref(false),pending=ref(false),demoError=ref(false)
    const panel=ref<HTMLElement>(),active=computed(()=>samples.value[idx.value])
    let sequence=0
    const label=computed(()=>legacy.value?'演示可用':unavailable.value?'状态未知':!state.value?'检查中':
      !state.value.configured?'待配置':success.value?'同步成功':'已配置，待验证')
    async function check(){
      try{
        const r=await fetch('/enterprise/status',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)})
        legacy.value=r.status===403||r.status===404
        if(!r.ok)throw Error()
        const data=await r.json()
        if(typeof data.configured!=='boolean')throw Error()
        unavailable.value=false
        state.value=data
      }catch{state.value=null;unavailable.value=!legacy.value}
    }
    async function sync(){
      if(busy.value||!state.value?.configured)return
      busy.value=true
      success.value=false
      message.value='正在读取指定成员最近 24 小时的会话…'
      try{
        const r=await fetch('/enterprise/sync',{method:'POST',cache:'no-store',redirect:'error',
          headers:{'X-Audit-Action':'local','X-Audit-Content':keep.value?'yes':'no'},signal:AbortSignal.timeout(65000)})
        const result=await r.json()
        if(!r.ok){message.value=issue[result.error]||'同步失败，请检查服务端记录。';return}
        message.value='收到 '+result.received+' 条消息，新增 '+result.added+' 条，更新 '+result.updated+' 条，隐藏正文 '+result.hidden+' 条，跳过其他类型 '+result.skipped+' 条。'
        success.value=true
        emit('synced')
        await check()
      }catch{message.value='未能确认同步结果，请刷新后查看。'}
      finally{busy.value=false}
    }
    async function simulate(add=false){
      const run=++sequence
      pending.value=true
      demoError.value=false
      try{
        const groups=await sampleSessions(add)
        const result=await Promise.all(groups.map(async g=>({...g,counts:await estimateCopilot(g.turns)})))
        if(run!==sequence)return
        samples.value=result
        extra.value=add
        idx.value=0
      }catch{if(run===sequence)demoError.value=true}
      finally{if(run===sequence)pending.value=false}
    }
    async function open(view:string){
      mode.value=view
      if(view==='demo'){
        if(!samples.value.length)void simulate()
      }else{
        ++sequence
        samples.value=[]
        extra.value=pending.value=demoError.value=false
      }
      if(view){
        await nextTick()
        panel.value?.scrollIntoView({block:'nearest'})
      }
    }
    function toggle(){
      if(mode.value==='demo'&&props.startDemo)location.hash='tools'
      else if(mode.value==='demo')void open('')
      else void open('demo')
    }
    onMounted(()=>{void check();if(props.startDemo)void open('demo')})
    watch(()=>props.startDemo,v=>void open(v?'demo':''))
    onBeforeUnmount(()=>{++sequence})
    return {state,mode,keep,busy,message,success,legacy,label,unavailable,samples,idx,extra,pending,demoError,active,panel,enterprise,open,simulate,sync,toggle,check}
  },
  template:`
  <article class="client-entry m365" ref="panel">
    <div class="client-text">
      <h3>Microsoft 365 Copilot · 企业版 <span :class="{online:success}">{{label}}</span></h3>
      <p>从 Microsoft Graph 同步工作账号的问答，按组织、成员和会话分别归档。</p>
      <p v-if="state?.messages">已归档 {{state.sessions}} 个会话，共 {{state.messages}} 条消息。</p>
      <div class="m365-links">
        <button type="button" class="show-provider" @click="open(mode==='live'?'':'live')" :aria-expanded="mode==='live'">{{mode==='live'?'收起正式接入':'正式接入'}}</button>
        <a :href="'#dialogues?source='+enterprise">企业对话</a>
        <a :href="'#events?source='+enterprise">调用记录</a>
        <a :href="'#usage?source='+enterprise">Token 用量</a>
      </div>
    </div>
    <button type="button" class="client-toggle" @click="toggle" :aria-expanded="mode==='demo'">{{mode==='demo'?'退出演示':'体验企业版'}}</button>
    <div v-if="mode==='demo'" class="m365-box" aria-label="企业版演示">
      <div class="m365-top">
        <div><strong>演示数据</strong><span>仅在本页显示，不计入审计和用量</span></div>
        <button type="button" @click="simulate(!extra)" :disabled="pending">{{extra?'还原演示':'模拟追问 A'}}</button>
      </div>
      <p v-if="demoError" role="alert">演示加载失败。<button type="button" @click="simulate()">重新加载</button></p>
      <p v-else-if="pending" role="status">正在按会话匹配问答并计算 Token…</p>
      <div v-else-if="active" class="m365-grid">
        <div class="m365-list" role="group" aria-label="演示会话">
          <button type="button" v-for="(item,i) in samples" :key="item.session" :aria-pressed="idx===i" @click="idx=i">
            <b>{{item.letter}}　{{item.title}}</b>
            <span>{{item.turns.length}} 轮 · {{item.counts.total}} Token</span>
          </button>
        </div>
        <div class="m365-detail" aria-live="polite">
          <div class="m365-count"><b>{{active.title}}</b><span>输入 {{active.counts.input}}　输出 {{active.counts.output}}　合计 {{active.counts.total}} Token</span></div>
          <div class="m365-turn" v-for="turn in active.turns" :key="turn.id">
            <div v-for="m in turn.messages" :key="m.id">
              <b>{{m.role==='user'?'成员':'Copilot'}}</b><p>{{m.text}}</p><span>{{active.counts.byId[m.id]}} Token</span>
            </div>
          </div>
        </div>
      </div>
      <p class="m365-note">本机按问答正文计算 Token。模拟追问会返回会话 A，会话 B 保留原有记录。</p>
    </div>
    <div class="m365-box m365-live" v-if="mode==='live'">
      <p v-if="legacy">当前服务尚未加载企业版接口。使用新版乾元启动后可连接 Microsoft Graph。</p>
      <p v-else-if="unavailable">无法读取企业版状态。<button type="button" @click="check">重试</button></p>
      <p v-if="!state?.configured">请让管理员为应用批准 AiEnterpriseInteraction.Read.All，并在服务端配置租户、应用、密钥和成员 ID。</p>
      <p>每次手动同步指定成员最近 24 小时的消息。重复同步会自动去重。</p>
      <label><input type="checkbox" :disabled="busy||!state?.configured" v-model="keep"> 保存对话正文</label>
      <p>{{keep?'未命中敏感规则的问答会以明文存入本机，也会补回已有记录缺失的正文。':'仅保存时间、角色和分组标识，无法计算新消息的正文 Token。'}}</p>
      <button type="button" class="client-toggle" :disabled="busy||!state?.configured" @click="sync">{{busy?'同步中…':'同步最近 24 小时'}}</button>
      <p role="status" v-if="message">{{message}}</p>
    </div>
  </article>`
}
