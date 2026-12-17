import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {createArchive,archiveServer} from './ms-history.mjs'
import {createSync} from './ms-sync.mjs'
import {activate,findExport} from './ms-export.mjs'
import {EventEmitter} from 'node:events'

const chat='Export all Copilot Chat activity history'
const origin='https://account.microsoft.com'
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
test('HTTP/2 errors retry the dedicated browser once and redact navigation details',async t=>{
  const attempts=[]
  const sync=createSync({},async options=>{
    attempts.push(options.http1)
    const page=Object.assign(new EventEmitter(),{
      isClosed:()=>false,
      goto:async()=>{throw Error('net::ERR_HTTP2_PROTOCOL_ERROR at private-url')}
    })
    return {browser:new EventEmitter(),page,close:async()=>page.emit('close')}
  })
  t.after(()=>sync.stop())
  await sync.start({background:true,target:'chat'})
  for(let n=0;n<60&&sync.report().phase!=='paused';n++)await wait(30)
  assert.deepEqual(attempts,[false,true])
  assert.equal(sync.report().phase,'paused')
  assert.match(sync.report().message,/ERR_HTTP2_PROTOCOL_ERROR/)
  assert.doesNotMatch(sync.report().message,/private-url/)
})
test('live history tries a compatible dedicated window on persistent connection failure, then exposes sign-in',async t=>{
  const launches=[]
  const sync=createSync({},async options=>{
    launches.push([options.headless,options.http1,options.compatible])
    const page=Object.assign(new EventEmitter(),{
      isClosed:()=>false,url:()=> 'https://login.live.com/',
      goto:async()=>{
        if(!options.http1)throw Error('net::ERR_HTTP2_PROTOCOL_ERROR')
        if(!options.compatible)throw Object.assign(Error('timeout'),{name:'TimeoutError'})
        return {status:()=>200}
      }
    })
    return {page,browser:new EventEmitter(),close:async()=>page.emit('close')}
  })
  t.after(()=>sync.stop())
  await sync.start({target:'chat',background:true,interval:15})
  for(let n=0;n<110&&sync.report().phase!=='login';n++)await wait(50)
  assert.equal(sync.report().phase,'login')
  assert.deepEqual(launches,[[true,false,false],[true,true,false],[true,true,true],[false,true,true]])
  assert.equal(sync.report().last,null)
})
test('the Microsoft account sign-in button opens the interactive window and resumes export after login', {timeout:30000},async t=>{
  const {browser,page}=await browserFor(t)
  const launches=[]
  const downloads=[]
  let loggedIn=false
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin)return route.abort()
    if(url.pathname==='/download'){
      downloads.push(url.pathname)
      return route.fulfill({contentType:'text/csv',headers:{'Content-Disposition':'attachment; filename="Copilot.csv"'},body:'Conversation,Time,Author,Message\r\nSample,2026-12-17T10:00:00Z,User,test'})
    }
    return route.fulfill({contentType:'text/html; charset=utf-8',body:loggedIn?'<a href="/download">'+chat+'</a>':'<button aria-label="登录到 Microsoft 帐户">登录</button>'})
  })
  const sync=createSync({
    preview:async()=>({fingerprint:'checked'}),
    commit:async()=>({count:1,duplicates:0,flagged:0})
  },async options=>{
    launches.push(options.headless)
    return {browser,page,headless:options.headless,close:async()=>{}}
  })
  t.after(()=>sync.stop())
  await sync.start({target:'chat',background:true,interval:15})
  const until=async phase=>{
    for(let i=0;i<120&&sync.report().phase!==phase;i++)await wait(80)
    assert.equal(sync.report().phase,phase)
  }
  await until('login')
  assert.deepEqual(launches,[true,false])
  assert.equal(sync.report().last,null)
  assert.deepEqual(downloads,[])
  loggedIn=true
  await page.goto(origin+'/account/privacy')
  sync.now()
  await until('waiting')
  assert.equal(sync.report().last.count,1)
  assert.deepEqual(downloads,['/download'])
  assert.deepEqual(launches,[true,false,true])
})
async function browserFor(t){
  const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({acceptDownloads:true})
  await page.addInitScript(()=>{
    window.pointerEvents=[]
    window.keys=[]
    for(const type of ['pointerdown','pointerup','mousedown','mousemove','mouseup','touchstart','dblclick']){
      document.addEventListener(type,()=>window.pointerEvents.push(type),true)
    }
    document.addEventListener('keydown',e=>window.keys.push([e.target.id,e.key]),true)
  })
  return {browser,page}
}
for(const chinese of [true,false]){
  test('Microsoft 365 Chat '+(chinese?'中文':'English')+' exports with Enter, no pointer or unrelated history',{timeout:30000},async t=>{
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qy-ms-chat-'))
    t.after(()=>fs.rmSync(folder,{recursive:true,force:true,maxRetries:5}))
    const archive=createArchive(folder,()=>s=>s.includes('sensitive')?['fixture']:[])
    const {browser,page}=await browserFor(t)
    const requests=[]
    const heading=chinese?'Microsoft 365 应用中的 Copilot':'Copilot in Microsoft 365 apps'
    const action=chinese?'导出所有 Copilot 对话助手活动历史记录':chat
    const body='<section><h2>Copilot apps</h2><a href="/wrong">Export all activity history</a></section>'+
      '<button id="expand" aria-controls="panel" aria-expanded="false">'+heading+'</button>'+
      '<section hidden id="panel"><h2>'+heading+'</h2><button>Delete all Copilot Chat activity history</button>'+
      '<a href="/wrong">Export all activity history</a><a id="export" href="/chat.csv">'+action+'</a></section>'+
      '<script>document.querySelector("#expand").addEventListener("keydown",e=>{if(e.key==="Enter"){e.currentTarget.setAttribute("aria-expanded","true");document.querySelector("#panel").hidden=false}})</script>'
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      if(url.pathname==='/privacy')return route.fulfill({contentType:'text/html; charset=utf-8',body})
      if(url.pathname!=='/favicon.ico')requests.push(url.pathname)
      if(url.pathname!=='/chat.csv')return route.abort()
      return route.fulfill({contentType:'text/csv',headers:{'Content-Disposition':'attachment; filename="chat.csv"'},
        body:'CreatedAt,MessageContent,Author,ChatName\r\n2026-12-16T01:00:00Z,sensitive,User,Demo\r\n2026-12-16T01:00:01Z,reply,Copilot,Demo'})
    })
    const sync=createSync(archive,async()=>({page,browser}))
    t.after(()=>sync.stop())
    await sync.start({target:'chat',keep:true})
    for(const round of [1,2]){
      if(round===2)sync.now()
      for(let n=0;n<200;n++){
        const s=sync.report()
        if(s.phase==='waiting'&&requests.length===round)break
        if(s.phase==='paused')assert.fail(s.message)
        await wait(50)
      }
      const s=sync.report()
      assert.equal(s.phase,'waiting')
      assert.equal(s.target,'chat')
      assert.equal(s.last.count,round===1?2:0)
      assert.equal(s.last.duplicates,round===1?0:2)
    }
    assert.deepEqual(requests,['/chat.csv','/chat.csv'])
    const events=await page.evaluate(()=>[window.pointerEvents,window.keys])
    assert.deepEqual(events,[[],[['expand','Enter'],['export','Enter'],['export','Enter']]])
    const summary=archive.list(new URLSearchParams()).summary
    assert.equal(summary.savedText,1)
    assert.equal(summary.flagged,1)
    assert.equal(summary.answers,1)
    assert.equal(summary.questions,1)
  })
}
test('refuse generic, duplicate, unsafe or mismatched exports and non-dashboard origins',async t=>{
  const {page}=await browserFor(t)
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}))
  for(const location of ['/account/privacy?lang=zh-CN','/zh-CN/account/privacy','/privacy']){
    await page.goto(origin+location)
    await page.setContent('<button>'+chat+'</button>')
    assert.ok(await findExport(page,new Set(),'chat'))
  }
  for(const location of ['/account/profile','/account/privacy-other','/store/privacy']){
    await page.goto(origin+location)
    await page.setContent('<button>'+chat+'</button>')
    assert.equal(await findExport(page,new Set(),'chat'),null)
  }
  await page.goto(origin+'/privacy')
  const lookup=()=>findExport(page,new Set(),'chat')
  await page.setContent('<section><h2>Microsoft 365</h2><a href="/other">Export all activity history</a><button>Delete all Copilot Chat activity history</button></section>')
  assert.equal(await lookup(),null)
  for(const body of ['<button>'+chat+'</button>'+'<button>'+chat+'</button>',
    '<section><h2>Copilot apps</h2><button>'+chat+'</button></section>',
    '<a href="/delete">'+chat+'</a>','<a href="https://example.org/wrong">'+chat+'</a>',
    '<button disabled>'+chat+'</button>','<button aria-label="'+chat+'">清除记录</button>']){
    await page.setContent(body)
    await assert.rejects(async()=>activate(page,await lookup()),/ambiguous|blocked/)
  }
  assert.deepEqual(await page.evaluate(()=>[window.pointerEvents,window.keys]),[[],[]])
  await page.goto('https://example.org/privacy')
  await page.setContent('<button>'+chat+'</button>')
  assert.equal(await lookup(),null)
})
test('sync endpoint rejects unknown and conflicting export sources before launching Edge',async t=>{
  const api=archiveServer(undefined,undefined,async()=>assert.fail('unexpected launch'))
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve))
  t.after(()=>api.close())
  const req=(route,method='POST')=>fetch('http://127.0.0.1:'+api.address().port+route,
    {method,headers:{Origin:'http://127.0.0.1:17862','X-Audit-Action':'local'}})
  for(const target of ['','all','apps&target=chat'])assert.equal((await req('/sync/start?seconds=60&keep=no&target='+target)).status,400)
  assert.equal((await (await req('/sync','GET')).json()).target,'chat')
})
