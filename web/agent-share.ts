import {enterprise} from './m365-interactions.mjs'
import { computed } from 'vue/dist/vue.esm-bundler.js'
import {useAuditChart} from './echarts-core'

type Group = { source?:string, session:string }
const brands = [
  {source:'codex', label:'Codex', color:'#8bd5ff'},
  {source:'github-copilot', label:'GitHub Copilot', color:'#a696ff'},
  {source:'microsoft-copilot', label:'Copilot 个人版', color:'#57dfbe'},
  {source:enterprise, label:'Copilot 企业版', color:'#f6c16c'}
]

function sessionShare(groups:Group[]) {
  const seen = new Set<string>()
  const counts = new Map(brands.map(b => [b.source,{...b,count:0}]))
  for (const group of groups) {
    if (!group?.session) continue
    const source = group.source || 'codex'
    const key = source + '/' + group.session
    if (seen.has(key)) continue
    seen.add(key)
    // Desktop capture and CSV use separate session IDs but share a legend entry.
    const brand = source==='microsoft-copilot-uia' || source==='microsoft-copilot-csv' ? 'microsoft-copilot' : source
    if (!counts.has(brand)) counts.set(brand,{source:brand,label:brand,color:'#f6c16c',count:0})
    counts.get(brand)!.count++
  }
  const total = seen.size
  const rows = Array.from(counts.values(), entry => {
    const share = total ? entry.count*100/total : 0
    const percent = share>0 && share<0.1 ? '<0.1%' :
      share>99.9 && share<100 ? '>99.9%' : Number(share.toFixed(1))+'%'
    return {...entry,percent}
  })
  return {total,rows}
}

function ringOptions(chart:ReturnType<typeof sessionShare>) {
  const segments=chart.rows.filter(row=>row.count)
  const split=segments.length>1
  return {
    tooltip:{trigger:'item',formatter:({dataIndex}:{dataIndex:number})=>{
      const row=segments[dataIndex]
      return row.label.replace(/[{}\r\n]/g,' ').slice(0,24)+'\n'+row.count.toLocaleString('zh-CN')+' 个会话    '+row.percent
    }},
    series:[{
      id:'sessions',type:'pie',radius:['65%','90%'],center:['50%','50%'],
      animationType:'expansion',animationDuration:650,animationEasing:'cubicOut',
      label:{show:false},labelLine:{show:false},
      emphasis:{scale:true,scaleSize:4},cursor:'default',
      itemStyle:{borderColor:'#101216',borderWidth:split?1.5:0,borderRadius:split?3:0},
      data:segments.map(row=>({name:row.label,value:row.count,itemStyle:{color:row.color}}))
    }]
  }
}

export default {
  name:'AgentShare',
  props:{groups:{type:Array,default:()=>[]},loading:Boolean,error:Boolean},
  setup(props:{groups:Group[]}) {
    const chart = computed(()=>sessionShare(props.groups))
    const plot = useAuditChart(chart, ringOptions)
    return {chart,plot}
  },
  template:`
  <article class="audit-chart agent-share" aria-labelledby="agent-share-title">
    <h2 id="agent-share-title">Agent 会话占比</h2>
    <template v-if="chart.total">
      <p>{{error?'暂时无法更新，显示上次统计':'全部记录，按来源和会话去重'}}</p>
      <div class="agent-share-body">
        <div class="agent-share-ring">
          <div class="agent-share-center">
            <strong :class="{'long-total':chart.total>=10000}">{{chart.total.toLocaleString('zh-CN')}}</strong>
            <span>总会话</span>
          </div>
          <div class="agent-share-pie" ref="plot" aria-hidden="true"></div>
        </div>
        <ul aria-label="各 Agent 的会话数量和占比">
          <li v-for="row in chart.rows" :key="row.source">
            <span class="agent-share-key" :style="{backgroundColor:row.color}" aria-hidden="true"></span>
            <span>{{row.label}}</span>
            <b>{{row.count.toLocaleString('zh-CN')}}</b>
            <span class="agent-share-ratio">{{row.percent}}</span>
          </li>
        </ul>
      </div>
    </template>
    <div v-else class="audit-chart-empty" role="status">{{error?'会话读取失败，请刷新重试':loading?'正在读取会话…':'暂无会话记录'}}</div>
  </article>`
}
