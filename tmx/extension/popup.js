const $=s=>document.getElementById(s)
$('id').textContent='扩展 ID  '+chrome.runtime.id
let current
async function update(action){
 try{
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
  const u=new URL(tab.url)
  if(u.origin!=='https://m365.cloud.microsoft'||!/^\/(?:chat|copilot)(?:\/|$)/i.test(u.pathname))throw Error()
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['pair.js','reader.js']})
  const s=await chrome.tabs.sendMessage(tab.id,{action,mode:$('body').checked?'masked':'metadata'})
  current=s
  $('state').textContent=s.status
  $('body').disabled=$('start').disabled=s.active
  if(s.active)$('body').checked=s.mode==='masked'
  $('stop').disabled=$('pause').disabled=!s.active
  $('pause').textContent=s.paused?'继续':'暂停'
 }catch{
  $('state').textContent='请在 m365.cloud.microsoft 的 Chat 或 Copilot 对话页打开'
  for(const k of ['pause','start','stop'])$(k).disabled=true
 }
}
$('start').onclick=()=>update('grant')
$('pause').onclick=()=>update(current?.paused?'resume':'pause')
$('stop').onclick=()=>update('stop')
update('status')
