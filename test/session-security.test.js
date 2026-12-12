import assert from 'node:assert/strict'
import test from 'node:test'
import Peernet from '../exports/peernet.js'
import BrowserPeernet from '../exports/browser/peernet.js'
import { randomBytes } from 'node:crypto'
import Swarm from '@netpeer/swarm/client'

test('SPQ requires opt-in and a stable, separately provisioned routing key', async () => {
  const seed = randomBytes(32)
  for (const SDK of [Peernet, BrowserPeernet]) {
    await assert.rejects(SDK.createPqSession(seed), /opt-in/)
    await assert.rejects(SDK.createPqSession(seed.subarray(1), { allowExperimental: true }), /32-byte/)
    assert.equal(SDK.isPqSession({ security: { mode: 'required-pq' } }), false)
    if (Swarm.securityProtocolVersion !== 1) {
      await assert.rejects(SDK.createPqSession(seed, { allowExperimental: true }), /no plaintext fallback/)
      continue
    }
    const session = await SDK.createPqSession(seed, { allowExperimental: true })
    assert.equal(SDK.isPqSession(session), true)
    assert.ok(Object.isFrozen(session.security.provider))
    assert.throws(() => new SDK({ security: session.security, routingId: 'other' }), /must match/)
    const again = await SDK.createPqSession(seed, { allowExperimental: true })
    assert.equal(session.routingId, again.routingId)
    session.destroy()
    again.destroy()
    assert.equal(SDK.isPqSession(session), false)
  }
  seed.fill(0)
})

test('malformed PQ security configuration is rejected before creating stores or global identity', () => {
  const previous = globalThis.peernet
  for (const security of [null, {}, { mode: 'required-pq' }, { mode: 'required-pq', provider: { suite: 'classical' } }])
    assert.throws(() => new Peernet({ security }), /missing or unsupported/)
  assert.equal(globalThis.peernet, previous)
})
