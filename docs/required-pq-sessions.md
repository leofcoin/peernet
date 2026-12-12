# Required PQ session integration (not deployment-ready)

Peernet accepts a trusted local `security: { mode: 'required-pq', provider }`
configuration and passes it only to Swarm, never to discovery metadata.
Invalid config is rejected before identity/store startup. When requested,
Swarm must expose `securityProtocolVersion === 1`; an older installed version
is rejected, not silently used as plaintext fallback. Default legacy behavior
is unchanged when no security config is given.

This is integration plumbing only. It does not create cryptographic keys,
implement a reviewed handshake, select a trust policy or make an application
post-quantum secure. No concrete PQ provider is included. Do not release a
server-wide PQ upgrade on this basis. Swarm's required-session documentation
specifies the provider and review requirements; Leofcoin's network activation
guard must remain until the actual provider and multi-node tests are complete.
