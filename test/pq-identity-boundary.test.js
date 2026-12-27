import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,rm } from 'node:fs/promises'
import { homedir,tmpdir } from 'node:os'
import { join,relative,resolve } from 'node:path'
import Peernet,{createNetwork,PEERNET_APP_ID} from '../exports/peernet.js'

test('native PQ transport does not construct an implicit classical identity or open stores',()=>{
  const prior={peer:globalThis.peernet,wallet:globalThis.walletStore,account:globalThis.accountStore}
  assert.throws(()=>new Peernet({network:createNetwork(PEERNET_APP_ID,'private-pq'),protocolVersion:'v1',
    stars:[],transport:{kind:'pq-tls',pqTls:{}},autoStart:false}),/explicit identity; no legacy wallet fallback/)
  assert.equal(globalThis.peernet,prior.peer)
  assert.equal(globalThis.walletStore,prior.wallet)
  assert.equal(globalThis.accountStore,prior.account)
})

test('explicit classical convenience path still constructs and loads its own synthetic identity',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'peernet-classical-boundary-'))
  const previousFetch=globalThis.fetch
  globalThis.fetch=async()=>{throw Error('Classical identity fixture forbids all fetches')}
  const names=['account','wallet','block','transaction','chain','data','message','share']
  t.after(async()=>{
    globalThis.fetch=previousFetch
    for(const name of names){
      const store=globalThis[name+'Store']
      if(store?.db?.root&&resolve(store.db.root)===resolve(dir))await store.db.db?.close()
    }
    await rm(dir,{recursive:true,force:true})
  })
  const peer=await new Peernet({network:createNetwork(PEERNET_APP_ID,'peach'),protocolVersion:'v1',
    stars:[],root:relative(homedir(),dir),autoStart:false,freshIdentity:true},'Synthetic classical boundary fixture!')
  assert.equal(peer.nativePqTransportReady,false)
  assert.equal(peer.identity.constructor.name,'Identity')
  assert.equal(typeof peer.selectedAccount,'string')
  assert(peer.selectedAccount.length>0)
  assert.equal(resolve(globalThis.walletStore.db.root),resolve(dir))
})
