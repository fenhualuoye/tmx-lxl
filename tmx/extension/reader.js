(()=>{
 if(globalThis.auditReaderInstalled)return
 globalThis.auditReaderInstalled=true
 const state={active:false,paused:false,status:'尚未授权',mode:'metadata'}
 const pair=new AuditPair()
 let port,timer,generation=0,scope='',stable=0
 function allowed(){return location.origin==='https://m365.cloud.microsoft'&&/^\/(?:chat|copilot)(?:\/|$)/i.test(location.pathname)}
 function clear(){
  generation++
  clearInterval(timer)
  pair.reset()
  stable=0
  if(port){const p=port;port=null;p.disconnect()}
 }
 function stop(reason){clear();Object.assign(state,{active:false,paused:false,status:reason})}
 const match=/^(你说过|你说了|你说|您说|You said|Copilot\s*(?:回复|说过|说|said))\s*[:：]\s*([\s\S]*)$/i
 function snapshot(){
  const main=document.querySelector('main,[role="main"]')
  if(!main)return
  const rows=[]
  let parent=null
  for(const el of main.querySelectorAll('[aria-label]')){
   if(parent?.contains(el)||el.closest('nav,aside,button,textarea,input,[role="button"],[role="navigation"],[contenteditable="true"],[aria-hidden="true"]')||!el.getClientRects().length)continue
   const m=el.getAttribute('aria-label').trim().match(match)
   if(!m)continue
   parent=el
   const value=m[2].trim()||(el.innerText||'').replace(/^(?:你说过|你说了|你说|您说|You said|Copilot\s*(?:回复|说过|说|said))\s*[:：]/i,'').trim()
   if(/^copilot/i.test(m[1])){
    if(rows.length&&!rows.at(-1).a)rows.at(-1).a=value
   }else if(value)rows.push({q:value,a:''})
  }
  const busy=Array.from(main.querySelectorAll('button,[role="button"]')).some(el=>el.getClientRects().length&&/^(停止生成|停止响应|停止回复|Stop generating|Stop responding|Stop response)$/i.test((el.getAttribute('aria-label')||el.innerText||'').trim()))
  const path=location.pathname+location.search+location.hash
  return {scope:path,rows,busy}
 }
 function start(){
  clear()
  const g=generation
  Object.assign(state,{active:true,paused:false,status:'正在连接本机审计中心'})
  const p=port=chrome.runtime.connect({name:'copilot'})
  p.onDisconnect.addListener(()=>{void chrome.runtime.lastError;if(g===generation)stop('连接已断开，请检查本机注册后重新授权')})
  p.onMessage.addListener(msg=>{
   if(g!==generation)return
   if(msg.type==='error'){stop('本机未就绪，请检查注册、控制窗口和自检结果');return}
   if(msg.type==='saved'){state.status='已接入，最近一轮已提交';return}
   if(msg.type!=='ready'||!allowed())return
   state.status='已授权，等待识别对话'
   timer=setInterval(()=>{
    if(!allowed()){stop('已离开对话页面');return}
    p.postMessage({type:'ping'})
    const s=snapshot()
    if(!s){pair.reset();stable=0;state.status='未识别到聊天区域';return}
    if(scope!==s.scope){scope=s.scope;stable=0;pair.reset()}
    if(stable++<2){pair.reset();return}
    if(!s.rows.length){pair.reset();state.status='等待可识别的对话，首轮可能跳过';return}
    if(!pair.base)state.status='已识别对话，等待新增问答'
    const r=pair.scan(s)
    if(r){
     if(r.q.length+r.a.length>65536)r.q=r.a="[正文未保存]"
     if(state.mode==='metadata')r.q=r.a='[正文未保存]'
     p.postMessage({type:'pair',...r,id:crypto.randomUUID()})
    }
   },850)
  })
  p.postMessage({type:'start',mode:state.mode})
 }
 chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||sender.tab)return
  if(m.action==='grant'&&!state.active&&allowed()){
   state.mode=m.mode==='masked'?'masked':'metadata'
   start()
  }else if(m.action==='pause'&&state.active){
   clear();state.paused=true;state.status='已暂停'
  }else if(m.action==='resume'&&state.paused&&allowed())start()
  else if(m.action==='stop')stop('已撤销')
  reply({...state})
 })
 addEventListener('pagehide',()=>stop('已关闭'))
})()
