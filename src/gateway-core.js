/** Dedicated HTTPS tunnel application framing over authenticated Swarm
 * requests. No application encryption fallback, no TLS termination. */
import {createServer} from 'node:http'
import {createConnection,isIP} from 'node:net'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import Client from '@netpeer/swarm/client'
import {createNetwork} from '@netpeer/swarm/namespace'
import {parseHttpsAuthority,resolvePublic443,publicAddress} from './gateway-policy.js'
import {DISCOVER,AUTH,REAUTH,validateContractAccess,exitContractAuth,clientContractAuth} from './gateway-access.js'

const APP=createNetwork('64e8f72f-9f35-4bee-8b12-7cdbb1478a24','browser-gateway')
const CONTRACT_APP=createNetwork('794f9338-340d-4c69-a59c-37bae4367187','contract-browser-gateway')
const VERSION='https-connect-v1',CONTRACT_VERSION='https-connect-wallet-v1',SUITE='ML-KEM-1024/ML-DSA-87/HKDF-SHA512/AES-256-GCM/v1'
const MAGIC=Buffer.from('PGW1'),HEADER=26,CHUNK=16384,BUFFER=131072
const OPEN=1,PUMP=2,CLOSE=3,OK=0x81,DATA=0x82,CLOSED=0x83,DENIED=0xff
const MAX_STREAMS=24,PER_PEER=8,MAX_STREAM_BYTES=32*1024*1024,MAX_PEER_BYTES=128*1024*1024
const IDLE=60000,LIFETIME=20*60*1000,TIMEOUT=10000,MAX_ALLOW=32
export const validPeer=id=>typeof id==='string'&&/^pq-peer1:[0-9a-f]{128}$/.test(id)
const now=()=>performance.now()
class GatewayTransportError extends Error {}
function encode(op,id,seq,body=new Uint8Array(),end=false){
 if(!(id instanceof Uint8Array)||id.length!==16||!Number.isInteger(seq)||seq<0||seq>0xffffffff||body.length>CHUNK)throw Error('Invalid gateway frame')
 const out=Buffer.alloc(HEADER+body.length);MAGIC.copy(out);out[4]=op;Buffer.from(id).copy(out,5);out.writeUInt32BE(seq,21);out[25]=end?1:0;out.set(body,HEADER);return out
}
function decode(raw){
 if(!(raw instanceof Uint8Array)||raw.length<HEADER||raw.length>HEADER+CHUNK)throw Error('Invalid gateway frame')
 const b=Buffer.from(raw);if(!b.subarray(0,4).equals(MAGIC)||b[25]>1)throw Error('Invalid gateway frame')
 return {op:b[4],id:b.subarray(5,21),seq:b.readUInt32BE(21),end:b[25]===1,body:b.subarray(HEADER)}
}
async function bounded(promise,ms=TIMEOUT){
 let timer
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Gateway timeout')),ms)})])}
 finally{clearTimeout(timer)}
}
function checkStars(stars,allowLoopback){
 if(!Array.isArray(stars)||!stars.length||stars.length>3||stars.some(s=>{try{const u=new URL(s);return (u.protocol!=='wss:'&&!(allowLoopback===true&&u.protocol==='ws:'&&['127.0.0.1','localhost'].includes(u.hostname)))||u.username||u.password||u.hash}catch{return true}}))throw Error('Explicit WSS Stars required (local fixture exception only)')
}
export async function openGatewayLink({session,stars,allowLoopback=false,contractAccess}){
 checkStars(stars,allowLoopback)
 if(!validPeer(session?.routingId)||session?.security?.mode!=='required-pq'||session.security.provider?.suite!==SUITE||Client.securityProtocolVersion!==1||Client.discoveryProtocolVersion!==3)throw Error('Required authenticated PQ transport unavailable')
 const client=new Client({peerId:session.routingId,network:contractAccess?CONTRACT_APP:APP,protocolVersion:contractAccess?CONTRACT_VERSION:VERSION,...(contractAccess?{chainId:contractAccess.chainId}:{}),stars,security:session.security,transport:allowLoopback?{kinds:['webtransport'],fallback:{enabled:true,order:['circuit'],connectTimeoutMs:500}}:{kinds:['webrtc','webtransport'],fallback:{enabled:true,order:['webrtc','webtransport','circuit'],connectTimeoutMs:1200}},retry:{retries:1,minTimeout:1000,maxTimeout:1000}})
 try{await bounded(client.ready,30000);return client}catch(e){await client.close();throw e}
}
function queue(socket,onError){
 let chunks=[],length=0,ended=false,dead=false
 const stop=()=>{dead=true;onError()}
 socket.on('data',chunk=>{
  if(dead)return
  if(length+chunk.length>BUFFER){socket.destroy();stop();return}
  chunks.push(chunk);length+=chunk.length
  if(length>=BUFFER/2)socket.pause()
 })
 socket.on('end',()=>{ended=true})
 socket.on('error',stop)
 socket.on('close',()=>{if(!ended)stop()})
 return {
  get length(){return length},get ended(){return ended},get dead(){return dead},
  push(chunk){if(!chunk.length)return;if(length+chunk.length>BUFFER)throw Error('Gateway buffer exceeded');chunks.push(Buffer.from(chunk));length+=chunk.length;if(length>=BUFFER/2)socket.pause()},
  take(){if(!length)return Buffer.alloc(0);const n=Math.min(length,CHUNK),out=Buffer.allocUnsafe(n);let i=0
   while(i<n){const part=chunks[0],take=Math.min(part.length,n-i);part.copy(out,i,0,take);i+=take;if(take===part.length)chunks.shift();else chunks[0]=part.subarray(take)}
   length-=n;if(length<BUFFER/2)socket.resume();return out
  }
 }
}
async function write(socket,data){if(!data.length)return;if(socket.destroyed||!socket.writable)throw Error('Gateway tunnel closed');await bounded(new Promise((resolve,reject)=>socket.write(data,error=>error?reject(error):resolve())))}
function tlsHeader(buffer){
 // TLS ClientHello record, without decrypting credentials or application bytes.
 return buffer.length>=6&&buffer[0]===22&&buffer[1]===3&&buffer[2]>=1&&buffer[2]<=3&&buffer.readUInt16BE(3)>=1&&buffer.readUInt16BE(3)<=18432&&buffer[5]===1
}
async function dialPinned(target){
 if(target.port!==443||target.family!==isIP(target.address)||!publicAddress(target.address))throw Error('Target denied')
 const socket=createConnection({host:target.address,family:target.family,port:443,allowHalfOpen:true})
 // Connect listener cleanup is handled by the socket; destroy on bounded failure.
 try{await bounded(once(socket,'connect'));return socket}catch(e){socket.destroy();throw e}
}

/** Internal dependency injection exists only at the source test boundary.
 * The shipped entry always calls this with the native public-IP dialer. */
export async function serveGatewayCore({session,stars,allowLoopback=false,allowPeers,contractAccess},egress=resolvePublic443,dial=dialPinned){
 if(contractAccess){if(allowPeers!==undefined)throw Error('Choose one gateway access mode');validateContractAccess(contractAccess,'exit');contractAccess=Object.freeze({...contractAccess})}
 else if(!Array.isArray(allowPeers)||!allowPeers.length||allowPeers.length>MAX_ALLOW||new Set(allowPeers).size!==allowPeers.length||allowPeers.some(id=>!validPeer(id)||id===session.routingId))throw Error('Explicit unique authenticated client allowlist required')
 const allow=new Set(allowPeers),client=await openGatewayLink({session,stars,allowLoopback,contractAccess}),bus=globalThis.pubsub,streams=new Map(),budgets=new Map()
 let closed=false
 const closeStream=(key)=>{const s=streams.get(key);if(!s)return;streams.delete(key);s.socket?.destroy()}
 const current=(from,peer)=>!closed&&peer?.connected&&client.getPeer(from)===peer
 const auth=contractAccess?exitContractAuth({access:contractAccess,localPeer:session.routingId,current,closePeerStreams:from=>{for(const [key,s] of streams)if(s.from===from)closeStream(key)}}):null
 const budget=account=>{let b=budgets.get(account);if(!b){if(budgets.size>=128)throw Error('Gateway account quota capacity');b={bytes:0,window:now(),requests:0};budgets.set(account,b)}if(now()-b.window>=1000){b.window=now();b.requests=0}return b}
 const charge=(s,b,n)=>{if(s.bytes+n>MAX_STREAM_BYTES||b.bytes+n>MAX_PEER_BYTES)throw Error('Gateway quota exceeded');s.bytes+=n;b.bytes+=n;if(n)s.last=now()}
 const sweep=setInterval(()=>{for(const [key,s] of streams)if(!current(s.from,s.peer)||now()-s.last>IDLE||now()-s.created>LIFETIME)closeStream(key)},1000);sweep.unref()
 const receive=async({from,peer,id,data})=>{
  if(!current(from,peer)||typeof id!=='string'||!id)return
  let f;try{f=decode(data)}catch{return}
  const key=from+':'+f.id.toString('hex')
  const respond=async(op,body,end)=>{if(current(from,peer))try{await bounded(peer.send(encode(op,f.id,f.seq,body,end),id))}catch{peer.destroy?.()}}
  if(auth&&(f.op===DISCOVER||f.op===AUTH)){try{const result=await auth.handshake(from,peer,f);await respond(result.op,result.body,false)}catch{await respond(DENIED)}return}
  const account=auth?await auth.account(from,peer):allow.has(from)?from:undefined
  if(!account){await respond(auth?REAUTH:DENIED);if(!auth)peer.destroy?.();return}
  let b;try{b=budget(account)}catch{await respond(DENIED);return}
  if(++b.requests>160){closeStream(key);await respond(DENIED);peer.destroy?.();return}
  let s=streams.get(key)
  try{
   if(f.op===OPEN){
    if(f.seq!==0||f.end||!f.body.length||f.body.length>260||s||streams.size>=MAX_STREAMS||
       [...streams.values()].filter(x=>x.account===account).length>=PER_PEER||b.bytes>=MAX_PEER_BYTES)throw Error('Gateway open denied')
    const authority=new TextDecoder('utf-8',{fatal:true}).decode(f.body)
    parseHttpsAuthority(authority)
    s={from,peer,account,created:now(),last:now(),seq:0,bytes:0,busy:true,header:Buffer.alloc(0),tls:false,clientEnd:false}
    streams.set(key,s)
    const target=await bounded(egress(authority))
    if(auth&&await auth.account(from,peer)!==account||streams.get(key)!==s||!current(from,peer))throw Error('Gateway connection ended')
    // Native mode returns a pinned public numeric IP. The only test injection
    // is the dial function in a synthetic fixture; the policy remains checked.
    const socket=await bounded(dial(target))
    if(auth&&await auth.account(from,peer)!==account||streams.get(key)!==s||!current(from,peer)){socket.destroy();throw Error('Gateway connection ended')}
    s.socket=socket;s.queue=queue(socket,()=>closeStream(key));s.busy=false
    await respond(OK);return
   }
   if(!s||s.account!==account||s.peer!==peer||s.busy||f.seq!==s.seq+1||!s.socket)throw Error('Gateway sequence denied')
   s.seq=f.seq;s.busy=true
   if(f.op===CLOSE&&!f.body.length&&!f.end){closeStream(key);await respond(CLOSED);return}
   if(f.op!==PUMP||s.clientEnd&&f.body.length)throw Error('Gateway operation denied')
   charge(s,b,f.body.length)
   if(f.body.length){
    let body=f.body
    if(!s.tls){
     body=Buffer.concat([s.header,body])
     if(body.length<6){s.header=body;body=Buffer.alloc(0)}
     else{if(!tlsHeader(body))throw Error('TLS required');s.tls=true;s.header=Buffer.alloc(0)}
    }
    await write(s.socket,body)
   }
   if(f.end&&!s.clientEnd){if(!s.tls)throw Error('TLS required');s.clientEnd=true;s.socket.end()}
   const output=s.queue.take();charge(s,b,output.length)
   const end=s.queue.ended&&!s.queue.length
   if(auth&&await auth.account(from,peer)!==account)throw Error('Gateway authorization expired')
   if(streams.get(key)!==s||!current(from,peer))throw Error('Gateway connection ended')
   s.busy=false
   await respond(DATA,output,end)
   if(end&&s.clientEnd)closeStream(key)
  }catch{closeStream(key);await respond(DENIED).catch(()=>{})}
 }
 const inFlight=new WeakMap();let totalInFlight=0
 const handler=event=>{
  const peer=event?.peer
  if(!current(event?.from,peer))return
  const count=inFlight.get(peer)??0
  if(count>=16||totalInFlight>=64){peer.destroy?.();return}
  inFlight.set(peer,count+1);totalInFlight++
  void receive(event).catch(()=>{}).finally(()=>{inFlight.set(peer,(inFlight.get(peer)??1)-1);totalInFlight--})
 }
 bus.subscribe('peer:data',handler)
 return {peerId:session.routingId,stats:()=>({streams:streams.size,bytes:[...budgets.values()].reduce((n,b)=>n+b.bytes,0)}),async close(){if(closed)return;closed=true;auth?.close();clearInterval(sweep);bus.unsubscribe('peer:data',handler);for(const key of streams.keys())closeStream(key);await client.close()}}
}
export async function proxyGatewayCore({session,stars,allowLoopback=false,gateway,port=0,contractAccess}){
 if(contractAccess){if(gateway!==undefined)throw Error('Choose one gateway access mode');validateContractAccess(contractAccess,'client');contractAccess=Object.freeze({...contractAccess})}
 else if(!validPeer(gateway)||gateway===session.routingId)throw Error('Explicit authenticated gateway ID required')
 if(!Number.isInteger(port)||port<0||port>65535)throw Error('Valid local port required')
 const client=await openGatewayLink({session,stars,allowLoopback,contractAccess}),sockets=new Set(),active=new Set()
 let closed=false,recovery,recoveryAt=0
 // This is the dedicated gateway application session, never the ordinary
 // node's chain/validator transport. A failed connected Swarm peer does not
 // immediately rediscover on destroy alone. Serialize one bounded rejoin;
 // it cannot carry old wallet authorization or accepted TLS bytes forward.
 const recover=()=>{
  if(closed)return Promise.reject(Error('Gateway closed'))
  if(recovery)return recovery
  if(now()<recoveryAt)return Promise.reject(Error('Gateway recovery cooling down'))
  recoveryAt=now()+1000
  recovery=bounded(client.reinit(),20000).finally(()=>{recovery=undefined})
  return recovery
 }
 const auth=contractAccess?clientContractAuth({access:contractAccess,localPeer:session.routingId,client,encode,decode}):null
 const respond=(socket,status)=>{if(!socket.destroyed)socket.end('HTTP/1.1 '+status+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')}
 const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:10000},(_req,res)=>{res.writeHead(405,{'Connection':'close','Content-Length':'0'});res.end()})
 server.maxConnections=MAX_STREAMS
 server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));socket.setTimeout(IDLE,()=>socket.destroy())})
 server.on('clientError',(_error,socket)=>respond(socket,'400 Bad Request'))
 server.on('connect',(req,socket,head)=>{
  socket.pause();socket.allowHalfOpen=true
  if(closed||socket.remoteAddress!=='127.0.0.1'||req.method!=='CONNECT'||active.size>=PER_PEER||head.length>BUFFER){respond(socket,'403 Forbidden');return}
  let authority
  try{authority=req.url;parseHttpsAuthority(authority)}catch{respond(socket,'403 Forbidden');return}
  const task=(async()=>{
   let accepted=false,peer,selected,route=gateway,seq=0,done=false,requesting=false,id=randomBytes(16);const start=now();let last=start,bytes=0
   socket.once('close',()=>{done=true})
   const failedTransport=op=>{
    // Best-effort cleanup of an already-ended stream must not disrupt other
    // healthy tunnels. A future real OPEN/PUMP will recover if still broken.
    if(op!==CLOSE){auth?.invalidate(selected);if(peer&&client.getPeer(route)===peer)void recover().catch(()=>{})}
    return new GatewayTransportError('Authenticated gateway transport failed')
   }
   const request=async(op,body,end)=>{
    if(!peer?.connected||client.getPeer(route)!==peer)throw failedTransport(op)
    if(auth&&op!==CLOSE&&!await auth.permitted(selected)){auth.invalidate(selected);throw Error('Gateway authorization expired')}
    requesting=true
    try{
     let raw;try{raw=await bounded(peer.request(encode(op,id,seq,body,end)))}catch{throw failedTransport(op)}
     if(client.getPeer(route)!==peer)throw failedTransport(op)
     const r=decode(raw);if(!r.id.equals(id)||r.seq!==seq)throw Error('Gateway response mismatch')
     if(auth&&op!==CLOSE&&!await auth.permitted(selected)){auth.invalidate(selected);throw Error('Gateway authorization expired')}
     return r
    }finally{requesting=false}
   }
   try{
    // Do not dial a different gateway or fall back to direct browsing.
    const select=async()=>{
     if(recovery)await recovery
     if(auth){selected=await auth.find();peer=selected.peer;route=selected.from}
     else{const until=now()+15000;while(!done&&!closed&&now()<until){peer=client.getPeer(route);if(peer?.connected)break;await delay(100)}}
     if(done||closed||!peer?.connected)throw Error('Gateway unavailable')
    }
    await select()
    let r
    try{r=await request(OPEN,Buffer.from(authority),false)}catch(error){
     // Only transport failure before 200/TLS; new stream and fresh same-owner
     // authentication. Never retry a policy denial or forward TLS twice.
     if(!(error instanceof GatewayTransportError)||done||closed)throw error
     await select();id=randomBytes(16);r=await request(OPEN,Buffer.from(authority),false)
    }
    // A cached authenticated session may have been revoked since its last
    // use, then granted again. One explicit reauthentication is safe; no
    // policy/egress denial is retried and no unrelated owner is selected.
    if(auth&&r.op===REAUTH&&!done&&!closed){
     auth.invalidate(selected);selected=await auth.find();peer=selected.peer;route=selected.from;id=randomBytes(16)
     r=await request(OPEN,Buffer.from(authority),false)
    }
    if(r.op!==OK||r.body.length||r.end)throw Error('Gateway denied')
    accepted=true
    const input=queue(socket,()=>{done=true});input.push(head)
    await write(socket,Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n'))
    socket.resume();let clientEnd=false
    while(!done&&!closed&&now()-last<IDLE&&now()-start<LIFETIME){
     const body=input.take(),end=input.ended&&!input.length
     if(body.length){bytes+=body.length;last=now()}
     if(bytes>MAX_STREAM_BYTES)throw Error('Gateway quota exceeded')
     seq++;const r=await request(PUMP,body,end&&!clientEnd);clientEnd ||= end
     if(r.op!==DATA){if(r.op===REAUTH)auth?.invalidate(selected);throw Error('Gateway denied')}
     if(r.body.length){bytes+=r.body.length;if(bytes>MAX_STREAM_BYTES)throw Error('Gateway quota exceeded');last=now();await write(socket,r.body)}
     if(r.end){socket.end();break}
     if(!body.length&&!r.body.length)await delay(100)
    }
   }catch{if(!accepted)respond(socket,'502 Bad Gateway')}
   finally{if(accepted&&!requesting&&peer?.connected&&client.getPeer(route)===peer){seq++;await request(CLOSE).catch(()=>{})}socket.destroy()}
  })()
  active.add(task);void task.finally(()=>active.delete(task))
 })
 try{server.listen(port,'127.0.0.1');await once(server,'listening')}
 catch(e){await client.close();throw e}
 return {peerId:session.routingId,port:server.address().port,stats:()=>({streams:active.size}),async close(){if(closed)return;closed=true;auth?.close();for(const socket of sockets)socket.destroy();const pendingRecovery=recovery;await client.close();if(pendingRecovery){await pendingRecovery.catch(()=>{});await client.close()}await Promise.allSettled([...active]);await new Promise(resolve=>server.close(resolve))}}
}
