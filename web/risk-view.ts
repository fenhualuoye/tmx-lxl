import {computed,ref,watch,nextTick,onMounted,onBeforeUnmount} from 'vue/dist/vue.esm-bundler.js'
import './risk.css'

type Risk={id:string,session:string,source:string,level:string,state:string,rules:string[],time:number,
  message:string,version:number,history:{time:number,state:string}[]}
const levels=['高','中','低']
const transitions:Record<string,string[]>={'待复核':['处理中','误报'],'处理中':['已解决','误报','待复核'],'误报':['待复核'],'已解决':['待复核']}
const actions:Record<string,string>={'处理中':'确认并处理','待复核':'重新复核','已解决':'标记已解决','误报':'标记误报'}
const active=(item:Risk)=>item.state==='待复核'||item.state==='处理中'
const day=(time:number)=>new Date(time).toLocaleDateString('zh-CN')
const api=async (name:string,body:object={})=>{
  const response=await fetch('/risks/'+name,{method:'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'X-Audit-Action':'local','Content-Type':'application/json'},body:JSON.stringify(body)})
  if(!response.ok)throw Error(String(response.status))
  return response.json()
}
export default {
  props:{overview:Boolean,sourceText:Function,stamp:Function,focusId:String},
  emits:['count'],
  setup(props:any,{emit}:any){
    const items=ref<Risk[]>([]),ready=ref(false),error=ref(''),notice=ref(''),busy=ref(false)
    const state=ref('未完成'),level=ref(''),selected=ref(''),limit=ref(25),today=ref(Date.now())
    const total=computed(()=>items.value.filter(active))
    const days=computed(()=>{
      const dates=Array.from({length:7},(_,i)=>{
        const d=new Date(today.value)
        d.setDate(d.getDate()+i-6)
        return {key:day(+d),label:(d.getMonth()+1)+'/'+d.getDate(),values:[0,0,0],count:0}
      })
      for(const row of items.value){
        const date=row.time&&dates.find(d=>d.key===day(row.time))
        if(date){date.values[levels.indexOf(row.level)]++;date.count++}
      }
      const max=Math.max(...dates.map(d=>d.count),1)
      return dates.map(d=>({...d,max}))
    })
    const counts=computed(()=>levels.map((_,i)=>days.value.reduce((sum,d)=>sum+d.values[i],0)))
    const filtered=computed(()=>{
      if(props.overview)return [...total.value].sort((a,b)=>levels.indexOf(a.level)-levels.indexOf(b.level)).slice(0,4)
      return items.value.filter(r=>(!level.value||level.value===r.level)&&
        (!state.value||(state.value==='未完成'?active(r):state.value===r.state)))
    })
    const current=computed(()=>items.value.find(r=>r.id===selected.value))
    const href=(r:Risk)=>'#dialogues?id='+encodeURIComponent(r.source+'/'+r.session)+'&message='+encodeURIComponent(r.message)
    const title=(r:Risk)=>r.rules.includes('疑似对外分享')?'疑似对外分享敏感信息':r.rules.join('、')
    const time=(r:Risk)=>r.time?props.stamp(r.time):'时间未知'
    let seq=0,timer:ReturnType<typeof setInterval>
    async function refresh(){
      const n=++seq
      try{
        const data=await api('list')
        if(n!==seq)return
        items.value=data.items
        today.value=Date.now()
        error.value=''
        ready.value=true
        emit('count',total.value.length)
      }catch{if(n===seq)error.value='无法读取内容告警，请检查新版乾元服务。'}
    }
    async function review(r:Risk,next:string){
      if(busy.value)return
      busy.value=true
      notice.value=''
      try{
        await api('review',{id:r.id,state:next,version:r.version})
        if(selected.value===r.id){
          notice.value='已更新为「'+next+'」'
          if(state.value!==next&&!(state.value==='未完成'&&['待复核','处理中'].includes(next)))state.value=''
        }
      }catch(e){if(selected.value===r.id)notice.value=String(e).includes('409')?'记录已被更新，请核对最新状态。':'处置未确认，请刷新后核对。'}
      finally{await refresh();busy.value=false}
    }
    function select(id:string){
      selected.value=selected.value===id?'':id
      notice.value=''
    }
    function showTarget(){
      notice.value=''
      selected.value=props.focusId||''
      if(selected.value){state.value='';level.value=''}
    }
    watch(()=>props.focusId,showTarget,{immediate:true})
    watch([ready,()=>props.focusId],async()=>{
      if(!props.overview&&ready.value&&props.focusId){
        await nextTick()
        document.querySelector('.qy-risk .chosen')?.scrollIntoView({block:'nearest'})
      }
    })
    watch([state,level],()=>{limit.value=25})
    const page=computed(()=>{
      const list=filtered.value.slice(0,limit.value)
      const r=current.value
      if(!props.overview&&r&&filtered.value.includes(r)&&!list.includes(r))list.unshift(r)
      return list
    })
    onMounted(()=>{void refresh();timer=setInterval(()=>{if(!document.hidden&&!busy.value)void refresh()},15000)})
    onBeforeUnmount(()=>{seq++;clearInterval(timer)})
    return {ready,busy,refresh,review,total,counts,days,level,state,levels,actions,transitions,filtered,
      notice,error,page,selected,select,limit,title,href,time,items}
  },
  template:`
  <section class="qy-risk" :class="{brief:overview}" aria-label="内容风险">
    <div class="qy-queue">
     <div class="qy-head">
       <h2>{{overview?'待处理内容风险':'内容告警'}} <b v-if="ready">{{overview?total.length:filtered.length}}</b></h2>
       <a v-if="overview" href="#alerts">进入告警中心</a>
       <div class="qy-controls" v-else>
         <select v-model="level" aria-label="风险等级"><option value="">全部等级</option><option v-for="l in levels" :value="l">{{l}}风险</option></select>
         <select v-model="state" aria-label="处置状态"><option value="">全部状态</option><option value="未完成">待复核与处理中</option><option v-for="(_,s) in transitions" :value="s">{{s}}</option></select>
       </div>
     </div>
     <p role="alert" v-if="error">{{error}} <button @click="refresh">重试</button></p>
     <p v-else-if="!ready" role="status">正在读取告警…</p>
     <p v-else-if="!page.length" class="qy-empty">{{overview?'没有待处理的内容风险。':'当前筛选范围内没有告警。'}}
       <a v-if="overview" href="#alerts">查看处置历史</a><button v-else-if="state||level" @click="state=level=''">查看全部</button></p>
     <div v-for="r in page" :key="r.id" class="qy-case" :class="{chosen:!overview&&selected===r.id}">
       <component :is="overview?'a':'button'" class="qy-line" :href="overview?'#alerts?id='+r.id:undefined"
           :aria-expanded="overview?undefined:selected===r.id" @click="!overview&&select(r.id)">
         <b :data-grade="r.level">{{r.level}}风险</b>
         <div><strong>{{title(r)}}</strong><span>{{sourceText(r)}}　{{time(r)}}</span></div>
         <span>{{r.state}}</span>
         <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
       </component>
       <div v-if="!overview&&selected===r.id" class="qy-inspect">
         <div><b>命中规则</b><p>{{r.rules.join('、')}}</p>
          <p v-if="r.rules.includes('疑似对外分享')">发现对外分享意图。请核实是否实际发送及接收范围。</p>
          <p v-else-if="r.rules.includes('内容检测未完成')">检测程序未返回有效结果，本轮未保存正文。请检查本机服务。</p>
          <p v-else>请结合会话上下文核对授权范围。已隐藏的内容无法在后台恢复。</p>
          <a :href="href(r)">查看本轮问答与工具调用</a>
         </div>
         <div class="qy-audit"><b>处置记录</b>
          <p>待复核　{{time(r)}}</p>
          <p v-for="(h,i) in r.history" :key="i">{{h.state}}　{{stamp(h.time)}}</p>
          <div class="qy-controls"><button v-for="next in transitions[r.state]" :disabled="busy" @click="review(r,next)">{{actions[next]}}</button></div>
          <span role="status">{{notice}}</span>
         </div>
       </div>
     </div>
     <button class="qy-more" v-if="page.length<filtered.length&&!overview" @click="limit+=25">加载更多</button>
    </div>
    <div v-if="overview&&ready" class="qy-trend">
      <div class="qy-head"><h2>近七天内容风险</h2><span>按问答轮次</span></div>
      <div class="qy-bars" role="img" :aria-label="days.map(d=>d.label+' 共 '+d.count+' 轮，'+levels.map((l,i)=>l+'风险 '+d.values[i]).join('，')).join('。')">
       <div v-for="d in days" :key="d.key" :title="d.key+'　'+levels.map((l,i)=>l+'风险 '+d.values[i]).join('　')">
         <div class="qy-stack">
           <b>{{d.count}}</b>
           <div v-for="(n,i) in d.values" :key="levels[i]" :data-grade="levels[i]" :style="{height:n/d.max*100+'%'}"></div>
         </div>
         <span>{{d.label}}</span>
       </div>
      </div>
      <div class="qy-legend"><span>七天合计</span><span v-for="(l,i) in levels" :data-grade="l">{{l}}风险 {{counts[i]}}</span></div>
    </div>
  </section>`
}
