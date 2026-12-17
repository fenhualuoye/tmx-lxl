import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fetchHistory} from './m365-graph.mjs'
import {mapInteractions,enterprise,enterpriseAlias} from './m365-interactions.mjs'
import {sampleSessions} from './m365-demo.mjs'
import {groupActivity,recentSessions} from './recent-sessions.mjs'
import {copilotTurns} from './copilot-turns.mjs'
import {countCopilot,prepareCopilot} from './copilot-count.mjs'
import {countTokens} from 'gpt-tokenizer/encoding/o200k_base'
const id='01234567-1234-4321-abcd-012345678901'
const env={QY_M365_TENANT_ID:id,QY_M365_USER_ID:id,QY_M365_CLIENT_ID:id,QY_M365_CLIENT_SECRET:'offline-test'}
const now=Date.parse('2026-12-17T10:00:00Z')
const message={id:'001',requestId:'r',sessionId:'s',interactionType:'userPrompt',createdDateTime:'2026-12-17T09:30:00Z',
  body:{contentType:'html',content:'<p>Q &amp; A</p>'}}
const answer={...message,id:'002',interactionType:'aiResponse',createdDateTime:'2026-12-17T09:31:00Z',
  body:{contentType:'html',content:'<attachment id="a"></attachment>'},
  attachments:[{contentType:'application/vnd.microsoft.card.adaptive',content:JSON.stringify({type:'AdaptiveCard',
    body:[{type:'Container',items:[{type:'TextBlock',text:'card reply'},{type:'TextBlock',isVisible:false,text:'hidden'}]}]})}]}
test('Graph paging, role mapping, attachment text, dedupe, request pairing, time range',async()=>{
 let calls=0
 const result=await fetchHistory(env,async (url,options)=>{
   calls++
   assert.equal(options.redirect,'error')
   if(calls===1){
     assert.equal(new URL(url).hostname,'login.microsoftonline.com')
     assert.equal(options.body.get('grant_type'),'client_credentials')
     return Response.json({access_token:'test'})
   }
   const u=new URL(url)
   assert.equal(u.origin,'https://graph.microsoft.com')
   assert.equal(options.headers.Authorization,'Bearer test')
   if(calls===2){
     assert.equal(u.searchParams.get('$filter'),'createdDateTime gt 2026-12-16T10:00:00.000Z and createdDateTime lt 2026-12-17T10:00:00.000Z')
     return Response.json({value:[answer],'@odata.nextLink':url+'&page=2'})
   }
   return Response.json({value:[message,answer,{interactionType:'unknownFutureValue'}]})
 },now)
 assert.equal(calls,3)
 assert.equal(result.skipped,1)
 assert.deepEqual(result.rows.map(r=>r.text),['Q & A','card reply'])
 assert.equal(result.rows[0].turn,result.rows[1].turn)
 assert.equal(result.rows[0].source,enterprise)
 assert.ok(!JSON.stringify(result.rows).includes(id))
})
test('no credentials, forbidden, cyclic, unexpected origin or member fail closed',async()=>{
 await assert.rejects(fetchHistory({},()=>assert.fail('no request expected')),/config/)
 for(const [variant,pattern] of [['deny',/http403/],['loop',/paging/],['host',/paging/],['user',/paging/]]){
   let calls=0
   await assert.rejects(fetchHistory(env,async url=>{
     if(++calls===1)return Response.json({access_token:'test'})
     if(variant==='deny')return new Response(null,{status:403})
     return Response.json({value:[message],'@odata.nextLink':variant==='loop'?url:
       variant==='host'?url.replace('graph.microsoft.com','example.invalid'):url.replace(id,'wrong-user')})
   },now),pattern)
   assert.equal(calls,2)
 }
})
test('reused Graph IDs remain distinct across organizations and members',async()=>{
 const first=async(t,u)=>(await mapInteractions(t,u,[message],s=>s)).rows[0]
 const a=await first('org','member')
 for(const b of [await first('org2','member'),await first('org','other')]){
   assert.notEqual(a.session,b.session)
   assert.notEqual(a.id,b.id)
   assert.notEqual(enterpriseAlias(a.session),enterpriseAlias(b.session))
 }
 const results=await mapInteractions('org','member',[{...message,requestId:null},{...answer,requestId:null}],s=>s)
 assert.notEqual(results.rows[0].turn,results.rows[1].turn)
})
test('A1/A2, B1, A3 stay paired, counted and separate from personal in recent sessions',async()=>{
 const base=await sampleSessions()
 const after=await sampleSessions(true)
 assert.deepEqual(base.map(g=>g.turns.length),[2,1])
 assert.deepEqual(after.map(g=>g.turns.length),[3,1])
 assert.deepEqual(base[1],after[1])
 const g=after[0]
 const counts=countCopilot(prepareCopilot(g.turns),countTokens)
 assert.equal(counts.counted,6)
 const {events,usage}=copilotTurns({session:g.session,source:enterprise,key:enterprise+'/'+g.session},g.turns,counts)
 assert.equal(events.length,3)
 assert.equal(usage.reduce((n,r)=>n+r.total,0),counts.total)
 const groups=groupActivity([],[],[enterprise,'microsoft-copilot-uia','microsoft-copilot-csv'].map((source,i)=>({source,session:g.session,time:10+i,messages:6})))
 assert.equal(recentSessions(groups,'all').length,2)
 assert.deepEqual(recentSessions(groups,enterprise).map(x=>x.source),[enterprise])
 assert.equal(recentSessions(groups,'ms').length,2)
})
