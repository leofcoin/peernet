/** Synthetic contract snapshots and genuine ML-DSA-87 wallet proofs; no
 * production chain or credentials. Only the test exit injects local egress. */
import Client from '@netpeer/swarm/client'
import {ml_dsa87} from '@noble/post-quantum/ml-dsa.js'
import {createPqSessionIdentity,createPqSessionProvider} from '@netpeer/swarm/pq-session'
import {serveGatewayCore} from '../../src/gateway-core.js'
import {resolvePublic443} from '../../src/gateway-policy.js'
import {createConnection} from 'node:net'
import {once} from 'node:events'
import {mkdir} from 'node:fs/promises'
import {startNodeBrowserGateway} from '../../exports/gateway-node.js'
const owner='lfc:'+ '2'.repeat(65),good='lfc:'+ '3'.repeat(65),blocked='lfc:'+ '4'.repeat(65),chain='lfc-pq-research-h3:chain:'+'a'.repeat(128)
const role=process.env.CONTRACT_ROLE,variant=process.env.CONTRACT_VARIANT??'normal',number=Number(process.env.CONTRACT_NUMBER)
const keys=[1,2,3].map(n=>ml_dsa87.keygen(new Uint8Array(32).fill(n)))
const account=role==='exit'?owner:variant==='blocked'?blocked:good,signer=role==='exit'?keys[0]:variant==='blocked'?keys[2]:keys[1]
const identity=createPqSessionIdentity(new Uint8Array(32).fill(number)),provider=createPqSessionProvider({identity,allowExperimental:true}),session={routingId:provider.peerId,security:{mode:'required-pq',provider}}
const context=new TextEncoder().encode('Leofcoin:H3:gateway-peer:v1')
let fresh=true,grant=true,hang=false,replay
const peerDigest=id=>Buffer.from(id.slice('pq-peer1:'.length),'hex')
function frame(role,signerPeer,verifierPeer,challenge,chainId=chain){
 return Buffer.concat([Buffer.from('LGW1'),Buffer.from(chainId.slice(-128),'hex'),peerDigest(signerPeer),peerDigest(verifierPeer),challenge,Buffer.alloc(48,2),Buffer.from([role==='owner'?0:1])])
}
const access={owner,chainId:variant==='wrong-namespace'?'lfc-pq-research-h3:chain:'+'d'.repeat(128):chain,
 async prove({role,localPeer,remotePeer,challenge}){
  if(variant==='replay'&&replay)return replay
  const msg=frame(role,variant==='wrong-peer'?'pq-peer1:'+'b'.repeat(128):localPeer,remotePeer,challenge,variant==='wrong-chain'?'lfc-pq-research-h3:chain:'+'c'.repeat(128):chain)
  const key=variant==='forged-owner'?keys[1]:signer
  const proof=Buffer.concat([key.publicKey,ml_dsa87.sign(msg,key.secretKey,{context})])
  if(variant==='replay')replay=proof
  return proof
 },
 async verify({role,localPeer,remotePeer,challenge,proof}){
  const pk=proof.subarray(0,2592),sig=proof.subarray(2592)
  if(!fresh||!ml_dsa87.verify(sig,frame(role,remotePeer,localPeer,challenge),pk,{context}))return
  const index=keys.findIndex(k=>Buffer.from(k.publicKey).equals(Buffer.from(pk)))
  return [owner,good,blocked][index]
 },
 async stillAllowed(account){if(hang)return new Promise(()=>{});return fresh&&grant&&(account===good||role==='client'&&variant==='blocked'&&account===blocked)}
}
let handle,selectedTestPeer
// Opt-in deterministic stale datachannel fixture. The real authenticated
// Swarm connection initially works; only its request path becomes broken
// while connected still reads true. Production gateway source is unmodified.
if(role==='client'&&process.env.CONTRACT_TEST_STALE_TRANSPORT==='1'){
 const getPeer=Client.prototype.getPeer
 Client.prototype.getPeer=function(id){const peer=getPeer.call(this,id);if(peer?.connected)selectedTestPeer=peer;return peer}
}
const start=async()=>{
 if(role==='exit')return serveGatewayCore({session,stars:[process.env.CONTRACT_STAR],contractAccess:access,allowLoopback:true},
  authority=>resolvePublic443(authority,async(host)=>{if(host!=='example.org.')throw Error('Synthetic host only');return [{address:'93.184.216.34',family:4}]}),
  async target=>{if(target.address!=='93.184.216.34'||target.family!==4||target.port!==443)throw Error('Synthetic egress denied');const socket=createConnection({host:'127.0.0.1',port:Number(process.env.CONTRACT_HTTPS_PORT),allowHalfOpen:true});await once(socket,'connect');return socket})
 const root=process.env.CONTRACT_ROOT;await mkdir(root,{mode:0o700,recursive:true})
 return startNodeBrowserGateway(root,{mode:'client',stars:[process.env.CONTRACT_STAR],contractAccess:{...access,account},allowLoopback:true})
}
handle=await start()
process.send({ready:true,port:handle.port})
process.on('message',async m=>{
 try{
  if(m.op==='state'){if(m.fresh!==undefined)fresh=m.fresh;if(m.grant!==undefined)grant=m.grant;if(m.hang!==undefined)hang=m.hang}
  else if(m.op==='break-transport'&&process.env.CONTRACT_TEST_STALE_TRANSPORT==='1'){if(!selectedTestPeer?.connected)throw Error('Missing established client peer');selectedTestPeer.request=async()=>{throw Error('datachannel is not open')}}
  else if(m.op==='restart'){await handle.close();handle=await start()}
  else if(m.op==='stats'){process.send({id:m.id,result:handle.stats()});return}
  process.send({id:m.id,result:{port:handle.port}})
 }catch(e){process.send({id:m.id,error:e.message})}
})
process.once('SIGTERM',async()=>{await handle.close();identity.destroy();keys.forEach(k=>k.secretKey.fill(0));process.disconnect?.()})
