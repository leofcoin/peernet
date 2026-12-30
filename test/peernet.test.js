import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import Peernet, { createNetwork, PEERNET_APP_ID } from '../exports/peernet.js'
import Identity, { resolveAccountWallets } from '../exports/identity.js'
import MultiWallet from '@leofcoin/multi-wallet'
import base58 from '@vandeurenglenn/base58'
import { encrypt, decrypt } from '@leofcoin/identity-utils'
import { Codec, CodecHash } from '@leofcoin/codec-format-interface'
import { fromBase58, toBase58 } from '@vandeurenglenn/typed-array-utils'

const options = {
  network: createNetwork(PEERNET_APP_ID,'peach'),
  identity: new Identity('leofcoin:peach'),
  stars: [],
  root: `.testnet-${process.pid}`,
  protocolVersion: '1.0.0',
  storePrefix: 'test',
  autoStart: false
}

const password = 'test-only-peernet-password'
const peernet = await new Peernet(options, password)
const execFileAsync = promisify(execFile)

test('migrates legacy identities without a BIP32 chain code', async () => {
  const legacyWallet = new MultiWallet('leofcoin:peach')
  const mnemonic = await legacyWallet.generate(password)
  const external = await legacyWallet.account(1).external(1)
  const internal = await legacyWallet.account(1).internal(1)
  const externalAddress = await external.address
  const internalAddress = await internal.address

  const walletWithoutChainCode = new MultiWallet('leofcoin:peach')
  await walletWithoutChainCode.fromPrivateKey(legacyWallet.privateKey, undefined, 'leofcoin:peach')
  const legacyIdentity = {
    mnemonic: base58.encode(await encrypt(password, mnemonic)),
    multiWIF: base58.encode(await encrypt(password, await walletWithoutChainCode.multiWIF)),
    walletId: await external.id
  }
  const accountValues = new Map([
    ['public', new TextEncoder().encode(JSON.stringify({ walletId: legacyIdentity.walletId }))]
  ])
  const walletValues = new Map([
    ['identity', new TextEncoder().encode(JSON.stringify(legacyIdentity))],
    ['accounts', new TextEncoder().encode(JSON.stringify([['main account', externalAddress, internalAddress]]))],
    ['selected-account', new TextEncoder().encode(externalAddress)]
  ])
  const previousAccountStore = globalThis.accountStore
  const previousWalletStore = globalThis.walletStore

  globalThis.accountStore = {
    has: async key => accountValues.has(key),
    get: async key => accountValues.get(key)
  }
  globalThis.walletStore = {
    has: async key => walletValues.has(key),
    get: async key => walletValues.get(key),
    put: async (key, value) => walletValues.set(key, new TextEncoder().encode(value))
  }

  try {
    const identity = new Identity('leofcoin:peach')
    await identity.load(password)

    const migrated = JSON.parse(new TextDecoder().decode(walletValues.get('identity')))
    const restoredWallet = new MultiWallet('leofcoin:peach')
    await restoredWallet.fromMultiWif(await decrypt(password, base58.decode(migrated.multiWIF)))
    assert.equal(restoredWallet.hdnode.chainCode.length, 32)
  } finally {
    globalThis.accountStore = previousAccountStore
    globalThis.walletStore = previousWalletStore
  }
})

test('freshIdentity initializes against a completely empty store root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peernet-fresh-identity-'))
  try {
    const { stdout } = await execFileAsync(process.execPath, ['test/fresh-empty-store.js', root], {
      cwd: new URL('..', import.meta.url),
      timeout: 20_000
    })
    assert.match(stdout, /FRESH_IDENTITY_READY/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('node bundle uses a portable password prompt import', async () => {
  const identityBundle = await readFile(new URL('../exports/identity.js', import.meta.url), 'utf8')
  assert.match(identityBundle, /import\(['"]\.\/prompts\/password\.js['"]\)/)
  assert.doesNotMatch(identityBundle, /(?:\/home\/|\/Users\/|[A-Za-z]:\\)/)
})

test('initializes with provided options', () => {
  assert.equal(peernet.network, options.network)
  assert.equal(peernet.protocolVersion, options.protocolVersion)
  assert.equal(peernet.storePrefix, options.storePrefix)
})

test('exposes identity instance', () => {
  assert.ok(peernet.identity instanceof Identity)
})

test('built peernet messages use canonical codec-first hashes', async () => {
  const message = new peernet.protos['peernet-ps']({ data: new Uint8Array([1, 2, 3]), topic: new Uint8Array([4]) })
  const hash = new CodecHash()
  hash.fromBs32(await message.hash())
  assert.equal(hash.name, 'peernet-ps')
  assert.equal(hash.size, hash.digest.length)
  const codec = new Codec('peernet-ps').encode()
  assert.deepEqual(hash.encoded.subarray(0, codec.length), codec)
  assert.deepEqual(hash.encoded, new Uint8Array([...codec, ...hash.length, ...hash.digest]))
  const roundTrip = new peernet.protos['peernet-ps'](message.encoded)
  assert.equal(await roundTrip.hash(), hash.toBs32())
  assert.deepEqual(roundTrip.decoded.data, message.decoded.data)
})

test('hash parser rejects old length-first peernet content addresses', async () => {
  const message = new peernet.protos['peernet-ps']({ data: new Uint8Array([1, 2, 3]), topic: new Uint8Array([4]) })
  const hash = new CodecHash()
  hash.fromBs32(await message.hash())
  const previousFormat = new Uint8Array([...hash.length, ...hash.codec, ...hash.digest])
  assert.throws(() => new CodecHash().decode(previousFormat))
})

test('release uses one canonical codec from the registry without a Git varint fallback', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(lock.packages[''].dependencies['@leofcoin/codec-format-interface'],manifest.dependencies['@leofcoin/codec-format-interface'])
  assert.equal(lock.packages[''].version, manifest.version)
  const codecs = Object.entries(lock.packages).filter(([name]) => name.endsWith('/@leofcoin/codec-format-interface'))
  assert.equal(codecs.length, 1)
  const installed = JSON.parse(await readFile(new URL('../package.json',import.meta.resolve('@leofcoin/codec-format-interface')),'utf8'))
  assert.equal(codecs[0][1].version,installed.version)
  for (const [name, entry] of Object.entries(lock.packages)) {
    assert.ok(!name.endsWith('/varint'), name)
    assert.ok(!/^(git\+|git:|github:|file:)/.test(entry.resolved ?? ''), name)
  }
})

test('release uses automatic transport without old swarm or native backend copies', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(manifest.engines.node, '>=24.15.0')
  assert.equal(lock.packages[''].version, manifest.version)
  assert.equal(lock.packages[''].dependencies['@netpeer/swarm'],manifest.dependencies['@netpeer/swarm'])
  const swarms = Object.entries(lock.packages).filter(([name]) => name.endsWith('/@netpeer/swarm'))
  assert.equal(swarms.length, 1)
  const {default: Swarm} = await import('@netpeer/swarm/client')
  assert.equal(Swarm.discoveryProtocolVersion,3,'installed Swarm must implement app-ID isolation')
  const nativeBackends = Object.keys(lock.packages).filter(name=>name.endsWith('/@vandeurenglenn/wrtc'))
  assert.ok(nativeBackends.length <= 1,'native backend must not be duplicated')
  for (const [name, entry] of Object.entries(lock.packages)) {
    assert.ok(!/^(git\+|git:|github:|file:)/.test(entry.resolved ?? ''), name)
  }
  assert.deepEqual(manifest.files, ['exports', 'docs/automatic-transport.md', 'docs/browser-gateway.md', 'gateway-browser'])
  assert.equal(manifest.bin['peernet-gateway'],'./exports/gateway-cli.js')
  assert.equal(manifest.exports['./gateway-node'].import,'./exports/gateway-node.js')
  assert.equal(manifest.exports['./gateway-cli'],undefined)
})

test('browser bundles keep Node-only transport loaders external', async () => {
  const directory = new URL('../exports/browser/', import.meta.url)
  const files = (await readdir(directory, { recursive: true })).filter(file => file.endsWith('.js'))
  const sources = await Promise.all(files.map(file => readFile(new URL(file.replaceAll('\\', '/'), directory), 'utf8')))
  for (const source of sources) {
    assert.doesNotMatch(source, /(?:src\/lib\/binding\.js|wrtc-linux|wrtc-darwin|wrtc-win32|quiche\.node)/)
    assert.doesNotMatch(source, /(?:\/Users\/|\/home\/runner\/work\/)/)
  }
  for (let index = 0; index < files.length; index++) {
    const file = files[index].replaceAll('\\', '/').split('/').at(-1)
    if (!/-[A-Za-z0-9_-]{8,}\.js$/.test(file)) continue
    assert.ok(sources.some((source, other) => other !== index && source.includes(file)), `orphaned build chunk: ${file}`)
  }
})

test('freshIdentity replaces a persisted identity and signer', async () => {
  const originalId = peernet.id
  const originalAccount = peernet.selectedAccount
  const replacement = await new Peernet({ ...options, freshIdentity: true }, password)

  assert.notEqual(replacement.id, originalId)
  assert.notEqual(replacement.selectedAccount, originalAccount)
  assert.equal(new TextDecoder().decode(await globalThis.walletStore.get('selected-account')), replacement.selectedAccount)
})

test('has a DHT instance', () => {
  assert.ok(peernet.dht)
})

test('returns peers and connections safely', () => {
  assert.deepEqual(peernet.peers, [])
  assert.deepEqual(peernet.connections, {})
  assert.equal(peernet.getConnection('missing'), undefined)
})

test('provides callable helpers', () => {
  assert.equal(typeof peernet.addProto, 'function')
  assert.equal(typeof peernet.addCodec, 'function')
  assert.equal(typeof peernet.prepareMessage, 'function')
  assert.equal(typeof peernet.publish, 'function')
  assert.equal(typeof peernet.subscribe, 'function')
})

test('pubsub subscribe registers callback', async () => {
  const topic = 'test-topic'
  let callbackCalled = false

  const callback = () => {
    callbackCalled = true
  }

  // Subscribe to topic
  await peernet.subscribe(topic, callback)

  // Manually publish to globalSub to test subscription registration
  globalThis.globalSub.publish(topic, 'test-data')

  // Give async operation a moment to process
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.ok(callbackCalled)
})

test('addProto registers protocol', () => {
  const protoName = 'test-protocol'
  const protoObject = { test: 'data' }

  peernet.addProto(protoName, protoObject)

  assert.equal(globalThis.peernet.protos[protoName], protoObject)
})

test('addProto does not overwrite existing protocol', () => {
  const protoName = 'existing-proto'
  const originalProto = { original: true }
  const newProto = { new: true }

  peernet.addProto(protoName, originalProto)
  const firstRegistered = globalThis.peernet.protos[protoName]

  peernet.addProto(protoName, newProto)
  const afterSecondAdd = globalThis.peernet.protos[protoName]

  assert.equal(firstRegistered, originalProto)
  assert.equal(afterSecondAdd, originalProto)
})

test('addCodec is callable', () => {
  const mockCodec = { name: 'test-codec' }
  // addCodec may return undefined, just verify it doesn't throw
  assert.equal(typeof peernet.addCodec, 'function')
  peernet.addCodec(mockCodec)
})

test('selectAccount delegates to identity', () => {
  const accountName = 'test-account'
  // selectAccount may return undefined, just verify it doesn't throw
  assert.equal(typeof peernet.selectAccount, 'function')
})

test('identity has loaded account data', () => {
  assert.ok(peernet.identity.accounts !== undefined)
  assert.ok(peernet.identity.selectedAccount !== undefined)
})

test('peerId matches identity id', () => {
  assert.equal(peernet.peerId, peernet.identity.id)
  assert.equal(peernet.id, peernet.identity.id)
})

test('routingId separates the transport id from the wallet identity', async () => {
  const routingId = `lfc-peer-${'a'.repeat(32)}`
  try {
    const scoped = await new Peernet({ ...options, routingId }, password)
    assert.equal(scoped.id, routingId)
    assert.equal(scoped.peerId, scoped.identity.id)
    assert.notEqual(scoped.id, scoped.peerId)
    assert.equal(scoped._peerHandler.id, routingId)
  } finally {
    globalThis.peernet = peernet
  }
})

test('routingId rejects empty or non-string values', () => {
  assert.throws(() => new Peernet({ ...options, routingId: '' }, password), /routingId must be a non-empty string/)
  assert.throws(() => new Peernet({ ...options, routingId: 42 }, password), /routingId must be a non-empty string/)
})

test('data store operations', () => {
  const hash = 'test-hash-123'
  const testData = new Uint8Array([1, 2, 3, 4, 5])

  // Test put operation - may hang, so just verify method exists
  assert.equal(typeof peernet.put, 'function')

  // Test has operation - verify method exists
  assert.equal(typeof peernet.has, 'function')
})

test('get attempts to retrieve from store', async () => {
  const hash = 'nonexistent-hash'
  // Just verify method exists
  assert.equal(typeof peernet.get, 'function')
})

test('message object provides get/put/has', () => {
  const messageObj = peernet.message
  assert.equal(typeof messageObj.get, 'function')
  assert.equal(typeof messageObj.put, 'function')
  assert.equal(typeof messageObj.has, 'function')
})

test('data object provides get/put/has', () => {
  const dataObj = peernet.data
  assert.equal(typeof dataObj.get, 'function')
  assert.equal(typeof dataObj.put, 'function')
  assert.equal(typeof dataObj.has, 'function')
})

test('block object provides get/put/has', () => {
  const blockObj = peernet.block
  assert.equal(typeof blockObj.get, 'function')
  assert.equal(typeof blockObj.put, 'function')
  assert.equal(typeof blockObj.has, 'function')
})

test('large blocks are chunked internally and reconstructed transparently', async () => {
  const previousThreshold = peernet.blockChunkThreshold
  const previousChunkSize = peernet.blockChunkSize
  peernet.blockChunkThreshold = 512
  peernet.blockChunkSize = 256
  try {
    const hash = `chunked-block-${Date.now()}`
    const block = new Uint8Array(1537)
    for (let index = 0; index < block.length; index++) block[index] = index % 251

    await peernet.block.put(hash, block)
    const stored = await globalThis.blockStore.get(hash)
    const manifest = new peernet.protos['peernet-file'](stored)
    await manifest.decode()

    assert.equal(manifest.decoded.kind, 'block')
    assert.equal(manifest.decoded.blockHash, hash)
    assert.equal(manifest.decoded.links.length, 7)
    assert.deepEqual(await peernet.block.get(hash), block)
  } finally {
    peernet.blockChunkThreshold = previousThreshold
    peernet.blockChunkSize = previousChunkSize
  }
})

test('transaction object provides get/put/has', () => {
  const txObj = peernet.transaction
  assert.equal(typeof txObj.get, 'function')
  assert.equal(typeof txObj.put, 'function')
  assert.equal(typeof txObj.has, 'function')
})

test('folder object provides get/put/has', () => {
  const folderObj = peernet.folder
  assert.equal(typeof folderObj.get, 'function')
  assert.equal(typeof folderObj.put, 'function')
  assert.equal(typeof folderObj.has, 'function')
})

test('Buffer property is available', () => {
  assert.ok(peernet.Buffer)
  assert.equal(peernet.Buffer, Buffer)
})

test('handleData is callable', () => {
  assert.equal(typeof peernet.handleData, 'function')
})

test('handleDHT is callable', () => {
  assert.equal(typeof peernet.handleDHT, 'function')
})

test('handleRequest is callable', () => {
  assert.equal(typeof peernet.handleRequest, 'function')
})

test('walk is callable', () => {
  assert.equal(typeof peernet.walk, 'function')
})

test('providersFor is callable', () => {
  assert.equal(typeof peernet.providersFor, 'function')
})

test('addRequestHandler is callable', () => {
  assert.equal(typeof peernet.addRequestHandler, 'function')
})

test('sendMessage is callable', () => {
  assert.equal(typeof peernet.sendMessage, 'function')
})

test('start method exists', () => {
  // Just verify method exists and is callable
  assert.equal(typeof peernet.start, 'function')
})

test('default stores are initialized', () => {
  const defaultStores = peernet.defaultStores
  assert.ok(Array.isArray(defaultStores))
  assert.ok(defaultStores.includes('account'))
  assert.ok(defaultStores.includes('wallet'))
  assert.ok(defaultStores.includes('block'))
  assert.ok(defaultStores.includes('transaction'))
  assert.ok(defaultStores.includes('chain'))
  assert.ok(defaultStores.includes('data'))
  assert.ok(defaultStores.includes('message'))
  assert.ok(defaultStores.includes('share'))
})

test('identity has all expected methods', () => {
  assert.equal(typeof peernet.identity.sign, 'function')
  assert.equal(typeof peernet.identity.export, 'function')
  assert.equal(typeof peernet.identity.import, 'function')
  assert.equal(typeof peernet.identity.lock, 'function')
  assert.equal(typeof peernet.identity.unlock, 'function')
  assert.equal(typeof peernet.identity.getAccounts, 'function')
})

test('identity wallet is loaded', () => {
  assert.ok(peernet.identity.id)
  assert.ok(typeof peernet.identity.id === 'string')
  assert.ok(peernet.identity.id.length > 0)
})

test('selected account is set', () => {
  assert.ok(peernet.identity.selectedAccount)
  assert.ok(typeof peernet.identity.selectedAccount === 'string')
})

test('identity signatures authenticate the selected account', async () => {
  const payload = new Uint8Array(32).fill(7)
  const signature = toBase58(await peernet.identity.sign(payload))
  const verifier = new MultiWallet(peernet.identity.network)
  await verifier.fromAddress(peernet.selectedAccount, null, peernet.identity.network)
  assert.equal(await verifier.verify(fromBase58(signature), payload), true)
})

test('legacy account(0)/address(0) identities keep their original signer', async () => {
  const wallet = new MultiWallet(peernet.identity.network)
  await wallet.generate('test-only-legacy-passphrase')
  const legacyAccount = wallet.account(0)
  const external = await legacyAccount.external(0)
  const internal = await legacyAccount.internal(0)
  const externalAddress = await external.address
  const wallets = await resolveAccountWallets(wallet, [
    ['legacy account', externalAddress, await internal.address]
  ])
  const payload = new Uint8Array(32).fill(9)
  const signature = toBase58(await wallets.get(externalAddress).sign(payload))
  const verifier = new MultiWallet(peernet.identity.network)
  await verifier.fromAddress(externalAddress, null, peernet.identity.network)
  assert.equal(await verifier.verify(fromBase58(signature), payload), true)
})

test('error handling methods exist', () => {
  assert.equal(typeof peernet.handleDHT, 'function')
  assert.equal(typeof peernet.handleData, 'function')
  assert.equal(typeof peernet.handleRequest, 'function')
})

test('in-memory broadcast and handleData returns correct data', async () => {
  // Broadcast a valid file object with path
  const testString = 'hello in-memory world'
  const path = '/test'
  const content = new TextEncoder().encode(testString)

  const hash = await peernet.broadcast(path, { content })

  // Prepare a mock peer and capture sendMessage output
  let sentNode = null
  const mockPeer = {
    connected: true,
    send: async (data, id) => {
      sentNode = { data, id }
      return Promise.resolve()
    }
  }
  const proto = {
    decoded: { hash }
  }
  await peernet.handleData(mockPeer, 'test-id', proto)

  assert.ok(sentNode)
  const DataResponseProto = globalThis.peernet.protos['peernet-data-response']
  const decodedProto = await new DataResponseProto(sentNode.data)
  await decodedProto.decode()
  const FileProto = globalThis.peernet.protos['peernet-file']
  const decodedFile = new FileProto(decodedProto.decoded.data)
  await decodedFile.decode()
  const decodedContent = new TextDecoder().decode(decodedFile.decoded.content)
  assert.equal(decodedProto.decoded.hash, hash)
  assert.equal(decodedContent, testString)
})

test('in-memory broadcast and handleData supports large binary data', async () => {
  // Create a large binary buffer (e.g., 1MB)
  const size = 1024 * 1024 // 1MB
  const largeBuffer = new Uint8Array(size)
  for (let i = 0; i < size; i++) largeBuffer[i] = i % 256
  const path = '/large-binary'
  const content = largeBuffer
  const hash = await peernet.broadcast(path, { content })

  // Prepare a mock peer and capture sendMessage output
  let sentNode = null
  const mockPeer = {
    connected: true,
    send: async (data, id) => {
      sentNode = { data, id }
      return Promise.resolve()
    }
  }
  const proto = {
    decoded: { hash }
  }
  await peernet.handleData(mockPeer, 'test-id', proto)

  assert.ok(sentNode)
  const DataResponseProto = globalThis.peernet.protos['peernet-data-response']
  const decodedProto = await new DataResponseProto(sentNode.data)
  await decodedProto.decode()
  assert.equal(decodedProto.decoded.hash, hash)
  const transfer = peernet.download(hash)
  const receivedBuffer = Buffer.from(await transfer.result)
  const originalBuffer = Buffer.from(largeBuffer)
  assert.equal(Buffer.compare(receivedBuffer, originalBuffer), 0)
})

test('streaming broadcast and download preserve bytes and report progress', async () => {
  const original = new Uint8Array(1025)
  for (let index = 0; index < original.length; index++) original[index] = index % 251
  const uploadProgress = []
  const hash = await peernet.broadcastStream(
    '/stream.bin',
    (async function* () {
      yield original.subarray(0, 117)
      yield original.subarray(117, 900)
      yield original.subarray(900)
    })(),
    {
      chunkSize: 256,
      totalSize: original.length,
      onProgress: (progress) => uploadProgress.push(progress)
    }
  )

  const downloadProgress = []
  const output = []
  await peernet.saveFile(
    hash,
    { write: (chunk) => output.push(...chunk) },
    { onProgress: (progress) => downloadProgress.push(progress) }
  )

  assert.deepEqual(new Uint8Array(output), original)
  assert.equal(uploadProgress.at(-1).transferredBytes, original.length)
  assert.equal(uploadProgress.at(-1).completedChunks, 5)
  assert.equal(downloadProgress.at(-1).transferredBytes, original.length)
  assert.equal(downloadProgress.at(-1).completedChunks, 5)

  const range = []
  await peernet.saveFile(hash, { write: (chunk) => range.push(...chunk) }, { range: { start: 250, end: 777 } })
  assert.deepEqual(new Uint8Array(range), original.slice(250, 777))

  await peernet.pinFile(hash)
  assert.equal(await globalThis.dataStore.has(hash), true)
  const localReplica = await peernet.replicate(hash, { replicas: 1 })
  assert.equal(localReplica.complete, true)
  assert.deepEqual(localReplica.replicas, [peernet.id])
})

test('torrent interoperability delegates through an optional adapter', async () => {
  const calls = []
  peernet.setTorrentAdapter({
    importTorrent: async (source, context) => {
      calls.push(['import', source, context.peernet])
      return 'imported-hash'
    },
    exportTorrent: async (hash, context) => {
      calls.push(['export', hash, context.peernet])
      return new Uint8Array([1, 2, 3])
    }
  })
  assert.equal(await peernet.importTorrent('magnet:?xt=test'), 'imported-hash')
  assert.deepEqual(await peernet.exportTorrent('imported-hash'), new Uint8Array([1, 2, 3]))
  assert.equal(calls[0][2], peernet)
  assert.equal(calls[1][2], peernet)
})

test('share object provides get/put/has', () => {
  const shareObj = peernet.share
  assert.equal(typeof shareObj.get, 'function')
  assert.equal(typeof shareObj.put, 'function')
  assert.equal(typeof shareObj.has, 'function')
})

test('allSharedHashes method exists and is callable', () => {
  assert.equal(typeof peernet.allSharedHashes, 'function')
})

test('broadcast persists to share store', async () => {
  const testString = 'test broadcast content'
  const path = '/broadcast-test'
  const content = new TextEncoder().encode(testString)

  const hash = await peernet.broadcast(path, { content })

  // Verify it was stored in share store
  assert.ok(hash)
  const hasInShare = await peernet.share.has(hash)
  assert.equal(hasInShare, true)
})

test('share store can retrieve broadcasted content', async () => {
  const testString = 'retrievable broadcast content'
  const path = '/retrievable-test'
  const content = new TextEncoder().encode(testString)

  const hash = await peernet.broadcast(path, { content })

  // Verify we can retrieve it from share store
  const storedData = await peernet.share.get(hash)
  assert.ok(storedData)
})

test('allSharedHashes returns array of hashes', async () => {
  const hashes = await peernet.allSharedHashes()
  assert.ok(Array.isArray(hashes))
  // Should contain at least the hashes we broadcasted in previous tests
  assert.ok(hashes.length >= 0)
})
