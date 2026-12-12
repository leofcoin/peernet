export const PQ_SESSION_SUITE = 'ML-KEM-1024/ML-DSA-87/HKDF-SHA512/AES-256-GCM/v1'

/** Local session provider configuration. Never populate this from discovery. */
export function validateSessionSecurity(security: unknown) {
  if (security === undefined) return
  const config = security as { mode?: unknown; provider?: { suite?: unknown; create?: unknown } }
  if (!config || config.mode !== 'required-pq' || config.provider?.suite !== PQ_SESSION_SUITE ||
      typeof config.provider.create !== 'function')
    throw new Error('Required PQ session provider is missing or unsupported')
  return security
}
