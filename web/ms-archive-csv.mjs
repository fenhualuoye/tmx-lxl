// A local snapshot, deliberately identified separately from a Microsoft account export.
const cell=value=>{
  let s=String(value??'')
  // Quoting alone does not stop a spreadsheet from evaluating an untrusted formula.
  if(/^[\s\u200b\ufeff]*[+=@\-＝＋＠－]|^[\t\r\n]/u.test(s))s="'"+s
  return '"'+s.replaceAll('"','""')+'"'
}
export function csvSnapshot(items){
 const labels={user:'用户',assistant:'Copilot',unknown:'未知'}
 const rows=[['会话','时间','作者','消息','来源','正文状态','消息编号']]
 const seen=new Set()
 for(const m of [...items].sort((a,b)=>(a.time??Infinity)-(b.time??Infinity))){
   if(!m.id||seen.has(m.id))throw Error('重复或缺失消息编号，请刷新后重试。')
   seen.add(m.id)
   const hidden=m.hits?.length>0
   const text=hidden?'':m.text??''
   const flag=hidden?'已隐藏':text?'有正文':'未保存'
   const source=m.source==='microsoft-copilot-uia'?'乾元桌面采集':'乾元 CSV 导入'
   rows.push([m.session,m.time==null?'':new Date(m.time).toISOString(),labels[m.role]||'未知',text,source,flag,m.id])
 }
 return '\ufeff'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'
}
export async function collectPages(request,params={}){
 const query=new URLSearchParams(params)
 const records=[]
 let total,pages
 for(let page=1;page===1||page<=pages;page++){
   query.set('page',String(page))
   const x=await request('/messages?'+query.toString())
   if(page===1){total=x.total;pages=x.pages}
   if(x.page!==page||!Number.isSafeInteger(pages)||pages<1||x.pages!==pages||x.total!==total||!Array.isArray(x.items))throw Error('导出期间记录有变化，请重新导出。')
   records.push(...x.items)
 }
 if(records.length!==total||new Set(records.map(r=>r.id)).size!==total)throw Error('记录数量有变化，请重新导出。')
 return records
}
