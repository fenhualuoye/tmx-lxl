// Only desktop integration lives here. The parent owns HTTP, storage and policy.
import {createInterface} from 'node:readline'
import {desktopAdapters} from './desktop-audit.mjs'
import {classifyImportedText} from './privacy.mjs'
import {startArchive} from './ms-history.mjs'
import {startDesktopServer} from './ms-uia.mjs'
import {dialogueLog} from './dialogues.mjs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const host='127.0.0.1:17862'
const reply=(out)=>process.stdout.write(JSON.stringify(out)+'\n')
console.log=(...args)=>console.error(...args)
const desktop=desktopAdapters({
 directory:root,configPath:path.join(process.env.CODEX_HOME||path.join(process.env.USERPROFILE,'.codex'),'config.toml'),
 sanitize:text=>classifyImportedText()(text).length?'redacted':text,
 writeTool:value=>reply({record:'events',value}),
 writeUsage:value=>reply({record:'usage',value}),
 writeDialogue:dialogueLog(root, classifyImportedText, value=>reply({record:'messages',value})).github
})
let archive=null,live=null
async function ensureListener(port,start){
 const url='http://127.0.0.1:'+port+(port===17867?'/status':'/sync')
 try{
   const r=await fetch(url,{headers:{Origin:'http://'+host,'X-Audit-Action':'local'},redirect:'error',signal:AbortSignal.timeout(2000)})
   const status=await r.json()
   if(!r.ok||typeof status.active!=='boolean')throw Error('Unexpected listener')
   return null
 }catch(e){
   if(e.cause?.code!=='ECONNREFUSED')throw e
   const server=start()
   if(!server.listening)await once(server,'listening')
   return server
 }
}
async function dispatch(m){
 if(m.url==='/init'){
   archive=await ensureListener(17866,startArchive)
   live=await ensureListener(17867,startDesktopServer)
   if(m.track)void desktop.change('microsoft','connect')
   return reply({status:200,data:desktop.status()})
 }
 if(!m.url.startsWith('/desktop/'))return reply({status:404,data:{}})
 await desktop.route({url:m.url,method:m.method,headers:{origin:'http://'+host,'x-audit-action':'local','x-audit-content':m.content?'yes':'no'}},(data,status=200)=>reply({status,data}),host)
}
const lines=createInterface({input:process.stdin,crlfDelay:Infinity})
try{
 for await(const line of lines){
  try{await dispatch(JSON.parse(line))}catch{reply({status:500,data:{}})}
 }
}finally{desktop.close();archive?.close();live?.close();process.exit(0)}
