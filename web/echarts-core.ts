import {ref,watch,onBeforeUnmount,type ComputedRef} from 'vue/dist/vue.esm-bundler.js'
import {init,use,type EChartsType} from 'echarts/core'
import {PieChart,BarChart} from 'echarts/charts'
import {GridComponent,TooltipComponent} from 'echarts/components'
import {CanvasRenderer} from 'echarts/renderers'
import './agent-share.css'

use([BarChart,PieChart,GridComponent,TooltipComponent,CanvasRenderer])

// Only the aggregates shown on screen are compared, never the audit records.
export function useAuditChart<T>(data:ComputedRef<T>,options:(data:T)=>{tooltip:object,series:object[]},mode?:{entrance:'rise'}) {
  const plot=ref<HTMLDivElement|null>(null)
  let chart:EChartsType|undefined
  let observer:ResizeObserver|undefined
  let entered=false
  let frame=0
  let last=''
  let started=0
  let visible=true
  let visibility:IntersectionObserver|undefined
  function dispose(){
    cancelAnimationFrame(frame)
    visibility?.disconnect()
    observer?.disconnect()
    chart?.dispose()
    chart=undefined
    entered=false
    started=0
    last=''
  }
  function paint(){
    const el=plot.value
    if(!el?.clientWidth||!el.clientHeight||!visible)return
    chart??=init(el,undefined,{renderer:'canvas'})
    const option=options(data.value)
    const motion=!window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const rise=mode?.entrance==='rise'&&motion&&!entered
    const base={
      ...option,
      textStyle:{fontFamily:'"Segoe UI","Microsoft YaHei",sans-serif',color:'#f5f7fa'},
      tooltip:{
        ...option.tooltip,renderMode:'richText',confine:true,transitionDuration:0,
        backgroundColor:'#222832',borderColor:'#3c4756',borderWidth:1,padding:[8,10],
        textStyle:{color:'#f5f7fa',fontSize:12,lineHeight:19}
      },
      animation:motion&&!entered&&!rise,animationDurationUpdate:0
    }
    last=JSON.stringify(data.value)
    cancelAnimationFrame(frame)
    if(!rise){
      chart.setOption(base)
      entered=true
      return
    }
    // Keep the axes fixed. Both parts of the stack share a zero baseline.
    const bars=data.value as unknown as {n:number}[]
    const peak=Math.max(1,...bars.map(b=>b.n))
    const unit=10**Math.floor(Math.log10(peak))
    const ceiling=Math.ceil(peak/(unit/2))*(unit/2)
    const fixed={...base,yAxis:{...(option as any).yAxis,max:Math.max(1,Math.ceil(ceiling))}}
    const stacked=(elapsed:number)=>option.series.map((series:any)=>({
      ...series,data:series.data.map((datum:any,index:number)=>{
        const t=Math.min(1,Math.max(0,(elapsed-index*14)/1050))
        const scale=t*t*(3-2*t)
        return typeof datum==='number'?datum*scale:{...datum,value:datum.value*scale}
      })
    }))
    chart.setOption({...fixed,series:stacked(0)})
    const step=(now:number)=>{
      if(!chart||plot.value!==el)return
      if(!started)started=now
      const elapsed=now-started-90
      if(elapsed>=1050+(bars.length-1)*14){
        chart.setOption(fixed)
        entered=true
        return
      }
      chart.setOption({series:stacked(elapsed),animation:false})
      frame=requestAnimationFrame(step)
    }
    frame=requestAnimationFrame(step)
  }
  watch(plot,el=>{
    dispose()
    if(!el)return
    visible=mode?.entrance!=='rise'||typeof IntersectionObserver==='undefined'
    if(!visible){
      visibility=new IntersectionObserver(entries=>{
        if(plot.value!==el||!entries.some(e=>e.isIntersecting))return
        visible=true
        visibility?.disconnect()
        paint()
      })
      visibility.observe(el)
    }
    paint()
    observer=new ResizeObserver(()=>{
      if(!chart)return paint()
      if(el.clientWidth&&el.clientHeight&&(chart.getWidth()!==el.clientWidth||chart.getHeight()!==el.clientHeight))chart.resize()
    })
    observer.observe(el)
  },{flush:'post'})
  watch(()=>JSON.stringify(data.value),signature=>{if(chart&&signature!==last)paint()},{flush:'post'})
  onBeforeUnmount(dispose)
  return plot
}
