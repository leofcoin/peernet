/** Native-only Peernet browser gateway. Use a separate routing identity, never
 * a blockchain wallet or validator identity. SPQ is experimental. */
import {createPqSession} from './session-security.js'
import {serveGatewayCore,proxyGatewayCore} from './gateway-core.js'

type Common={seed:Uint8Array;stars:string[];allowLoopback?:boolean}
/** Host owns wallet and certified chain state; routing seed remains independent. */
export type GatewayProofChallenge={role:'owner'|'client';localPeer:string;remotePeer:string;challenge:Uint8Array}
export type GatewayContractAccess={owner:string;chainId:string;prove(challenge:GatewayProofChallenge):Promise<Uint8Array>;verify(challenge:GatewayProofChallenge&{proof:Uint8Array}):Promise<string|undefined>|string|undefined;stillAllowed(account:string):Promise<boolean>|boolean}
export type GatewayExitOptions={allowPeers:string[];contractAccess?:never}|{allowPeers?:never;contractAccess:GatewayContractAccess&{account?:never}}
export type GatewayClientOptions=({gateway:string;contractAccess?:never}|{gateway?:never;contractAccess:GatewayContractAccess&{account:string}})&{port?:number}
export async function gatewayPeerId(seed:Uint8Array){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{return session.routingId}finally{session.destroy()}
}
export async function serveBrowserGateway({seed,...options}:Common&GatewayExitOptions){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{const gateway=await serveGatewayCore({session,...options});return Object.freeze({...gateway,async close(){try{await gateway.close()}finally{session.destroy()}}})}
 catch(error){session.destroy();throw error}
}
export async function openBrowserGatewayProxy({seed,...options}:Common&GatewayClientOptions){
 const session=await createPqSession(seed,{allowExperimental:true})
 try{const proxy=await proxyGatewayCore({session,...options});return Object.freeze({...proxy,async close(){try{await proxy.close()}finally{session.destroy()}}})}
 catch(error){session.destroy();throw error}
}
