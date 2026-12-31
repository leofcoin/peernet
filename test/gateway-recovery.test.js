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

async function openTunnel(port){
 const socket=createConnection({host:'127.0.0.1',port})
 return new Promise((resolve,reject)=>{
  let data=Buffer.alloc(0)
  const timer=setTimeout(()=>{socket.destroy();reject(Error('Gateway response timed out'))},40000)
  const receive=d=>{
   data=Buffer.concat([data,d]);const i=data.indexOf('\r\n\r\n')
   if(i<0){if(data.length>8192)socket.destroy();return}
   clearTimeout(timer);socket.off('data',receive);socket.pause()
   const rest=data.subarray(i+4);if(rest.length)socket.unshift(rest)
   resolve({socket,status:data.toString('ascii',0,i).split('\r\n')[0]})
  }
  socket.on('error',e=>{clearTimeout(timer);reject(e)});socket.on('data',receive)
  socket.once('connect',()=>socket.write('CONNECT example.org:443 HTTP/1.1\r\nHost: example.org:443\r\n\r\n'))
 })
}
async function requestTLS(port,certificate){
 const {socket,status}=await openTunnel(port)
 if(!status.includes('200')){socket.destroy();return status}
 const secure=tlsConnect({socket,servername:'example.org',ca:certificate,rejectUnauthorized:true})
 await once(secure,'secureConnect');assert.equal(secure.authorized,true)
 secure.write('GET / HTTP/1.1\r\nHost: example.org\r\nConnection: close\r\n\r\n')
 let body='';secure.on('data',d=>body+=d);await once(secure,'end');secure.destroy()
 assert.match(body,/GATEWAY_RECOVERY_TLS_OK/);return status
}

test('published-shape gateway recovers stale authenticated datachannel without replaying TLS or bypassing revocation',{timeout:150000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'gateway-recovery-'))),children=[];let star,https
 t.after(async()=>{
  for(const child of children){if(child.exitCode!==null||child.signalCode!==null)continue;const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);try{await done}finally{clearTimeout(timer)}}
  await star?.close();https?.closeAllConnections();if(https)await new Promise(r=>https.close(r));await rm(root,{recursive:true,force:true})
 })
 const key=join(root,'tls.key'),cert=join(root,'tls.cert')
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=example.org','-addext','subjectAltName=DNS:example.org'],{stdio:'pipe'})
 const certificate=await readFile(cert);let hits=0
 https=createServer({key:await readFile(key),cert:certificate},(_req,res)=>{hits++;res.writeHead(200,{'Connection':'close'});res.end('GATEWAY_RECOVERY_TLS_OK')}).listen(0,'127.0.0.1');await once(https,'listening')
 star=new Server(0);await star.ready;const url='ws://127.0.0.1:'+star.address().port;let number=0
 async function launch(role){
  const child=fork(new URL('./fixtures/contract-gateway-peer.mjs',import.meta.url),[],{env:{...process.env,CONTRACT_ROLE:role,CONTRACT_TEST_STALE_TRANSPORT:'1',CONTRACT_NUMBER:String(++number),CONTRACT_ROOT:join(root,'peer-'+number),CONTRACT_STAR:url,CONTRACT_HTTPS_PORT:String(https.address().port)},stdio:['ignore','pipe','pipe','ipc']});children.push(child);child.stdout.resume();let errors='';child.stderr.on('data',d=>errors=(errors+d).slice(-2000))
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Peer startup timeout '+errors)),30000);child.once('message',m=>{clearTimeout(timer);resolve(m)});child.once('exit',c=>{clearTimeout(timer);reject(Error('Peer exited '+c+' '+errors))})});assert(ready.ready)
  let seq=0;return {...ready,child,send:(op,fields={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Peer request timeout')),30000);const listener=m=>{if(m.id!==id)return;clearTimeout(timer);child.off('message',listener);m.error?reject(Error(m.error)):resolve(m.result)};child.on('message',listener);child.send({id,op,...fields})})}
 }
 const gate=await launch('exit'),client=await launch('client')
 for(let i=0;i<8;i++)assert.match(await requestTLS(client.port,certificate),/200/)
 assert.equal(hits,8)
 const concurrent=await Promise.all(Array.from({length:4},()=>requestTLS(client.port,certificate)))
 assert(concurrent.every(s=>s.includes('200')));assert.equal(hits,12)
 await gate.send('restart');assert.match(await requestTLS(client.port,certificate),/200/);assert.equal(hits,13)
 await client.send('break-transport')
 for(let i=0;i<3;i++){assert.match(await requestTLS(client.port,certificate),/200/);await delay(100)}
 assert.equal(hits,16,'must not replay accepted TLS bytes')
 const after=await Promise.all(Array.from({length:4},()=>requestTLS(client.port,certificate)))
 assert(after.every(s=>s.includes('200')));assert.equal(hits,20)
 await gate.send('state',{grant:false});await client.send('state',{grant:false})
 assert.match(await requestTLS(client.port,certificate),/502/);assert.equal(hits,20,'revoked access must not dial')
 assert([gate,client].every(p=>p.child.exitCode===null&&p.child.signalCode===null))
})
