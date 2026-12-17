// Prefer the normal service. During an in-place upgrade only, a temporary
// local pair owns capture and imports until the original bridge exits.
export async function copilotPorts(){
 const headers={Origin:'http://127.0.0.1:17862','X-Audit-Action':'local'}
 const standard={archive:'http://127.0.0.1:17866',desktop:'http://127.0.0.1:17867'}
 const temporary={archive:'http://127.0.0.1:17868',desktop:'http://127.0.0.1:17869'}
 const read=async base=>{
   const r=await fetch(base+'/sync',{headers,cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(1500)})
   if(!r.ok)throw Error('offline')
   return r.json()
 }
 try{
   const s=await read(standard.archive)
   if(s.liveCsv||s.active)return standard
   if((await read(temporary.archive)).liveCsv===true)return temporary
 }catch{}
 return standard
}
