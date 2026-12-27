import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { generateKeyPairSync } from 'node:crypto'
import { PqDiscoveryDirectory,pqDiscoveryIdentity,signPqDiscoveryRecord } from '@netpeer/swarm/pq-discovery'
import { FilePqDiscoveryStore } from '@netpeer/swarm/pq-discovery-store'
import { execFileSync, fork } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createNetwork, PEERNET_APP_ID } from '../exports/peernet.js'

const scope={network:createNetwork(PEERNET_APP_ID,'private-pq'),protocolVersion:'v1',chainId:'fixture:chain'}
async function cert(dir,name,subject=name) {
  const key=join(dir,`${name}.key.pem`),certificate=join(dir,`${name}.cert.pem`)
  execFileSync('openssl',['req','-x509','-newkey','ML-DSA-87','-noenc','-keyout',key,'-out',certificate,
    '-days','1','-subj',`/CN=${subject}`,'-addext','subjectAltName=DNS:localhost',
    '-addext','basicConstraints=critical,CA:FALSE','-addext','keyUsage=critical,digitalSignature'],{timeout:10000,stdio:'pipe'})
  return {key:await readFile(key),certificate:await readFile(certificate)}
}
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label)=>{const end=Date.now()+7500;while(Date.now()<end){const result=await fn();if(result)return result;await sleep(25)}throw Error(`Timed out: ${label}`)}
class Fixture {
  pending=new Map();counter=0;logs=''
  constructor(home){
    this.child=fork(fileURLToPath(new URL('./pq-tls-peer-fixture.js',import.meta.url)),[],{env:{...process.env,HOME:home},
      serialization:'advanced',stdio:['ignore','pipe','pipe','ipc']})
    this.child.stdout.on('data',bytes=>{this.logs=(this.logs+bytes).slice(-2000)});this.child.stderr.on('data',bytes=>{this.logs=(this.logs+bytes).slice(-2000)})
    this.child.on('message',({id,value,error})=>{const p=this.pending.get(id);if(p){clearTimeout(p.timer);this.pending.delete(id);error?p.reject(new Error(error)):p.resolve(value)}})
    this.child.on('exit',()=>{for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error(`Peer fixture exited: ${this.logs}`))}this.pending.clear()})
  }
  call(command,input){const id=++this.counter;return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(`Timed out ${command}: ${this.logs}`))},8000)
    this.pending.set(id,{resolve,reject,timer});this.child.send({id,command,input})
  })}
  async stop(){if(this.child.exitCode!==null||this.child.signalCode!==null)return;const exited=once(this.child,'exit');try{await Promise.race([this.call('shutdown'),sleep(1000)])}catch{}if(this.child.exitCode===null&&this.child.signalCode===null)this.child.kill('SIGTERM');await exited}
}
const config=(peerId,identity,localPort,otherId,otherCertificate,otherPort)=>({...scope,peerId,transport:{kind:'pq-tls',pqTls:{identity,
  listen:{host:'127.0.0.1',port:localPort},peers:[{peerId:otherId,host:'127.0.0.1',port:otherPort,servername:'localhost',certificate:otherCertificate}],requestTimeoutMs:3000}}})

test('real Peernet request, pubsub and content fetch use only pinned PQ TLS, including reconnect', {timeout:30000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'peernet-pq-tls-')),children=[]
  t.after(async()=>{for(const child of children)await child.stop();await rm(directory,{force:true,recursive:true})})
  const aCert=await cert(directory,'a'),bCert=await cert(directory,'b'),aPort=await port(),bPort=await port()
  const aHome=join(directory,'a-home'),bHome=join(directory,'b-home');await mkdir(aHome);await mkdir(bHome)
  const a=new Fixture(aHome),b=new Fixture(bHome);children.push(a,b)
  const profiles=await Promise.all([a.call('start',config('a',aCert,aPort,'b',bCert.certificate,bPort)),b.call('start',config('b',bCert,bPort,'a',aCert.certificate,aPort))])
  assert.ok(profiles.every(value=>value.postQuantum===true&&value.scope==='private-loopback'))
  await wait(async()=> (await a.call('peers')).includes('b')&&(await b.call('peers')).includes('a'),'pinned peers connect')
  assert.deepEqual(await a.call('request',[3,1,4,255]),[3,1,4,255])
  await b.call('publish',[7,8,9]);assert.deepEqual(await wait(async()=>{const seen=await a.call('seen');return seen.length&&seen},'real pubsub'),[[7,8,9]])
  await b.call('put',{hash:'fixture-content',bytes:[17,18,19]});assert.deepEqual(await a.call('get','fixture-content'),[17,18,19])
  await b.call('close');await wait(async()=>!(await a.call('peers')).length,'peer disconnect');await b.call('reinit')
  await wait(async()=> (await a.call('peers')).includes('b'),'pinned reconnect');assert.deepEqual(await a.call('request',[21,22]),[21,22])
})


test('Peernet requires current trusted leases over the real private PQ TLS SDK path', {timeout:30000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'peernet-pq-lease-')),children=[]
  t.after(async()=>{for(const child of children)await child.stop();await rm(directory,{force:true,recursive:true})})
  const keyA=generateKeyPairSync('ml-dsa-87'),keyB=generateKeyPairSync('ml-dsa-87'),idA=pqDiscoveryIdentity(keyA.publicKey),idB=pqDiscoveryIdentity(keyB.publicKey)
  const aCert=await cert(directory,'a',idA.certificateCommonName),bCert=await cert(directory,'b',idB.certificateCommonName),aPort=await port(),bPort=await port()
  const aHome=join(directory,'a-home'),bHome=join(directory,'b-home');await mkdir(aHome);await mkdir(bHome)
  const aRoot=join(directory,'a-directory'),bRoot=join(directory,'b-directory')
  const endpointA={host:'127.0.0.1',port:aPort,servername:'localhost'},endpointB={host:'127.0.0.1',port:bPort,servername:'localhost'}
  const aDir=new PqDiscoveryDirectory(scope,await FilePqDiscoveryStore.open(aRoot),{isTrustedPeer:(_,id)=>id===idB.peerId,authorizeEndpoint:()=>true})
  const bDir=new PqDiscoveryDirectory(scope,await FilePqDiscoveryStore.open(bRoot),{isTrustedPeer:(_,id)=>id===idA.peerId,authorizeEndpoint:()=>true})
  const a=new Fixture(aHome),b=new Fixture(bHome);children.push(a,b)
  const profiles=await Promise.all([a.call('start',{...config(idA.peerId,aCert,aPort,idB.peerId,bCert.certificate,bPort),leaseRoot:aRoot}),
    b.call('start',{...config(idB.peerId,bCert,bPort,idA.peerId,aCert.certificate,aPort),leaseRoot:bRoot})])
  assert(profiles.every(p=>p.leaseAdmission==='trusted-directory-v1'))
  await sleep(600);assert.deepEqual(await a.call('peers'),[]);assert.deepEqual(await b.call('peers'),[])
  const issuedAt=Math.floor(Date.now()/1000)
  await Promise.all([aDir.admit(signPqDiscoveryRecord(keyB.privateKey,scope,{kind:'lease',sequence:'1',issuedAt,expiresAt:issuedAt+120,endpoint:endpointB,certificate:bCert.certificate})),
    bDir.admit(signPqDiscoveryRecord(keyA.privateKey,scope,{kind:'lease',sequence:'1',issuedAt,expiresAt:issuedAt+120,endpoint:endpointA,certificate:aCert.certificate}))])
  await wait(async()=> (await a.call('peers')).includes(idB.peerId)&&(await b.call('peers')).includes(idA.peerId),'admitted peers connect')
  assert.deepEqual(await a.call('request',[3,1,4,255]),[3,1,4,255])
  await b.call('publish',[7,8,9]);assert.deepEqual(await wait(async()=>{const seen=await a.call('seen');return seen.length&&seen},'real pubsub'),[[7,8,9]])
  await b.call('put',{hash:'fixture-content',bytes:[17,18,19]});assert.deepEqual(await a.call('get','fixture-content'),[17,18,19])
  await aDir.admit(signPqDiscoveryRecord(keyB.privateKey,scope,{kind:'revoke',sequence:'2',issuedAt}))
  await wait(async()=>!(await a.call('peers')).length&&!(await b.call('peers')).length,'revocation disconnects both peers')
  await b.call('reinit');await sleep(800)
  assert.deepEqual(await a.call('peers'),[]);assert.deepEqual(await b.call('peers'),[])
  assert.deepEqual(await a.call('seen'),[[7,8,9]])
})
