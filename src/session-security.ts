export const PQ_SESSION_SUITE = 'ML-KEM-1024/ML-DSA-87/HKDF-SHA512/AES-256-GCM/v1'

// Only the built-in provider can satisfy the stricter chain opt-in. Third-party
// providers remain available through the generic required-session API.
const sessions = new WeakSet<object>()
export type PqSession = {
  readonly routingId: string
  readonly security: Readonly<{ mode: 'required-pq'; provider: { readonly peerId: string; readonly suite: string } }>
  destroy(): void
}

export function isPqSession(value: unknown): value is PqSession {
  return typeof value === 'object' && value !== null && sessions.has(value)
}

export async function createPqSession(seed: Uint8Array, options: { allowExperimental: true }): Promise<PqSession> {
  if (options?.allowExperimental !== true || !(seed instanceof Uint8Array) || seed.length !== 32)
    throw new Error('SPQ/1 requires explicit experimental opt-in and a 32-byte routing seed')
  const material = new Uint8Array(seed)
  try {
    const { default: Client } = await import('@netpeer/swarm/client')
    if ((Client as any).securityProtocolVersion !== 1)
      throw new Error('Install Swarm with the required PQ session boundary; no plaintext fallback')
    const { createPqSessionIdentity, createPqSessionProvider } = await import('@netpeer/swarm/pq-session')
    const identity = createPqSessionIdentity(material)
    try {
      const provider = Object.freeze(createPqSessionProvider({ identity, allowExperimental: true }))
      const security = Object.freeze({ mode: 'required-pq' as const, provider })
      validateSessionSecurity(security)
      const session = Object.freeze({
        routingId: provider.peerId, security,
        destroy() { sessions.delete(session); identity.destroy() }
      })
      sessions.add(session)
      return session
    } catch (error) { identity.destroy(); throw error }
  } finally { material.fill(0) }
}

/** Local session provider configuration. Never populate this from discovery. */
export function validateSessionSecurity(security: unknown) {
  if (security === undefined) return
  const config = security as { mode?: unknown; provider?: { suite?: unknown; create?: unknown } }
  if (!config || config.mode !== 'required-pq' || config.provider?.suite !== PQ_SESSION_SUITE ||
      typeof config.provider.create !== 'function')
    throw new Error('Required PQ session provider is missing or unsupported')
  return security
}
