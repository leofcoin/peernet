/** Launch an isolated local browser using the already-running node's proxy. */
import {stat,access,mkdtemp,realpath,rm} from 'node:fs/promises'
import {constants} from 'node:fs'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'

export type GatewayBrowserOptions={chrome?:string;electron?:string;url?:string}
export async function launchGatewayBrowser(port:number,options:GatewayBrowserOptions={}){
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('Running local gateway proxy required')
 const electron=options.electron
 let chromium=options.chrome
 if(!electron&&!chromium){
  const candidates=process.platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium']:['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser']
  for(const candidate of candidates)try{await access(candidate,constants.X_OK);chromium=candidate;break}catch{}
 }
 if(Boolean(electron)===Boolean(chromium))throw Error('Select one installed Electron or Chromium executable')
 const executable=await realpath(resolve((electron??chromium)!))
 if(!(await stat(executable)).isFile())throw Error('Select an installed browser executable')
 await access(executable,constants.X_OK)
 const url=new URL(options.url??'https://example.com')
 if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443')throw Error('Use an HTTPS URL')
 const profile=await realpath(await mkdtemp(join(tmpdir(),'peernet-browser-')))
 let child
 try{
  if(electron){
   const env={...process.env,PEERNET_GATEWAY_PORT:String(port),PEERNET_BROWSER_PROFILE:profile,PEERNET_GATEWAY_URL:url.href}
   for(const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_ENABLE_LOGGING','ELECTRON_LOG_FILE','NODE_OPTIONS','NODE_PATH','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY'])delete env[key]
   child=spawn(executable,[fileURLToPath(new URL('../gateway-browser/main.mjs',import.meta.url))],{env,stdio:'ignore'})
  }else child=spawn(executable,[
   '--user-data-dir='+profile,'--proxy-server=http://127.0.0.1:'+port,'--proxy-bypass-list=<-loopback>',
   '--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
   '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
   '--no-first-run','--disable-background-networking','--disable-sync','--disable-default-apps','--app='+url.href
  ],{stdio:'ignore'})
  const done=new Promise<void>((done,reject)=>{child.once('exit',()=>done());child.once('error',reject)})
  // A process may fail immediately. Always attach cleanup and rejection
  // handlers before returning the browser object to the calling node.
  const closed=done.finally(()=>rm(profile,{recursive:true,force:true}))
  void closed.catch(()=>{})
  await once(child,'spawn')
  return Object.freeze({closed,async close(){
   if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);try{await closed}catch{}finally{clearTimeout(timer)}}else await closed.catch(()=>{})
  }})
 }catch(error){child?.kill('SIGTERM');await rm(profile,{recursive:true,force:true});throw error}
}
