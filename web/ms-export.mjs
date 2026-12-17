// Microsoft account privacy dashboard. Never send input to the Windows desktop.
export const dashboard='https://account.microsoft.com/privacy'
export function dashboardPage(page) {
  const url=new URL(page.url())
  return url.origin==='https://account.microsoft.com' && /^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:account\/)?privacy(?:\/|$)/i.test(url.pathname)
}
const apps=/^(?:Microsoft\s*)?Copilot\s*(?:apps?|应用(?:程序)?|應用程式|應用)$/i
const chat=/^(?:Copilot in Microsoft\s*365 apps|Microsoft\s*365\s*(?:应用(?:程序)?|應用程式)中(?:的)?\s*Copilot|Microsoft\s*365\s*Copilot(?:\s*Chat)?|Copilot\s*(?:Chat|对话助手|聊天))$/i
const appsExport=/^(?:Export all activity history|Export all Copilot apps? activity history|导出(?:所有|全部)(?:\s*Copilot\s*应用)?活动历史(?:记录)?|匯出所有活動(?:歷程記錄|記錄|歷程))$/i
const chatExport=/^(?:Export all Copilot Chat activity history|导出(?:所有|全部)\s*Copilot\s*(?:对话助手|聊天|Chat)\s*(?:的)?活动历史(?:记录)?|匯出所有\s*Copilot\s*(?:聊天|交談|Chat)\s*活動(?:歷程記錄|記錄|歷程))$/i
const path=[
  /^(?:Empower your productivity|提高工作效率|提升工作效率|提高生产力|提升生產力)$/i,
  /^(?:Microsoft\s+)?Copilot$/i,
  /^(?:Your Copilot apps? activity history|(?:你的|您的)?\s*Copilot\s*(?:应用(?:程序)?活动历史记录|應用程式活動記錄))$/i
]
export const label=(root,pattern)=>root.getByRole('button',{name:pattern})
 .or(root.getByRole('link',{name:pattern}))
 .or(root.getByRole('tab',{name:pattern}))
 .or(root.getByRole('menuitem',{name:pattern})).filter({visible:true})

// Bind the same element that was checked. Never fall back to pointer input.
export async function activate(page,control){
  if(!dashboardPage(page))throw Error('login')
  const el=await control.elementHandle({timeout:3000})
  if(!el||!await el.isVisible())throw Error('ambiguous')
  if(await el.isDisabled())throw Error('blocked')
  const safe=await el.evaluate(node=>{
    const href=node.getAttribute('href')
    const danger=/delete|remove|clear|erase|删除|清除|移除|清空|刪除/i
    if(danger.test([node.innerText,node.getAttribute('aria-label'),node.title,href].join(' ')))return false
    if(href&&new URL(href,location.href).origin!==location.origin)return false
    return !node.closest('[role="alertdialog"],[aria-modal="true"] form') &&
      !node.matches('input,textarea,[contenteditable=true]') &&
      node.getAttribute('aria-disabled')!=='true'
  })
  if(!safe||!dashboardPage(page))throw Error('ambiguous')
  await el.press('Enter',{timeout:5000})
}

async function scopeOf(control){
  return control.evaluate(node=>{
    const scope=text=>{
      const a=/(?:^|\s)(?:Microsoft\s*)?Copilot\s*(?:apps?\b|应用(?:程序)?|應用程式|應用)(?:\s|$)/i.test(text)
      const m=/Microsoft\s*365|Copilot\s*(?:Chat\b|对话助手|聊天|交談)/i.test(text)
      return a&&m?'mixed':m?'chat':a?'apps':null
    }
    for(let parent=node.parentElement;parent&&parent!==document.body;parent=parent.parentElement){
      const named=(parent.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>document.getElementById(id)?.innerText||'')
      if(parent.id){
        for(const tab of document.querySelectorAll('[aria-controls]')){
          if(tab.getAttribute('aria-controls')===parent.id&&
             (tab.getAttribute('aria-selected')==='true'||tab.getAttribute('aria-expanded')==='true'))named.push(tab.innerText)
        }
      }
      named.push(parent.getAttribute('aria-label')||'')
      for(const h of parent.querySelectorAll(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > [role=heading],:scope > summary,:scope > button[aria-expanded]')){
        if(h!==node&&h.getClientRects().length)named.push(h.innerText)
      }
      const found=scope(named.join(' ').replace(/\s+/g,' ').trim())
      if(found)return found
    }
    return null
  })
}

export async function findExport(page,visited,target){
  if(!dashboardPage(page))return null
  const isChat=target==='chat'
  const buttons=label(page,isChat?chatExport:appsExport)
  const matches=await buttons.count()
  if(matches>1)throw Error('ambiguous')
  if(matches===1){
    const scope=await scopeOf(buttons)
    // "Export all activity history" is generic. Require the Copilot apps section.
    // The exact Chat export name is product-specific even in a detached menu.
    if(scope===target||(isChat&&!scope)){
      if(await buttons.isDisabled())throw Error('blocked')
      return buttons
    }
  }
  const steps=[...path,isChat?chat:apps]
  for(let i=steps.length-1;i>=0;i--){
    if(visited.has(i))continue
    const item=label(page,steps[i])
    const count=await item.count()
    if(!count)continue
    if(count>1)throw Error('ambiguous')
    visited.add(i)
    if(await item.getAttribute('aria-expanded')==='true'||await item.getAttribute('aria-selected')==='true'){
      for(let n=0;n<i;n++)visited.add(n)
      break
    }
    await activate(page,item)
    for(let n=0;n<i;n++)visited.add(n)
    return null
  }
  if(matches)throw Error('ambiguous')
  return null
}
