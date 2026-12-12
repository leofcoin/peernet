# Required PQ session integration (not deployment-ready)

Peernet accepts a trusted local `security: { mode: 'required-pq', provider }`
configuration and passes it only to Swarm, never to discovery metadata.
Invalid config is rejected before identity/store startup. When requested,
Swarm must expose `securityProtocolVersion === 1`; an older installed version
is rejected, not silently used as plaintext fallback. Default legacy behavior
is unchanged when no security config is given.

With a matching Swarm build including SPQ/1, create a session configuration
using the same Peernet class that will construct the node:

```js
const session = await Peernet.createPqSession(hostSeed, { allowExperimental: true })
const peer = await new Peernet({ ...options, routingId: session.routingId, security: session.security })
// On shutdown, close peer.client and call session.destroy().
```

Use an independent, persistent 32-byte random host seed from a private
credential store, not wallet key material. Clear the caller's buffer after use.
Never pass the seed in discovery options. The routing ID identifies the session
signer, not a validator. Destroying the signer does not close live connections.
Browser builds must be built against the new Swarm as well. A missing provider
is a startup error. SPQ/1 is experimental and unaudited; use only for isolated
testing. See Swarm's spq-handshake.md for protocol limits and assumptions.
