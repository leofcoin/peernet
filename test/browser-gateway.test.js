import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn,fork,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,rm,realpath,stat,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createConnection,createServer as createTCPServer} from 'node:net'
import {createServer} from 'node:https'
import {connect as tlsConnect} from 'node:tls'
import {createHash,X509Certificate} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import Server from '@netpeer/swarm/server'
import {parseHttpsAuthority,publicAddress,resolvePublic443} from '../src/gateway-policy.js'

const cli=resolve('exports/gateway-cli.js')
test('canonical HTTPS targets, reserved IP ranges and DNS rebinding protection',async()=>{
 for(const bad of ['localhost:443','127.0.0.1:443','127.1:443','2130706433:443','[::1]:443','[::ffff:7f00:1]:443','[fe80::1]:443','[fc00::1]:443','[2001:db8::1]:443','[2002:7f00:1::]:443','169.254.169.254:443','10.0.0.1:443','192.168.1.1:443','100.100.100.200:443','192.0.2.1:443','203.0.113.1:443','example.org:80','example.org:0443','https://example.org:443','example.org:443/path','example.org:443\r\nHost: local','evil.local:443','foo.internal:443','0x7f.0.0.1:443','example.org.:443','foo..org:443'])
  assert.throws(()=>parseHttpsAuthority(bad),undefined,bad)
 for(const good of ['example.org:443','EXAMPLE.ORG:443','8.8.8.8:443','[2606:4700:4700::1111]:443'])assert(parseHttpsAuthority(good))
 for(const ip of ['0.0.0.0','127.0.0.1','169.254.169.254','100.64.0.1','198.18.0.1','224.0.0.1','240.0.0.1','::','::ffff:8.8.8.8','2001:db8::1','3fff::1'])assert.equal(publicAddress(ip),false,ip)
 let seen
 const pin=await resolvePublic443('example.org:443',async(host,options)=>{seen=[host,options.all];return [{address:'8.8.8.8',family:4},{address:'1.1.1.1',family:4}]})
 assert.deepEqual(seen,['example.org.',true]);assert.deepEqual(pin,{address:'8.8.8.8',family:4,port:443})
 await assert.rejects(resolvePublic443('example.org:443',async()=>[{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]),/denied/i)
 await assert.rejects(resolvePublic443('example.org:443',async()=>[{address:'8.8.8.8',family:6}]),/denied/i)
})
function proxyConnect(port,authority){
 return new Promise((resolve,reject)=>{
  const socket=createConnection({host:'127.0.0.1',port}),timer=setTimeout(()=>{socket.destroy();reject(Error('Proxy response timeout'))},25000)
  let data=Buffer.alloc(0)
  const onData=d=>{data=Buffer.concat([data,d]);const i=data.indexOf('\r\n\r\n');if(i<0){if(data.length>8192)socket.destroy();return}
   clearTimeout(timer);socket.off('data',onData);socket.pause();const rest=data.subarray(i+4);if(rest.length)socket.unshift(rest);resolve({socket,status:data.toString('ascii',0,i).split('\r\n')[0]})}
  socket.on('error',error=>{clearTimeout(timer);reject(error)})
  socket.on('data',onData);socket.once('connect',()=>socket.write('CONNECT '+authority+' HTTP/1.1\r\nHost: '+authority+'\r\n\r\n'))
 })
}
async function requestTLS(port,certificate){
 const {socket,status}=await proxyConnect(port,'example.org:443')
 assert.match(status,/200 Connection Established/)
 const secure=tlsConnect({socket,servername:'example.org',ca:certificate,rejectUnauthorized:true})
 await once(secure,'secureConnect')
 assert.equal(secure.authorized,true)
 secure.write('GET /private-path HTTP/1.1\r\nHost: example.org\r\nConnection: close\r\n\r\n')
 let body='';secure.on('data',d=>body+=d)
 await once(secure,'end');secure.destroy()
 assert.match(body,/200 OK/);assert.match(body,/PEERNET_TLS_GATEWAY_OK/)
 return body
}
async function waitOutput(child,pattern,ms=35000){
 return new Promise((resolve,reject)=>{
  let text='',error='';const timer=setTimeout(()=>reject(Error('Process startup timeout: '+error.slice(-400))),ms)
  child.stderr.on('data',d=>error=(error+d).slice(-2000))
  child.stdout.on('data',d=>{text+=d;const match=text.match(pattern);if(match){clearTimeout(timer);resolve(match)}})
  child.once('exit',code=>{clearTimeout(timer);reject(Error('Child exited '+code+' '+error.slice(-400)))})
 })
}
test('real separate Peernet gateway and CLI proxy preserve HTTPS TLS; unauthorized and private targets denied; cleanup bounded',{timeout:150000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'peernet-gateway-test-'))),children=[]
 let star,https
 t.after(async()=>{for(const child of children){if(child.exitCode!==null||child.signalCode!==null)continue;const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await done;clearTimeout(timer)}await star?.close();https?.closeAllConnections();if(https)await new Promise(r=>https.close(r));await rm(root,{recursive:true,force:true})})
 const identity=name=>{const file=join(root,name+'.seed'),stdout=execFileSync(process.execPath,[cli,'identity','--identity',file],{encoding:'utf8'});return {file,id:stdout.match(/peer ID: (pq-peer1:[0-9a-f]{128})/)?.[1]}}
 const gate=identity('gateway'),client=identity('client'),blocked=identity('blocked')
 assert(gate.id&&client.id&&blocked.id);assert.equal((await stat(client.file)).mode&0o077,0)
 assert.throws(()=>execFileSync(process.execPath,[cli,'identity','--identity',client.file],{stdio:'pipe'}))
 const key=join(root,'tls.key'),cert=join(root,'tls.cert')
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=example.org','-addext','subjectAltName=DNS:example.org'],{stdio:'pipe'})
 const certificate=await readFile(cert);let hits=0
 https=createServer({key:await readFile(key),cert:certificate},(req,res)=>{hits++;res.writeHead(200,{'Content-Type':'text/html','Connection':'close'});res.end('<html><body>PEERNET_TLS_GATEWAY_OK</body></html>')}).listen(0,'127.0.0.1')
 await once(https,'listening')
 star=new Server(0);await star.ready;const url='ws://127.0.0.1:'+star.address().port
 const gateway=fork(new URL('./fixtures/gateway-peer.mjs',import.meta.url),[],{env:{...process.env,GATEWAY_TEST_SEED:gate.file,GATEWAY_TEST_PEERS:JSON.stringify([client.id]),GATEWAY_TEST_STAR:url,GATEWAY_TEST_HTTPS_PORT:String(https.address().port)},stdio:['ignore','pipe','pipe','ipc']});children.push(gateway);gateway.stdout.resume();gateway.stderr.resume()
 const [ready]=await once(gateway,'message');assert.equal(ready.ready,gate.id)
 const proxy=async who=>{const child=spawn(process.execPath,[cli,'proxy','--identity',who.file,'--gateway',gate.id,'--star',url,'--loopback-star'],{stdio:['ignore','pipe','pipe']});children.push(child);const match=await waitOutput(child,/Local HTTPS proxy: 127\.0\.0\.1:(\d+)/);return {child,port:Number(match[1])}}
 const a=await proxy(client),b=await proxy(blocked)
 await requestTLS(a.port,certificate);assert.equal(hits,1)
 for(const [port,authority,status] of [[b.port,'example.org:443',502],[a.port,'127.0.0.1:443',403],[a.port,'example.org:80',403],[a.port,'foo.internal:443',403],[a.port,'example.org:443/path',403]]){
  const r=await proxyConnect(port,authority);assert.match(r.status,new RegExp(' '+status+' '));r.socket.destroy()
 }
 assert.equal(hits,1)
 const plain=await proxyConnect(a.port,'example.org:443');assert.match(plain.status,/200/)
 plain.socket.resume();plain.socket.write('GET /not-tls HTTP/1.1\r\n\r\n');await once(plain.socket,'close')
 assert.equal(hits,1)
 // Each local client has a hard concurrent-tunnel limit. All eight open
 // sockets consume a gateway slot even before sending a TLS ClientHello.
 const held=[]
 for(let i=0;i<8;i++){const connection=await proxyConnect(a.port,'example.org:443');assert.match(connection.status,/200/);held.push(connection.socket)}
 const overflow=await proxyConnect(a.port,'example.org:443');assert.match(overflow.status,/403/);overflow.socket.destroy()
 for(const socket of held)socket.destroy()
 await delay(500)
 if(process.env.CHROME_BIN){
  const spki=new X509Certificate(certificate).publicKey.export({type:'spki',format:'der'}),pin=createHash('sha256').update(spki).digest('base64')
  const browser=spawn(process.env.CHROME_BIN,['--headless','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-background-networking','--disable-quic','--disable-sync','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--user-data-dir='+join(root,'chrome'),'--proxy-server=http://127.0.0.1:'+a.port,'--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--ignore-certificate-errors-spki-list='+pin,'--dump-dom','https://example.org/'],{stdio:['ignore','pipe','pipe']});children.push(browser)
  let dom='';browser.stdout.on('data',d=>dom+=d);browser.stderr.resume()
  const [code]=await once(browser,'exit');assert.equal(code,0);assert.match(dom,/PEERNET_TLS_GATEWAY_OK/);assert(hits>=2)
 }
 // Browser/local client closes release remote sockets; no URL ever returned.
 const stats=async()=>{gateway.send('stats');const [m]=await once(gateway,'message');return m.stats}
 let state
 for(let i=0;i<30;i++){state=await stats();if(!state.streams)break;await delay(200)}
 assert.equal(state.streams,0);assert(state.bytes>0&&state.bytes<1024*1024)
})

test('opt-in production CLI gateway dials real public HTTPS, with default TLS trust',{skip:process.env.PEERNET_GATEWAY_PUBLIC_TEST!=='1',timeout:90000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'peernet-public-gateway-'))),children=[];let star
 t.after(async()=>{for(const child of children){if(child.exitCode!==null||child.signalCode!==null)continue;const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await done;clearTimeout(timer)}await star?.close();await rm(root,{recursive:true,force:true})})
 const identity=name=>{const file=join(root,name+'.seed'),stdout=execFileSync(process.execPath,[cli,'identity','--identity',file],{encoding:'utf8'});return {file,id:stdout.match(/peer ID: (pq-peer1:[0-9a-f]{128})/)?.[1]}}
 const server=identity('gateway'),client=identity('client')
 star=new Server(0);await star.ready;const url='ws://127.0.0.1:'+star.address().port
 const serve=spawn(process.execPath,[cli,'serve','--identity',server.file,'--allow',client.id,'--star',url,'--loopback-star'],{stdio:['ignore','pipe','pipe']});children.push(serve);await waitOutput(serve,/Gateway ready/)
 const proxy=spawn(process.execPath,[cli,'proxy','--identity',client.file,'--gateway',server.id,'--star',url,'--loopback-star'],{stdio:['ignore','pipe','pipe']});children.push(proxy);const match=await waitOutput(proxy,/Local HTTPS proxy: 127\.0\.0\.1:(\d+)/)
 const {socket,status}=await proxyConnect(Number(match[1]),'example.com:443');assert.match(status,/200 Connection Established/)
 const secure=tlsConnect({socket,servername:'example.com',rejectUnauthorized:true});await once(secure,'secureConnect');assert.equal(secure.authorized,true)
 secure.write('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n')
 let response='';secure.on('data',d=>response+=d);await once(secure,'end');secure.destroy()
 assert.match(response,/^HTTP\/1\.[01] [23]\d\d/)
 if(process.env.ELECTRON_BIN){
  // Test-only local debugger wrapper; the shipped browser command never
  // enables remote debugging or changes certificate verification.
  const reservation=createTCPServer().listen(0,'127.0.0.1');await once(reservation,'listening')
  const debugPort=reservation.address().port;await new Promise(r=>reservation.close(r))
  const wrapper=join(root,'electron-test.sh')
  const quote=s=>"'"+s.replaceAll("'","'\''")+"'"
  await writeFile(wrapper,'#!/bin/sh\nexec '+quote(process.env.ELECTRON_BIN)+' --remote-debugging-port='+debugPort+' --headless "$@"\n',{mode:0o700})
  // Stop the prior client so the same authenticated identity is not on two sessions.
  const exited=once(proxy,'exit');proxy.kill('SIGTERM');await exited
  const browser=spawn(process.execPath,[cli,'browser','--identity',client.file,'--gateway',server.id,'--star',url,'--loopback-star','--electron',wrapper,'--url','https://example.com'],{stdio:['ignore','pipe','pipe']});children.push(browser)
  await waitOutput(browser,/Local HTTPS proxy:/)
  const until=async(fn,label,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){try{const result=await fn();if(result)return result}catch{}await delay(100)}throw Error('Electron timeout: '+label)}
  const list=()=>fetch('http://127.0.0.1:'+debugPort+'/json/list').then(r=>r.json())
  const target=await until(async()=>(await list()).find(x=>x.url?.includes('toolbar.html')),'local toolbar')
  const page=await until(async()=>(await list()).find(x=>x.url?.startsWith('https://example.com')),'remote HTTPS content')
  const evaluate=async(target,expression)=>{
   const ws=new WebSocket(target.webSocketDebuggerUrl)
   await once(ws,'open')
   try{const result=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP timeout')),4000);ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id===1){clearTimeout(timer);if(m.error||m.result?.exceptionDetails)reject(Error('CDP evaluate failed'));else resolve(m.result.result.value)}})})
    ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));return await result
   }finally{ws.close()}
  }
  await until(()=>evaluate(page,"document.body?.innerText.includes('Example Domain')"),'real HTTPS page through embedded proxy')
  assert.equal(await evaluate(page,"typeof require==='undefined' && typeof process==='undefined' && typeof peernetBrowser==='undefined'"),true)
  assert.equal(await evaluate(page,"window.open('https://example.com')===null"),true)
  assert.equal(await evaluate(target,"typeof peernetBrowser.navigate==='function' && typeof require==='undefined'"),true)
  await evaluate(target,"peernetBrowser.navigate('http://example.com')")
  await until(()=>evaluate(target,"document.querySelector('#status').textContent.includes('HTTPS address')"),'blocked insecure navigation')
  assert.equal(await evaluate(page,"location.protocol"),'https:')
 }
})

test('ordinary Peernet nodes own independent persistent gateway roles and close them with the host',{timeout:90000},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'peernet-ordinary-gateway-'))),children=[];let star
 t.after(async()=>{for(const child of children){if(child.exitCode!==null||child.signalCode!==null)continue;const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await done;clearTimeout(timer)}await star?.close();await rm(root,{recursive:true,force:true})})
 star=new Server(0);await star.ready;const url='ws://127.0.0.1:'+star.address().port
 const ordinary=async name=>{
  const home=join(root,name);await (await import('node:fs/promises')).mkdir(home,{mode:0o700})
  const child=fork(new URL('./fixtures/ordinary-gateway-node.mjs',import.meta.url),[],{env:{...process.env,HOME:home,ORDINARY_STAR:url},stdio:['ignore','pipe','pipe','ipc']});children.push(child);child.stdout.resume();let errors='';child.stderr.on('data',d=>errors=(errors+d).slice(-2000))
  const ready=await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('exit',code=>reject(Error('Ordinary node exited '+code+' '+errors)))})
  assert.equal(ready.ready,true);assert.match(ready.gatewayId,/^pq-peer1:/);assert.notEqual(ready.gatewayId,ready.ordinaryId);assert.equal(ready.mode,0o600)
  let seq=0
  const send=(op,options)=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('Ordinary node request timed out')),30000);const listener=m=>{if(m.id!==id)return;clearTimeout(timer);child.off('message',listener);m.error?reject(Error(m.error)):resolve(m.result)};child.on('message',listener);child.send({id,op,options})})
  return {...ready,child,send,errors:()=>errors}
 }
 const a=await ordinary('exit'),b=await ordinary('client')
 for(let i=0;i<100;i++){const [x,y]=await Promise.all([a.send('status'),b.send('status')]);if(x.ordinaryPeers.includes(b.ordinaryId)&&y.ordinaryPeers.includes(a.ordinaryId))break;if(i===99)assert.fail('Ordinary Peernet peers not connected');await delay(100)}
 // A gateway invitation not matching the user must be rejected before egress.
 await a.send('start',{mode:'exit',allowPeers:['pq-peer1:'+'a'.repeat(128)]})
 const proxy=await b.send('start',{mode:'client',gateway:a.gatewayId})
 assert.equal(proxy.peerId,b.gatewayId);assert(proxy.port>0)
 const denied=await proxyConnect(proxy.port,'example.org:443');assert.match(denied.status,/502/);denied.socket.destroy()
 const [beforeA,beforeB]=await Promise.all([a.send('status'),b.send('status')])
 assert(beforeA.ordinaryPeers.includes(b.ordinaryId));assert(beforeB.ordinaryPeers.includes(a.ordinaryId))
 assert.equal(beforeA.bwDown,0);assert.equal(beforeB.bwDown,0)
 assert(!a.errors().includes('Rejected malformed Peernet message'))
 await a.send('stop');const actual=await a.send('start',{mode:'exit',allowPeers:[b.gatewayId]});assert.equal(actual.peerId,a.gatewayId)
 if(process.env.PEERNET_GATEWAY_PUBLIC_TEST==='1'){
  // The actual ordinary nodes, not a second manual client/exit process, own
  // both gateway roles; verify their same-process production public egress.
  const {socket,status}=await proxyConnect(proxy.port,'example.com:443');assert.match(status,/200/)
  const secure=tlsConnect({socket,servername:'example.com',rejectUnauthorized:true});await once(secure,'secureConnect')
  secure.write('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n');let output='';secure.on('data',d=>output+=d);await once(secure,'end');secure.destroy();assert.match(output,/^HTTP\/1\.[01] [23]\d\d/)
 }
 assert.equal((await a.send('status')).identity,a.gatewayId)
 assert.equal((await b.send('status')).identity,b.gatewayId)
 await b.send('close')
 await assert.rejects(proxyConnect(proxy.port,'example.org:443'))
 await a.send('close')
})
