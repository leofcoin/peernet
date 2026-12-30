/** Attach an opt-in gateway role to a native host node. The same running
 * process owns the independent app-scoped session and browser lifecycle. */
import {mkdir,lstat,realpath,open} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {homedir} from 'node:os'
import {readGatewaySeed,createGatewaySeed} from './gateway-identity.js'
import {gatewayPeerId,serveBrowserGateway,openBrowserGatewayProxy,type GatewayExitOptions,type GatewayClientOptions} from './gateway.js'
import {launchGatewayBrowser,type GatewayBrowserOptions} from './gateway-launch.js'
type Common={stars:string[];allowLoopback?:boolean}
export type NodeGatewayOptions=Common&(({mode:'exit'}&GatewayExitOptions)|({mode:'client'}&GatewayClientOptions))
async function nodeSeed(root:string){
 if(!isAbsolute(root)||await realpath(root)!==root)throw Error('Running node needs a canonical native data root')
 const info=await lstat(root)
 if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid?.()||(info.mode&0o022)!==0)throw Error('Node data root is not owner-controlled')
 const directory=join(root,'browser-gateway')
 await mkdir(directory,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error})
 const s=await lstat(directory)
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||await realpath(directory)!==directory)throw Error('Private gateway directory required')
 const parent=await open(root,'r');try{await parent.sync()}finally{await parent.close()}
 const file=join(directory,'routing.seed')
 try{return await readGatewaySeed(file)}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
 try{return await createGatewaySeed(file)}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return readGatewaySeed(file);throw error}
}
export async function nodeGatewayPeerId(root:string){const seed=await nodeSeed(root);try{return await gatewayPeerId(seed)}finally{seed.fill(0)}}
export async function startNodeBrowserGateway(root:string,options:NodeGatewayOptions){
 if(options.contractAccess&&('allowPeers' in options&&options.allowPeers!==undefined||'gateway' in options&&options.gateway!==undefined))throw Error('Choose one gateway access mode')
 const seed=await nodeSeed(root)
 try{
  if(options.mode==='exit'){
   const exit=await serveBrowserGateway({seed,stars:options.stars,allowLoopback:options.allowLoopback,...(options.contractAccess?{contractAccess:options.contractAccess}:{allowPeers:options.allowPeers})})
   return Object.freeze({mode:'exit' as const,peerId:exit.peerId,stats:exit.stats,close:exit.close})
  }
  if(options.mode!=='client')throw Error('Choose opt-in gateway client or exit role')
  const proxy=await openBrowserGatewayProxy({seed,stars:options.stars,allowLoopback:options.allowLoopback,...(options.contractAccess?{contractAccess:options.contractAccess}:{gateway:options.gateway}),port:options.port})
  let browser:Awaited<ReturnType<typeof launchGatewayBrowser>>|undefined,opening:Promise<Awaited<ReturnType<typeof launchGatewayBrowser>>>|undefined,closed=false
  return Object.freeze({mode:'client' as const,peerId:proxy.peerId,port:proxy.port,stats:proxy.stats,
   async openBrowser(browserOptions?:GatewayBrowserOptions){
    if(closed||browser||opening)throw Error('Close the existing gateway browser first')
    const pending=launchGatewayBrowser(proxy.port,browserOptions);opening=pending
    try{const handle=await pending;if(closed){await handle.close();throw Error('Gateway is closing')};browser=handle
     void handle.closed.finally(()=>{if(browser===handle)browser=undefined}).catch(()=>{})
     return handle
    }finally{opening=undefined}
   },
   async close(){if(closed)return;closed=true;const pending=opening;const opened=await pending?.catch(()=>undefined);await (browser??opened)?.close();await proxy.close()}
  })
 }finally{seed.fill(0)}
}
export type NodeGatewayHandle=Awaited<ReturnType<typeof startNodeBrowserGateway>>

/** Peernet's stores resolve their ordinary root beneath homedir. */
export const peernetGatewayPeerId=(root:string)=>nodeGatewayPeerId(join(homedir(),root))
export const startPeernetBrowserGateway=(root:string,options:NodeGatewayOptions)=>startNodeBrowserGateway(join(homedir(),root),options)
