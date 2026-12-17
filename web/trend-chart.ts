import {computed} from 'vue/dist/vue.esm-bundler.js'
import {useAuditChart} from './echarts-core'

type Bar = {t:number,n:number,bad:number,height:number}
const pad=(n:number)=>String(n).padStart(2,'0')
const hour=(t:number)=>pad(new Date(t).getHours())+':00'
const format=(value:number)=>value.toLocaleString('zh-CN')

function trendOptions(bars:Bar[]){
  const series={
    type:'bar',stack:'calls',barMaxWidth:21,barWidth:'65%',cursor:'default',
    animation:false,
    emphasis:{focus:'series'}
  }
  const axisLabel={color:'#9fa9b8',fontSize:11,hideOverlap:true}
  return {
    grid:{top:12,bottom:26,left:38,right:12},
    tooltip:{
      trigger:'axis',axisPointer:{type:'shadow',shadowStyle:{color:'rgba(139,213,255,0.08)'}},
      formatter:(items:{dataIndex:number}[])=>{
        const row=bars[items[0]?.dataIndex]
        if(!row)return ''
        const date=new Date(row.t)
        return (date.getMonth()+1)+' 月 '+date.getDate()+' 日  '+hour(row.t)+'–'+hour(row.t+3600000)+
          '\n调用  '+format(row.n)+'\n成功  '+format(row.n-row.bad)+'\n失败  '+format(row.bad)
      }
    },
    xAxis:{type:'category',data:bars.map(b=>hour(b.t)),axisTick:{show:false},
      axisLine:{lineStyle:{color:'#333c49'}},axisLabel:{...axisLabel,margin:10}},
    yAxis:{type:'value',minInterval:1,splitNumber:4,axisLabel:{...axisLabel,
      formatter:(n:number)=>n>=10000?Number((n/10000).toFixed(1))+'万':String(n)},
      splitLine:{lineStyle:{color:'#272e38',type:'dashed'}}},
    series:[
      {...series,id:'success',name:'成功',itemStyle:{color:'#8bd5ff'},
        data:bars.map(b=>({value:b.n-b.bad,itemStyle:{borderRadius:b.bad?0:[3,3,0,0]}}))},
      {...series,id:'failed',name:'失败',itemStyle:{color:'#ff9e63',borderRadius:[3,3,0,0]},
        data:bars.map(b=>b.bad)}
    ]
  }
}

export default {
  name:'TrendChart',
  props:{bars:{type:Array,default:()=>[]}},
  setup(props:{bars:Bar[]}){
    const bars=computed(()=>props.bars)
    const total=computed(()=>bars.value.reduce((sum,b)=>sum+b.n,0))
    const failed=computed(()=>bars.value.reduce((sum,b)=>sum+b.bad,0))
    const plot=useAuditChart(bars,trendOptions,{entrance:'rise'})
    return {plot,total,failed,format}
  },
  template:`
  <article class="audit-chart trend-chart" aria-labelledby="trend-chart-title">
    <div class="trend-chart-head">
      <h2 id="trend-chart-title">调用趋势</h2>
      <div class="trend-chart-legend">
        <span>成功 <b>{{format(total-failed)}}</b></span>
        <span>失败 <b>{{format(failed)}}</b></span>
      </div>
    </div>
    <p>最近 24 个整点时段，共 {{format(total)}} 次调用</p>
    <div v-if="total" ref="plot" class="trend-chart-plot" role="img" :aria-label="'最近 24 个整点时段成功 '+(total-failed)+' 次，失败 '+failed+' 次'"></div>
    <div v-else class="audit-chart-empty" role="status">近 24 小时暂无调用</div>
  </article>`
}
