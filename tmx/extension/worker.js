chrome.runtime.onConnect.addListener(port=>{
 const sender=port.sender
 if(port.name!=='copilot'||sender?.id!==chrome.runtime.id||sender.frameId!==0||
  !sender.tab||!/^https:\/\/m365\.cloud\.microsoft\/(?:chat|copilot)(?:[/?#]|$)/i.test(sender.url||'')){
  port.disconnect();return
 }
 const id=sender.tab.id
 let host,ended=false
 function badge(text){
  chrome.action.setBadgeText({tabId:id,text}).catch(()=>{})
  if(text)chrome.action.setBadgeBackgroundColor({tabId:id,color:'#087562'}).catch(()=>{})
 }
 function close(){
  if(ended)return
  ended=true
  badge('')
  if(host)host.disconnect()
  port.disconnect()
 }
 port.onDisconnect.addListener(close)
 port.onMessage.addListener(msg=>{
  if(ended)return
  if(!host&&msg.type==='start'){
   host=chrome.runtime.connectNative('local.audit.copilot')
   host.onDisconnect.addListener(()=>{void chrome.runtime.lastError;close()})
   host.onMessage.addListener(r=>{
    if(ended)return
    if(r.type==='ready')badge('ON')
    port.postMessage(r)
   })
  }
  if(host)host.postMessage(msg)
 })
})
