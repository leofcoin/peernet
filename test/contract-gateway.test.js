import test from 'node:test'
import assert from 'node:assert/strict'
import {fork,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:https'
import {createConnection} from 'node:net'
import {connect as tlsConnect} from 'node:tls'
import {setTimeout as delay} from 'node:timers/promises'
import Server from '@netpeer/swarm/server'

async function connect(port,authority='example.org:443'){
 const socket=createConnection({host:'127.0.0.1',port})
 return new Promise((resolve,reject)=>{
  let data=Buffer.alloc(0);const timer=setTimeout(()=>{socket.destroy();reject(Error('Gateway response timed out'))},40000)
  const receive=d=>{data=Buffer.concat([data,d]);const i=data.indexOf('\r\n\r\n');if(i<0){if(data.length>8192)socket.destroy();return}
   clearTimeout(timer);socket.off('data',receive);socket.pause();const rest=data.subarray(i+4);if(rest.length)socket.unshift(rest);resolve({socket,status:data.toString('ascii',0,i).split('\r\n')[0]})}
  socket.on('error',e=>{clearTimeout(timer);reject(e)});socket.on('data',receive);socket.once('connect',()=>socket.write('CONNECT '+authority+' HTTP/1.1\r\nHost: '+authority+'\r\n\r\n'))
 })
}
async function requestTLS(port,certificate){
 const {socket,status}=await connect(port);assert.match(status,/200 Connection Established/)
 const secure=tlsConnect({socket,servername:'example.org',ca:certificate,rejectUnauthorized:true})
 await once(secure,'secureConnect');assert.equal(secure.authorized,true)
 secure.write('GET /private-path HTTP/1.1\r\nHost: example.org\r\nConnection: close\r\n\r\n')
 let body='';secure.on('data',d=>body+=d);await once(secure,'end');secure.destroy();assert.match(body,/CONTRACT_GATEWAY_TLS_OK/)
}
const wait=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await delay(100)}throw Error('Timed out waiting for gateway cleanup')}
test('real separate PQ peers discover wallet owner, deny forged/ungranted/replayed/stale proofs and close revoked tunnels',{timeout:150000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'contract-gateway-'))),children=[];let star,https
 t.after(async()=>{for(const child of children){if(child.exitCode!==null||child.signalCode!==null)continue;const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await done;clearTimeout(timer)}await star?.close();https?.closeAllConnections();if(https)await new Promise(r=>https.close(r));await rm(root,{recursive:true,force:true})})
 const key=join(root,'tls.key'),cert=join(root,'tls.cert')
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=example.org','-addext','subjectAltName=DNS:example.org'],{stdio:'pipe'})
 const certificate=await readFile(cert);let hits=0
 https=createServer({key:await readFile(key),cert:certificate},(_req,res)=>{hits++;res.writeHead(200,{'Connection':'close'});res.end('CONTRACT_GATEWAY_TLS_OK')}).listen(0,'127.0.0.1');await once(https,'listening')
 star=new Server(0);await star.ready;const url='ws://127.0.0.1:'+star.address().port
 let number=0
 const launch=async(role,variant='normal')=>{
  const child=fork(new URL('./fixtures/contract-gateway-peer.mjs',import.meta.url),[],{env:{...process.env,CONTRACT_ROLE:role,CONTRACT_VARIANT:variant,CONTRACT_NUMBER:String(++number),CONTRACT_ROOT:join(root,'peer-'+number),CONTRACT_STAR:url,CONTRACT_HTTPS_PORT:String(https.address().port)},stdio:['ignore','pipe','pipe','ipc']});children.push(child);child.stdout.resume();let errors='';child.stderr.on('data',d=>errors=(errors+d).slice(-2000))
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Peer startup timeout '+errors)),30000);child.once('message',m=>{clearTimeout(timer);resolve(m)});child.once('exit',code=>{clearTimeout(timer);reject(Error('Peer exit '+code+' '+errors))})})
  assert(ready.ready);let seq=0
  const send=(op,fields={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Peer request timeout')),30000);const listener=m=>{if(m.id!==id)return;clearTimeout(timer);child.off('message',listener);m.error?reject(Error(m.error)):resolve(m.result)};child.on('message',listener);child.send({id,op,...fields})})
  return {...ready,child,send}
 }
 const gate=await launch('exit'),fake=await launch('exit','forged-owner'),client=await launch('client')
 await requestTLS(client.port,certificate);assert.equal(hits,1)
 const privateTarget=await connect(client.port,'127.0.0.1:443');assert.match(privateTarget.status,/403/);privateTarget.socket.destroy()
 // Existing open tunnels close on server-side grant revocation without waiting
 // for more TLS bytes. New connections cannot dial until fresh grant restored.
 const held=await connect(client.port);assert.match(held.status,/200/);held.socket.resume();assert.equal((await gate.send('stats')).streams,1)
 const closed=once(held.socket,'close');await gate.send('state',{grant:false});await closed;await wait(async()=>!(await gate.send('stats')).streams)
 await client.send('state',{grant:false});const denied=await connect(client.port);assert.match(denied.status,/502/);denied.socket.destroy()
 await gate.send('state',{grant:true});await client.send('state',{grant:true});await requestTLS(client.port,certificate);assert.equal(hits,2)
 // Client-side freshness independently closes existing tunnels even if exit
 // still regards the grant as live. The server sweep closes the other end.
 const stale=await connect(client.port);assert.match(stale.status,/200/);stale.socket.resume();const staleClosed=once(stale.socket,'close');await client.send('state',{fresh:false});await staleClosed;await wait(async()=>!(await gate.send('stats')).streams)
 const staleDenied=await connect(client.port);assert.match(staleDenied.status,/502/);staleDenied.socket.destroy();await client.send('state',{fresh:true})
 const remoteStale=await connect(client.port);assert.match(remoteStale.status,/200/);remoteStale.socket.resume();const remoteClosed=once(remoteStale.socket,'close');await gate.send('state',{fresh:false});await remoteClosed;await wait(async()=>!(await gate.send('stats')).streams);await gate.send('state',{fresh:true})
 const timeoutTunnel=await connect(client.port);assert.match(timeoutTunnel.status,/200/);timeoutTunnel.socket.resume();const timeoutClosed=once(timeoutTunnel.socket,'close');await gate.send('state',{hang:true});await timeoutClosed;await wait(async()=>!(await gate.send('stats')).streams);await gate.send('state',{hang:false})
 // Legitimate fresh discovery after a role restart; prior connection proof
 // does not transplant to a new authenticated session.
 await gate.send('restart');await requestTLS(client.port,certificate);assert.equal(hits,3)
 const replay=await launch('client','replay');await requestTLS(replay.port,certificate);assert.equal(hits,4);await gate.send('restart')
 const peers=await Promise.all([launch('client','blocked'),launch('client','wrong-peer'),launch('client','wrong-chain'),launch('client','wrong-namespace')])
 const results=await Promise.all([replay,...peers].map(async p=>{const r=await connect(p.port);r.socket.destroy();return r.status}))
 for(const status of results)assert.match(status,/502/)
 assert.equal(hits,4)
 assert([gate,fake,client,replay,...peers].every(p=>p.child.exitCode===null&&p.child.signalCode===null))
})
