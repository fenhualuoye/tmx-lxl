import {mapInteractions} from './m365-interactions.mjs'
import {decodeHTML} from 'entities'
import {pathToFileURL} from 'node:url'

const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const graph='https://graph.microsoft.com'
const limit=16*1024*1024
// Convert supported HTML into inert audit text. Never render Graph markup.
function plainText(value){
  return decodeHTML(value.replace(/<(?:br\b[^>]*|\/(?:p|li|div|tr|h[1-6]))>/gi,'\n')
    .replace(/<[^>]*>/g,'')).trim()
}
async function readJson(r,budget){
  if(!r.ok)throw Error('http'+r.status)
  const chunks=[]
  for await(const chunk of r.body){
    budget.left-=chunk.byteLength
    if(budget.left<0)throw Error('limit')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
export async function fetchHistory(env,request=fetch,now=Date.now()){
  const tenant=env.QY_M365_TENANT_ID,user=env.QY_M365_USER_ID,client=env.QY_M365_CLIENT_ID
  const secret=env.QY_M365_CLIENT_SECRET
  if(![tenant,user,client].every(x=>typeof x==='string'&&uuid.test(x))||!secret?.trim())throw Error('config')
  const signal=AbortSignal.timeout(45000)
  const options={redirect:'error',signal,cache:'no-store'}
  const auth=await request('https://login.microsoftonline.com/'+tenant+'/oauth2/v2.0/token',{
    ...options,method:'POST',body:new URLSearchParams({client_id:client,client_secret:secret,
      scope:graph+'/.default',grant_type:'client_credentials'})
  })
  if(!auth.ok)throw Error(auth.status===429?'http429':'auth')
  const token=(await readJson(auth,{left:128*1024})).access_token
  if(typeof token!=='string'||!token)throw Error('auth')
  const path='/v1.0/copilot/users/'+user+'/interactionHistory/getAllEnterpriseInteractions'
  const url=new URL(graph+path)
  const iso=ms=>new Date(ms).toISOString()
  url.searchParams.set('$filter','createdDateTime gt '+iso(now-86400000)+' and createdDateTime lt '+iso(now))
  url.searchParams.set('$top','100')
  const seen=new Set(),entries=[],budget={left:limit}
  let next=url.href
  while(next){
    const page=new URL(next)
    if(page.origin!==graph||page.username||page.password||page.hash||page.pathname.toLowerCase()!==path.toLowerCase()||seen.has(page.href))throw Error('paging')
    if(seen.size>=100)throw Error('limit')
    seen.add(page.href)
    const response=await request(page.href,{...options,headers:{Authorization:'Bearer '+token,Accept:'application/json'}})
    const data=await readJson(response,budget)
    if(!Array.isArray(data.value))throw Error('schema')
    if(entries.length+data.value.length>10000)throw Error('limit')
    entries.push(...data.value)
    next=data['@odata.nextLink']??null
    if(next!==null&&(typeof next!=='string'||!next))throw Error('paging')
  }
  return mapInteractions(tenant,user,entries,plainText)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const result=await fetchHistory(process.env)
    if(process.argv[2]!=='--content')for(const row of result.rows)row.text=null
    process.stdout.write(JSON.stringify(result))
  }catch(err){
    const known=['config','auth','http401','http403','http404','http429','paging','limit','schema']
    process.stdout.write(JSON.stringify({error:known.includes(err.message)?err.message:'network'}))
    process.exitCode=1
  }
}
