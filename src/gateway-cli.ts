#!/usr/bin/env node
import {gatewayPeerId,serveBrowserGateway,openBrowserGatewayProxy} from './gateway.js'
import {createGatewaySeed,readGatewaySeed} from './gateway-identity.js'
import {launchGatewayBrowser} from './gateway-launch.js'

const help=`Peernet opt-in browser gateway (experimental; HTTPS only)
  peernet-gateway identity --identity <new private seed file>
  peernet-gateway serve --identity <seed file> --allow <client peer ID> --star <wss URL>
  peernet-gateway proxy --identity <seed file> --gateway <gateway peer ID> --star <wss URL> [--port <loopback port>]
  peernet-gateway browser --identity <seed file> --gateway <gateway peer ID> --star <wss URL> (--chrome <Chromium executable path> | --electron <Electron executable path>) [--url <https URL>]

Both participants must run their local node and explicitly exchange peer IDs.
Repeat --allow / --star as needed. --loopback-star permits only local ws://127.0.0.1
or localhost fixture relays; never changes the public HTTPS egress policy.
No public proxy listener, HTTP forwarding, direct browser fallback or TLS interception.
The gateway sees requested hostnames and remote IPs, but never decrypts browser TLS.
This is experimental software, not an assurance of anonymity or access under censorship.`
function parse(args:string[]){
 const command=args.shift(),values=new Map<string,string[]>(),flags=new Set<string>()
 if(!command||command==='--help'||command==='help')return {command:'help',values,flags}
 if(!['identity','serve','proxy','browser'].includes(command))throw Error('Unknown command')
 for(let i=0;i<args.length;i++){
  const arg=args[i]
  if(arg==='--loopback-star'){if(flags.has(arg))throw Error('Duplicate flag');flags.add(arg);continue}
  if(!['--identity','--allow','--gateway','--star','--port','--chrome','--electron','--url'].includes(arg)||!args[i+1]||args[i+1].startsWith('--'))throw Error('Invalid gateway options')
  const val=args[++i],list=values.get(arg)??[]
  if(list.length&&!['--star','--allow'].includes(arg))throw Error('Duplicate option')
  list.push(val);values.set(arg,list)
 }
 const allowed={identity:['--identity'],serve:['--identity','--allow','--star'],proxy:['--identity','--gateway','--star','--port'],browser:['--identity','--gateway','--star','--chrome','--electron','--url','--port']}[command]!
 if([...values.keys()].some(k=>!allowed.includes(k))||command==='identity'&&flags.size)throw Error('Unexpected option')
 return {command,values,flags}
}
async function main(){
 const {command,values,flags}=parse(process.argv.slice(2))
 if(command==='help'){console.log(help);return}
 const value=(key:string)=>values.get(key)?.[0]
 if(!value('--identity'))throw Error('Explicit identity file required')
 if(command==='identity'){const seed=await createGatewaySeed(value('--identity')!);try{console.log('peer ID: '+await gatewayPeerId(seed))}finally{seed.fill(0)}return}
 const seed=await readGatewaySeed(value('--identity')!),stars=values.get('--star')??[],allowLoopback=flags.has('--loopback-star')
 let node:Awaited<ReturnType<typeof serveBrowserGateway>>|Awaited<ReturnType<typeof openBrowserGatewayProxy>>|undefined
 let browser:Awaited<ReturnType<typeof launchGatewayBrowser>>|undefined,closing=false
 const stop=async()=>{if(closing)return;closing=true;await browser?.close();await node?.close()}
 const interrupt=()=>{void stop().catch(()=>{process.exitCode=1})}
 process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt)
 try{
  if(command==='serve'){node=await serveBrowserGateway({seed,stars,allowLoopback,allowPeers:values.get('--allow')??[]});if(closing){await node.close();return}console.log('Gateway ready; peer ID: '+node.peerId);return}
  const port=value('--port')===undefined?0:Number(value('--port'))
  const proxy=await openBrowserGatewayProxy({seed,stars,allowLoopback,gateway:value('--gateway')!,port});node=proxy
  if(closing){await proxy.close();return}
  console.log('Client peer ID: '+proxy.peerId+'\nLocal HTTPS proxy: 127.0.0.1:'+proxy.port)
  if(command==='browser'){
   browser=await launchGatewayBrowser(proxy.port,{electron:value('--electron'),chrome:value('--chrome'),url:value('--url')})
   if(closing){await browser.close();return}
   void browser.closed.then(()=>stop(),()=>{process.exitCode=1;return stop()})

  }
 }catch(error){await stop();throw error}finally{seed.fill(0)}
}
main().catch(()=>{console.error('Peernet gateway operation failed. Check identity permissions, explicit peer ID, local port, Star and browser path. No direct fallback.');process.exitCode=1})
