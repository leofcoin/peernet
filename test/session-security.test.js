import assert from 'node:assert/strict'
import test from 'node:test'
import Peernet from '../exports/peernet.js'

test('malformed PQ security configuration is rejected before creating stores or global identity', () => {
  const previous = globalThis.peernet
  for (const security of [null, {}, { mode: 'required-pq' }, { mode: 'required-pq', provider: { suite: 'classical' } }])
    assert.throws(() => new Peernet({ security }), /missing or unsupported/)
  assert.equal(globalThis.peernet, previous)
})
