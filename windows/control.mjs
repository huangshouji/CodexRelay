import { spawn } from 'node:child_process'
import { uuid } from './lib/state.mjs'
const origin='http://127.0.0.1:17592'
async function api(route,body){
  const r=await fetch(origin+'/'+route,{method:body?'POST':'GET',headers:{'X-Relay-Manager':'1','X-Relay-CLI':'1',
    'Content-Type':'application/json',Origin:origin},redirect:'error',signal:AbortSignal.timeout(10500),
    body:body?JSON.stringify(body):undefined})
  if(!r.ok)throw new Error('状态不可用')
  return r.json()
}
async function main(action){
  if(action==='stop'){await api('shutdown',{id:'shutdown'});return}
  if(action==='revoke'){await api('revoke-all',{id:'all'});console.log('已撤销全部配对。');return}
  const info=await api('status')
  if(!['handoff','status'].includes(action))throw new Error('Unknown action')
  const handoff=action==='handoff'
  const id=process.env.CODEX_THREAD_ID
  if(handoff&&!uuid.test(id))throw new Error('Invalid thread')
  const suffix=handoff?'#/'+id:''
  console.log('本机服务运行中，有效配对 '+info.sessions.length+' 个。')
  console.log(info.lan?'局域网  '+info.lan.url+suffix:'局域网入口暂停。')
  console.log(info.tail?'Tailscale  '+info.tail.url+suffix:info.note)
  if(handoff&&(info.lan||info.tail)){
    const child=spawn(process.env.SystemRoot+'\\explorer.exe',[origin+'/'+suffix],{windowsHide:true,stdio:'ignore',detached:true})
    child.unref()
  }
}
main(process.argv[2]||'status').catch(()=>{console.error('未能执行，请在运行目录执行 .\\start.ps1 -Open，并在相应会话中重试。');process.exitCode=1})
