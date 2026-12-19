import {ref,computed,onMounted,onBeforeUnmount,watch} from 'vue/dist/vue.esm-bundler.js'
import './analysis-mode.css'

const modes=[
  {id:'light',name:'轻量模式',where:'本机',detail:'使用本机规则与敏感词，适合内存紧张的电脑。'},
  {id:'standard',name:'标准模式',where:'本机',detail:'增加中文姓名、地址和问答关联识别。模型空闲 5 分钟后释放。'},
  {id:'central',name:'集中模式',where:'内网',detail:'本机先按规则脱敏，再将剩余问答交给内网服务器分析。'}
]
const states:Record<string,string>={rules:'本机规则运行中',idle:'按需加载',loading:'正在加载',ready:'已就绪',failed:'检测异常，暂停保存未完成检测的正文'}
type Status={mode:string,state:string,installed:boolean,endpoint:string|null}
export default {
 setup(){
   const status=ref<Status>(),selected=ref(''),confirmed=ref(false),busy=ref(false)
   const notice=ref(''),failed=ref(false),offline=ref(false)
   const active=computed(()=>modes.find(m=>m.id===status.value?.mode)?.name)
   const current=computed(()=>selected.value===status.value?.mode)
   const central=computed(()=>selected.value==='central')
   const blocked=computed(()=>busy.value||offline.value||!status.value||
     (current.value&&status.value.state!=='failed')||
     (central.value&&(!status.value.endpoint||!confirmed.value))||
     (selected.value==='standard'&&!status.value.installed))
   let seq=0,timer:ReturnType<typeof setInterval>
   async function refresh(){
     const id=++seq
     try{
       const r=await fetch('/analysis/status',{cache:'no-store',signal:AbortSignal.timeout(6000)})
       if(!r.ok)throw Error()
       const next=await r.json()
       if(seq!==id)return
       if(!status.value||selected.value===status.value.mode)selected.value=next.mode
       if(status.value?.endpoint!==next.endpoint)confirmed.value=false
       status.value=next
       offline.value=false
     }catch{if(id===seq)offline.value=true}
   }
   watch(selected,()=>{confirmed.value=false;notice.value='';failed.value=false})
   async function save(){
     if(blocked.value)return
     busy.value=true
     seq++
     notice.value=''
     failed.value=false
     try{
       const data={mode:selected.value,confirmed:central.value&&confirmed.value,endpoint:status.value?.endpoint}
       const r=await fetch('/analysis/mode',{method:'POST',headers:{'Content-Type':'application/json','X-Audit-Action':'local'},
         body:JSON.stringify(data),signal:AbortSignal.timeout(85000),redirect:'error'})
       if(!r.ok)throw Error()
       status.value=await r.json()
       confirmed.value=false
       notice.value='已应用'+active.value+'，后续问答使用新设置。'
     }catch{
       failed.value=true
       notice.value=central.value?'请检查内网服务、证书和访问权限，再核对当前模式。':'请检查 Python 环境和模型文件，再核对当前模式。'
       await refresh()
     }finally{busy.value=false}
   }
   onMounted(()=>{void refresh();timer=setInterval(()=>{if(!busy.value&&!document.hidden)void refresh()},5000)})
   onBeforeUnmount(()=>{seq++;clearInterval(timer)})
   return {modes,states,status,selected,confirmed,busy,offline,failed,notice,active,current,central,blocked,save,refresh}
 },
 template:`
 <section class="analysis-mode" aria-labelledby="analysis-label">
   <header><h2 id="analysis-label">问答检测模式</h2>
    <span v-if="status" :class="{failure:status.state==='failed'}">当前使用{{active}}　{{states[status.state]}}</span>
   </header>
   <p v-if="offline" role="alert">无法读取模式，请检查乾元服务。 <button @click="refresh">重试</button></p>
   <p v-else-if="!status" role="status">正在读取设置…</p>
   <template v-else>
    <div role="radiogroup" aria-labelledby="analysis-label">
      <label v-for="m in modes" :key="m.id" :class="{picked:selected===m.id}">
        <input type="radio" name="analysis" :value="m.id" v-model="selected" :disabled="busy">
        <strong>{{m.name}}</strong><span>{{m.detail}}</span><small>{{m.where}}处理</small>
      </label>
    </div>
    <div class="mode-help" v-if="central">
      <template v-if="status.endpoint">
        <p>接收地址　{{status.endpoint}}</p>
        <label v-if="!current||status.state==='failed'"><input type="checkbox" v-model="confirmed" :disabled="busy">
          我确认该服务器有权接收本机初筛后的问答，包括已授权导入的正文和规则测试样本。剩余内容仍可能包含隐私。</label>
      </template>
      <p v-else>内网服务尚未配置。请由管理员设置服务地址和访问令牌，再重启乾元。</p>
    </div>
    <p class="mode-help" v-else-if="selected==='standard'&&!status.installed">未找到本机检测环境，请先运行 tmx 目录中的 Setup.cmd。</p>
    <footer><span :class="{failure:failed}" role="status">{{busy?'正在用虚构样本检查服务，请稍候…':notice||'切换模式会清空等待配对的问答，保留历史记录。'}}</span>
      <button type="button" :disabled="blocked" @click="save">{{busy?'正在切换…':current&&status.state==='failed'?'重新检测':'应用模式'}}</button>
    </footer>
   </template>
 </section>`
}
