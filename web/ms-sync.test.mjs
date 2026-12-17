import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {createSync,openEdge} from './ms-sync.mjs'
import {createArchive} from './ms-history.mjs'

test('Edge isolated fixture: export scope, immediate import, duplicates, consent and stop', {timeout:35000}, async t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qy-export-'))
 const archive=createArchive(folder,()=>v=>v.includes('private')?['演示规则']:[])
 const browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true})
 t.after(async()=>{await browser.close();fs.rmSync(folder,{recursive:true,force:true})})
 const page=await browser.newPage({acceptDownloads:true})
 const calls=[]
 let generation=0
 const csv='Conversation,Time,Author,Message\r\nSample,2026-12-01T10:00:00Z,User,private\r\nSample,2026-12-01T10:00:01Z,Copilot,example'
 await page.route('**/*',route=>{
   const url=new URL(route.request().url())
   if(url.origin!=='https://account.microsoft.com')return route.abort()
   if(url.pathname==='/privacy')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<section><h2>Microsoft 365</h2><a href="/wrong">Export all Copilot Chat activity history</a></section><section><h2>Copilot apps</h2><a href="/remove">Delete all activity history</a><button id="export">Export all activity history</button></section><script>const btn=document.getElementById("export");btn.onclick=async()=>{const blob=await (await fetch("/copilot.csv")).blob();const a=document.createElement("a");a.download="copilot.csv";a.href=URL.createObjectURL(blob);a.click()}</script>'})
   calls.push(url.pathname)
   if(url.pathname!=='/copilot.csv')return route.abort()
   generation++
   return route.fulfill({contentType:'text/csv',headers:{'Content-Disposition':'attachment; filename="Copilot.csv"'},body:csv+(generation===2?'\r\nSample,2026-12-01T10:00:02Z,User,third':'')})
 })
 const sync=createSync(archive,async()=>({browser,page}))
 const until=async count=>{
   for(let i=0;i<110;i++){
     if(sync.report().phase==='paused')throw Error(sync.report().message)
     if(sync.report().phase==='waiting'&&generation===count)return
     await new Promise(r=>setTimeout(r,90))
   }
   throw Error('fixture sync timeout '+sync.report().phase)
 }
 await sync.start({interval:60,keep:false})
 await until(1)
 assert.equal(sync.report().last.count,2)
 assert.equal(sync.report().last.flagged,1)
 sync.now()
 sync.now()
 await until(2)
 assert.equal(sync.report().last.count,1)
 assert.equal(sync.report().last.duplicates,2)
 const log=archive.list(new URLSearchParams())
 assert.equal(log.total,3)
 assert(log.items.every(r=>r.text===null))
 assert.deepEqual(calls.filter(p=>p!=='/favicon.ico'),['/copilot.csv','/copilot.csv'])
 await sync.stop()
 assert.equal(sync.report().active,false)
 assert.equal(browser.isConnected(),false)
})

async function until(sync,phase){
 for(let i=0;i<300;i++){
   const state=sync.report()
   if(state.phase===phase)return state
   if(['paused','off'].includes(state.phase))throw Error(state.message)
   await new Promise(resolve=>setTimeout(resolve,50))
 }
 throw Error('fixture timeout '+JSON.stringify(sync.report()))
}

test('dedicated Edge profile switches after one import, persists, and prompts only once on expiry',{timeout:60000},async t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qy-profile-'))
 const archive=createArchive(folder,()=>()=>[])
 const launches=[]
 const launch=chromium.launchPersistentContext.bind(chromium)
 let exports=0,mode='normal',page
 t.mock.method(chromium,'launchPersistentContext',async (profile,options)=>{
   assert.equal(profile,path.join(folder,'QianyuanAudit','MicrosoftCopilot'))
   launches.push(options.headless)
   const context=await launch(profile,{...options,headless:true})
   page=context.pages()[0]
   await context.route('**/*',route=>{
     const url=new URL(route.request().url())
     if(url.origin!=='https://account.microsoft.com')return route.abort()
     if(url.pathname==='/privacy'){
       if(mode==='wrong')return route.fulfill({contentType:'text/html',body:'<button role="tab" aria-selected="true">Copilot apps</button><section><h2>Microsoft 365</h2><a href="/export">Export all activity history</a></section>'})
       if(mode==='expired'&&options.headless)return route.fulfill({contentType:'text/html',body:'<button>Sign in</button>'})
       const init=options.headless?'':'localStorage.setItem("mock","ready");'
       return route.fulfill({contentType:'text/html',body:'<section hidden><h2>Copilot apps</h2><a href="/export">Export all activity history</a></section><script>'+init+'if(localStorage.getItem("mock")==="ready")document.querySelector("section").hidden=false</script>'})
     }
     if(url.pathname!=='/export')return route.abort()
     exports++
     return route.fulfill({contentType:'text/csv',headers:{'Content-Disposition':'attachment; filename="Copilot.csv"'},body:'Conversation,Time,Author,Message\r\nMock,2026-12-16T06:00:00Z,User,test'})
   })
   return context
 })
 const sync=createSync(archive,options=>openEdge(options,folder))
 t.after(async()=>{
   await sync.stop()
   fs.rmSync(folder,{recursive:true,force:true,maxRetries:10,retryDelay:150})
 })
 await sync.start({background:true,keep:true})
 const first=await until(sync,'waiting')
 assert.deepEqual(launches,[false,true])
 assert.equal(first.headless,true)
 assert.equal(first.last.savedText,1)
 assert.equal(exports,1)
 await sync.stop()
 assert.equal(page.isClosed(),true)
 await sync.start({background:true})
 const second=await until(sync,'waiting')
 assert.equal(second.last.duplicates,1)
 assert.deepEqual(launches,[false,true,true])
 assert.equal(exports,2)
 mode='wrong'
 sync.now()
 assert.match((await until(sync,'paused')).message,/唯一/)
 assert.equal(exports,2)
 mode='expired'
 sync.now()
 const failed=await until(sync,'paused')
 assert.match(failed.message,/登录状态/)
 assert.equal(exports,3)
 assert.deepEqual(launches,[false,true,true,false,true])
 sync.now()
 await until(sync,'paused')
 assert.equal(launches.length,5)
 await sync.stop()
 assert.equal(sync.report().headless,false)
 assert.equal(sync.report().next,null)
})

