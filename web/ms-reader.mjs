import path from 'node:path'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const web=path.dirname(fileURLToPath(import.meta.url))
const cs=path.join(web,'windows','CopilotReader.cs')
// A running Windows reader may hold its image open across an upgrade.
const revision=createHash('sha256').update(fs.readFileSync(cs)).digest('hex').slice(0,16)
const exe=path.resolve(web,'..','target','ms-uia','CopilotReader-'+revision+'.exe')
const exec=promisify(execFile)
export async function prepareReader(){
  if(process.platform!=='win32')throw Error('windows')
  if(fs.existsSync(exe))return
  const fx=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319')
  const references=['UIAutomationClient','UIAutomationTypes','WindowsBase'].map(name=>'/reference:'+path.join(fx,'WPF',name+'.dll'))
  fs.mkdirSync(path.dirname(exe),{recursive:true})
  await exec(path.join(fx,'csc.exe'),['/nologo','/codepage:65001','/optimize+','/target:exe','/out:'+exe,
    ...references,'/reference:System.Web.Extensions.dll',cs],{timeout:25000,windowsHide:true})
}
export async function readCopilot(signal,probe=false){
  const {stdout}=await exec(exe,[probe?'--probe':'--snapshot'],{
    windowsHide:true,encoding:'utf8',timeout:9000,signal,maxBuffer:5*1024*1024
  })
  return JSON.parse(stdout.replace(/^\uFEFF/,''))
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    await prepareReader()
    console.log(JSON.stringify(await readCopilot(undefined,true)))
  }catch(err){
    if(err.stdout&&err.stdout.includes('error CS'))console.error(err.stdout.slice(0,900))
    else console.error('无法检查 Microsoft Copilot 采集组件。')
    process.exitCode=1
  }
}
