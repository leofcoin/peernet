/** Native-only Peernet browser gateway. Use a separate routing identity, never
 * a blockchain wallet or validator identity. SPQ is experimental. */
import {createPqSession} from './session-security.js'
import {serveGatewayCore,proxyGatewayCore} from './gateway-core.js'

type Common={seed:Uint8Array;stars:string[];allowLoopback?:boolean}
export async function gatewayPeerId(seed:Uint8Array){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{return session.routingId}finally{session.destroy()}
}
export async function serveBrowserGateway({seed,...options}:Common&{allowPeers:string[]}){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{const gateway=await serveGatewayCore({session,...options});return Object.freeze({...gateway,async close(){try{await gateway.close()}finally{session.destroy()}}})}
 catch(error){session.destroy();throw error}
}
export async function openBrowserGatewayProxy({seed,...options}:Common&{gateway:string;port?:number}){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{const proxy=await proxyGatewayCore({session,...options});return Object.freeze({...proxy,async close(){try{await proxy.close()}finally{session.destroy()}}})}
 catch(error){session.destroy();throw error}
}
