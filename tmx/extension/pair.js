(()=>{
 if(globalThis.AuditPair)return
 // A new final question must appear after the baseline, while generation is observable.
 class Pair{
  reset(){this.base=null;this.pending=null}
  scan(s){
   const {scope,rows,busy}=s
   const ids=rows.map(r=>r.q)
   const prev=this.base
   this.base={scope,ids}
   if(!prev||prev.scope!==scope||!rows.length){
    this.pending=null
    return
   }
   const row=rows.at(-1)
   if(ids.length===prev.ids.length+1&&prev.ids.every((v,i)=>v===ids[i])&&
       (busy||!row.a)&&row.q){
    this.pending={ids,busy:false,answer:null}
   }
   const p=this.pending
   if(!p)return
   if(ids.length!==p.ids.length||ids.some((v,i)=>v!==p.ids[i])){
    this.pending=null
    return
   }
   if(busy){p.busy=true;p.answer=null;return}
   if(!p.busy||!row.a)return
   if(row.a!==p.answer){p.answer=row.a;return}
   this.pending=null
   return {q:row.q,a:row.a}
  }
 }
 globalThis.AuditPair=Pair
})()
