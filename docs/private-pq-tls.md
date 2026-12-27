# Experimental direct pinned PQ transport (native Node only)

With the accompanying Swarm release exposing `@netpeer/swarm/pq-tls`, Peernet
can explicitly opt into a private, static pinned PQ TLS peer mesh using
`transport: {kind:'pq-tls', pqTls:{identity,listen,peers}}` and `stars:[]`.
The configuration is defined in Swarm's `docs/private-pq-tls.md`: caller-
provisioned self-signed ML-DSA-87 leaf certificates, matching local TLS key,
unique certificate subjects, exact peer certificate pins and fixed peer IDs/endpoints. The TLS identity
is independent of the Peernet wallet/account. Use only disposable test
credentials for these private loopback experiments.

This mode never selects the legacy Star client, WebRTC, WebTransport, a
circuit relay, IP/geolocation lookup or a local daemon for storage. It does
not support a browser. Missing compatible Swarm or incorrect native settings
are hard errors, not classical fallback. `nativePqTransportReady` becomes
true only after the native listener starts; authenticated live peers expose
`transportSecurity` with the native pinned profile. Readiness is not a claim
that there is already a live connection or that a public network is ready.

An explicit in-process `pqDiscoveryDirectory` option adds the signed lease
requirement in this same private mode. The directory must match the complete
namespace. Both Peernet and installed Swarm must expose
`pqLeaseAdmissionVersion === 1`; missing compatibility is a hard error.
The actual native connection exposes `leaseAdmission: 'trusted-directory-v1'`.
Invalid, expired, revoked or replaced leases prevent dialing/application
traffic and close active sessions. An ordinary renewal of the same pin and
endpoint can stay connected. The directory is local caller-provided trusted
policy; no public endpoints or automatic peer enrollment are enabled.

`npm run test:pq-tls` runs two real local Peernet processes with fresh
synthetic TLS certificates, separate storage roots, request/pubsub and content
fetch over the secure channel, and reconnection. It forbids every `fetch()`
call in fixture workers. This does not turn the existing public/browser
transport into PQ transport and does not authorize mainnet or deployment.

Native `pq-tls` now requires an explicit supplied identity provider; absence
fails before Peernet opens stores or constructs its classical convenience
identity. A supplied identity does not cause the legacy identity module to
be imported. The classical convenience identity is loaded lazily only for a
non-native configuration. Both Node and browser builds enforce the static
module closure boundary. This does not itself authenticate a ledger wallet:
the Chain PQ provider/genesis checks remain required. Legacy compatibility
packages are still distributed, but the explicit private PQ runtime can be
tested with legacy imports denied. See `test:pq-tls` for the missing-identity,
classical compatibility and native loopback regressions.
