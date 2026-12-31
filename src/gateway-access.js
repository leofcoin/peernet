/** Contract-mode authorization is independent from static invitations. The
 * host verifies wallet proofs and fresh certified chain rights; this module
 * binds those proofs to fresh challenges and actual authenticated sessions.
 * Neither transport nor discovery exposes a wallet private key or routing ID
 * as a bearer invitation. */
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

export const DISCOVER=4,PROVE=0x84,AUTH=5,AUTHORIZED=0x85,REAUTH=0xfe
const CHALLENGE=64,PROOF=2592+4627
const MAX_PENDING=64,MAX_AUTHORIZED=128,CHALLENGE_TTL=10000,AUTH_IDLE=60000,AUTH_TIME=3000,MAX_UNCHECKED=5000
const now=()=>performance.now()
const validAccount=value=>typeof value==='string'&&/^lfc:[1-9A-HJ-NP-Za-km-z]{1,72}$/.test(value)
const validChain=value=>typeof value==='string'&&/^lfc-pq-research-h3:chain:[0-9a-f]{128}$/.test(value)
export function validateContractAccess(access,mode){
 if(!access||!validAccount(access.owner)||!validChain(access.chainId)||typeof access.prove!=='function'||typeof access.verify!=='function'||typeof access.stillAllowed!=='function'||
   mode==='client'&&!validAccount(access.account)||mode==='exit'&&access.account!==undefined)throw Error('Certified gateway contract callbacks required')
}
async function bounded(fn,timeout=AUTH_TIME){
 let timer
 try{return await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Gateway authorization timeout')),timeout)})])}
 finally{clearTimeout(timer)}
}
const proofBytes=value=>{if(!(value instanceof Uint8Array)||value.length!==PROOF)throw Error('Invalid gateway wallet proof');return Buffer.from(value)}
const allowed=async(access,account)=>{try{return validAccount(account)&&await bounded(()=>access.stillAllowed(account))===true}catch{return false}}
const freshProof=async(access,role,localPeer,remotePeer,challenge)=>proofBytes(await bounded(()=>access.prove({role,localPeer,remotePeer,challenge:Buffer.from(challenge)})))
const verifyProof=async(access,role,localPeer,remotePeer,challenge,proof)=>bounded(()=>access.verify({role,localPeer,remotePeer,challenge:Buffer.from(challenge),proof:proofBytes(proof)}))

/** One pending challenge per exact authenticated peer. A consumed challenge is
 * deleted BEFORE async verification, including failed proofs. Disconnects,
 * callback errors, expiry and revocation immediately invalidate the session. */
export function exitContractAuth({access,localPeer,current,closePeerStreams}){
 validateContractAccess(access,'exit')
 const pending=new Map(),authorized=new Map(),verifying=new Set(),rate=new WeakMap()
 let closed=false,window=now(),requests=0,sweeping=false
 const invalidate=from=>{pending.delete(from);authorized.delete(from);closePeerStreams(from)}
 const sweep=async()=>{
  if(closed||sweeping)return;sweeping=true
  try{
   for(const [from,p] of pending)if(p.expiry<=now()||!current(from,p.peer))pending.delete(from)
   const entries=[...authorized]
   // Bounded parallel checks, never let one delayed callback block cleanup of
   // every other session. A contract callback should be a local snapshot read.
   for(let i=0;i<entries.length;i+=8)await Promise.all(entries.slice(i,i+8).map(async([from,a])=>{
    if(authorized.get(from)!==a)return
    if(now()-a.last>AUTH_IDLE||!current(from,a.peer)||!await allowed(access,a.account)){
     if(authorized.get(from)===a)invalidate(from)
    }else if(authorized.get(from)===a)a.checked=now()
   }))
  }finally{sweeping=false}
 }
 const timer=setInterval(()=>{
  // Even an overloaded/hanging host callback cannot leave an authorization
  // unchecked indefinitely, including tunnels with no further client frames.
  for(const [from,a] of authorized)if(now()-a.checked>MAX_UNCHECKED)invalidate(from)
  void sweep().catch(()=>{})
 },1000);timer.unref()
 const limit=peer=>{
  if(now()-window>=1000){window=now();requests=0}
  let b=rate.get(peer);if(!b||now()-b.window>=1000){b={window:now(),requests:0};rate.set(peer,b)}
  return ++requests<=64&&++b.requests<=4
 }
 return {
  async handshake(from,peer,f){
   if(closed||!current(from,peer)||!limit(peer)||f.seq!==0||f.end)throw Error('Gateway authorization denied')
   if(f.op===DISCOVER){
    if(f.body.length<=CHALLENGE||f.body.length>CHALLENGE+76||new TextDecoder('utf-8',{fatal:true}).decode(f.body.subarray(CHALLENGE))!==access.owner)throw Error('Gateway owner unavailable')
    if(pending.has(from)||verifying.has(from)||pending.size>=MAX_PENDING)throw Error('Gateway challenge capacity')
    // A replacement session (or reauthentication) may not preserve old streams.
    if(authorized.has(from))invalidate(from)
    const challenge=randomBytes(CHALLENGE),p={peer,id:Buffer.from(f.id),challenge,expiry:now()+CHALLENGE_TTL};pending.set(from,p)
    try{
     const proof=await freshProof(access,'owner',localPeer,from,f.body.subarray(0,CHALLENGE))
     if(closed||pending.get(from)!==p||p.expiry<=now()||!current(from,peer))throw Error('Gateway challenge ended')
     return {op:PROVE,body:Buffer.concat([challenge,proof])}
    }catch(error){if(pending.get(from)===p)pending.delete(from);throw error}
   }
   if(f.op!==AUTH)throw Error('Gateway authorization denied')
   const p=pending.get(from)
   if(!p||p.peer!==peer||!p.id.equals(f.id)||p.expiry<=now())throw Error('Gateway challenge invalid')
   pending.delete(from);verifying.add(from)
   try{
    const account=await verifyProof(access,'client',localPeer,from,p.challenge,f.body)
    if(!validAccount(account)||!await allowed(access,account)||p.expiry<=now()||closed||!current(from,peer)||authorized.size>=MAX_AUTHORIZED||authorized.has(from))throw Error('Gateway access denied')
    authorized.set(from,{peer,account,last:now(),checked:now()})
    return {op:AUTHORIZED,body:Buffer.alloc(0)}
   }finally{verifying.delete(from)}
  },
  async account(from,peer){
   const a=authorized.get(from)
   if(!a||a.peer!==peer||!current(from,peer)||now()-a.last>AUTH_IDLE||!await allowed(access,a.account)||authorized.get(from)!==a||!current(from,peer)){
    if(a&&authorized.get(from)===a)invalidate(from)
    return
   }
   a.last=a.checked=now();return a.account
  },
  close(){closed=true;clearInterval(timer);pending.clear();authorized.clear();verifying.clear()}
 }
}

/** Discover by wallet ownership, never accept an unverified advertised route.
 * Every new actual peer connection gets its own fresh two-way proof. */
export function clientContractAuth({access,localPeer,client,encode,decode}){
 validateContractAccess(access,'client')
 let selected,pending,closed=false
 const current=(from,peer)=>!closed&&peer?.connected&&client.getPeer(from)===peer
 const probe=async(from,peer)=>{
  if(!current(from,peer))throw Error('Gateway peer unavailable')
  const id=randomBytes(16),challenge=randomBytes(CHALLENGE)
  const request=async(op,body)=>{
   let raw
   try{raw=await bounded(()=>peer.request(encode(op,id,0,body,false)))}catch(error){if(client.getPeer(from)===peer)try{peer.destroy?.()}catch{};throw error}
   const r=decode(raw)
   if(!current(from,peer)||!r.id.equals(id)||r.seq!==0||r.end)throw Error('Gateway challenge mismatch')
   return r
  }
  const owner=await request(DISCOVER,Buffer.concat([challenge,Buffer.from(access.owner)]))
  if(owner.op!==PROVE||owner.body.length!==CHALLENGE+PROOF||await verifyProof(access,'owner',localPeer,from,challenge,owner.body.subarray(CHALLENGE))!==access.owner||!current(from,peer))throw Error('Gateway ownership denied')
  if(!await allowed(access,access.account))throw Error('Gateway certified access denied')
  const proof=await freshProof(access,'client',localPeer,from,owner.body.subarray(0,CHALLENGE))
  const result=await request(AUTH,proof)
  if(result.op!==AUTHORIZED||result.body.length||!current(from,peer)||!await allowed(access,access.account))throw Error('Gateway access denied')
  return {from,peer,last:now()}
 }
 const discover=async()=>{
  if(!await allowed(access,access.account))throw Error('Gateway certified access denied')
  const until=now()+18000,attempted=new WeakMap();let attempts=0
  while(!closed&&now()<until&&attempts<48){
   // Bounded discovery over already authenticated app-scoped connections.
   const candidates=client.peers.filter(([from,p])=>{const a=attempted.get(p);return from!==localPeer&&current(from,p)&&(!a||a.count<3&&now()-a.last>=1200)}).slice(0,Math.min(4,48-attempts))
   if(!candidates.length){await delay(100);continue}
   for(const [,p] of candidates){attempted.set(p,{count:(attempted.get(p)?.count??0)+1,last:now()});attempts++}
   const result=await Promise.any(candidates.map(([from,p])=>probe(from,p))).catch(()=>undefined)
   if(result&&current(result.from,result.peer))return result
  }
  throw Error('Certified gateway unavailable')
 }
 return {
  async find(){
   if(closed||!await allowed(access,access.account))throw Error('Gateway access denied')
   if(selected&&current(selected.from,selected.peer)&&now()-selected.last<AUTH_IDLE/2)return selected
   if(!pending)pending=discover().then(result=>{if(closed)throw Error('Gateway closed');selected=result;return result}).finally(()=>{pending=undefined})
   return pending
  },
  async permitted(entry){
   if(!entry||selected!==entry||!current(entry.from,entry.peer)||!await allowed(access,access.account)||selected!==entry||!current(entry.from,entry.peer))return false
   entry.last=now();return true
  },
  invalidate(entry){if(selected===entry)selected=undefined},
  close(){closed=true;selected=undefined}
 }
}
