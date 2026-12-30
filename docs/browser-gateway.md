# Experimental Peernet browser gateway

**Draft release candidate 4.3.0-h3.3**: the gateway implementation was
rebased onto the independently published Swarm 0.12.2 recovery graph.
The gateway remains experimental and requires release qualification and
independent review before broad public use. This draft is not a deployed
service.

A volunteer runs a gateway node; an invited user runs their own Peernet client
node. The client exposes a loopback-only HTTPS CONNECT proxy and opens a
separate Chromium window, or an optional local Electron browser shell with an
address bar. The gateway connects only to a validated public numeric IP on
port 443. Ordinary browser TLS remains end to end to the destination website.
The discovery Star is not an HTTP proxy and there is no centralized gateway
service.

**Research/testnet foundation only:** SPQ/1 is experimental, not independently
audited. This does not guarantee anonymity, availability, protection under
censorship, or that a particular network can reach the Star, gateway, or
website. Do not treat it as a safe way to browse when discovery or use itself
could put a person at risk. There is no public relay enrollment.

## Prefer the normal running native node

No additional manual Peernet node or blockchain wallet is required. The
ordinary running native Peernet instance owns the optional gateway role. In
your existing node application, after normal startup:

```js
// 'node' is your already-running native Peernet instance.
const myInvitationId = await node.browserGatewayPeerId()
console.log(myInvitationId) // Exchange only this public routing ID.

// Volunteer exit, explicitly opt in to known client IDs:
await node.startBrowserGateway({mode:'exit',allowPeers:['<INVITED_CLIENT_ID>']})

// OR on the invited user's ordinary node:
const gateway = await node.startBrowserGateway({mode:'client',gateway:'<VOLUNTEER_GATEWAY_ID>'})
await gateway.openBrowser({url:'https://example.com'}) // installed Chrome/Chromium

// Host application owns the lifecycle:
await node.stopBrowserGateway() // leaves ordinary Peernet networking running
await node.close() // normal shutdown also closes its gateway/browser
```

The role uses the node's configured Stars by default; it creates a separate
private `browser-gateway/routing.seed` under the normal node's data root only
on explicit use. The ID persists across restarts without sharing chain or
wallet credentials. One role at a time; stop it before switching between a
client and an exit. The ordinary node remains active in either mode and
gateway payloads never enter its normal message codec handler.

The native host adapter `@leofcoin/peernet/gateway-node` exposes
`nodeGatewayPeerId(canonicalAbsoluteNodeRoot)` and
`startNodeBrowserGateway(canonicalAbsoluteNodeRoot, options)` for normal
Leofcoin H3 launcher integration. It uses the same process, independently
persisted routing identity, Stars and host shutdown lifecycle, without changing
ledger consensus. A browser-only node cannot host native egress.

## Standalone technical test (optional)

The commands below are a technical fixture/operator smoke path, not a second
manual node required for everyday use.

Requires Node.js 24.15+ (the exact Swarm 0.12.2 dependency), and a compatible
Star with discovery protocol v3. From this checkout:

```sh
npm ci
npm run build
mkdir -m 700 "$HOME/peernet-gateway-test"
node exports/gateway-cli.js identity --identity "$HOME/peernet-gateway-test/gateway.seed"
node exports/gateway-cli.js identity --identity "$HOME/peernet-gateway-test/client.seed"
```

Record the two displayed **peer IDs**, not the seed files. On two different
machines, each participant creates only their own identity and exchanges the
public peer ID over an already trusted channel. The 32-byte routing seed is
not the user's wallet or validator key. It is an owner-only file, not yet
password-encrypted; store it in a private directory on an encrypted device,
do not upload it, and rotate the identity if compromised.

Terminal 1, volunteer gateway, with the invited client's exact ID:

```sh
node exports/gateway-cli.js serve \
  --identity "$HOME/peernet-gateway-test/gateway.seed" \
  --allow '<CLIENT_PEER_ID>' --star 'wss://YOUR-APPROVED-STAR'
```

Terminal 2, invited user, with the gateway's exact ID:

```sh
node exports/gateway-cli.js proxy \
  --identity "$HOME/peernet-gateway-test/client.seed" \
  --gateway '<GATEWAY_PEER_ID>' --star 'wss://YOUR-APPROVED-STAR' --port 19191
```

Test the HTTPS tunnel, with ordinary certificate validation, using:

```sh
curl --proxy http://127.0.0.1:19191 https://example.com
```

The proxy binds **only** 127.0.0.1. Do not expose it through a public interface,
container port forwarding, SSH reverse forwarding, or shared multi-user host.
The peer allowlist is mandatory and capped. Re-run the gateway with a new
allowlist to revoke an invitation and close old streams. A local process with
access to the loopback proxy can use the invited client identity; OS-level
local process isolation is assumed.

### Local browser window

Instead of terminal 2's `proxy` command, start a dedicated Chromium app window:

```sh
node exports/gateway-cli.js browser \
  --identity "$HOME/peernet-gateway-test/client.seed" \
  --gateway '<GATEWAY_PEER_ID>' --star 'wss://YOUR-APPROVED-STAR' \
  --chrome '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  --url 'https://example.com'
```

The optional Electron address-bar/WebContentsView shell is an **unqualified prototype**; its native runtime could not complete local GUI startup during testing. The verified default is isolated Chrome/Chromium. Electron is not included in the Peernet dependency graph. To evaluate the prototype with your already installed runtime:

```sh
node exports/gateway-cli.js browser \
  --identity "$HOME/peernet-gateway-test/client.seed" \
  --gateway '<GATEWAY_PEER_ID>' --star 'wss://YOUR-APPROVED-STAR' \
  --electron '/path/to/Electron.app/Contents/MacOS/Electron' \
  --url 'https://example.com'
```

The prototype Electron toolbar is a local, trusted renderer; the remote page uses an
independent in-memory session and sandboxed WebContentsView, with context
isolation, no Node integration or remote preload. Its fixed proxy is set before
navigation. No certificate bypass, external navigation handoff, popup, download,
camera, microphone, location or other requested permissions. The toolbar
offers address input, back, forward and reload. HTTPS redirects are permitted;
insecure navigation and non-HTTPS network requests are blocked.

Chromium uses a temporary dedicated profile and fixed proxy, disables QUIC
and non-proxied WebRTC UDP and disables ordinary local DNS. Both browser modes
close their client node when the browser exits and attempt to remove their
temporary profile. Chromium is a separate app window, not an embedded view.
Browser and OS network behavior is complex: these settings are not an anonymity
or leak-proofing guarantee. Do not reuse a regular signed-in browser profile.

A normal hosted web page cannot open a local native TCP tunnel or safely
embed arbitrary websites in an iframe (site framing and origin restrictions).
The native client is required. There is no server-side HTML rewriting, injected
remote JavaScript, or TLS interception.

## Egress and resource limits

- Dedicated stable application UUID and protocol version, independent of wallet,
  validator, file-sharing and ordinary Peernet namespaces.
- Required authenticated Swarm PQ sessions and exact invited routing IDs only.
  No plaintext, direct destination fallback or silent substitution of a gateway.
- CONNECT authority is canonical ASCII DNS, IPv4, or bracketed IPv6 on port 443.
  Non-443, non-CONNECT and malformed requests are denied. DNS answers must all
  be public; the chosen numeric address is pinned for the TCP connection. No
  second hostname lookup. Private, loopback, link-local, carrier NAT, multicast,
  documentation, IPv6 mapped/unique-local and other reserved address ranges
  are rejected. Use ordinary network firewall rules as an additional independent
  restriction against local resources or public-IP-addressed internal services.
- The first bytes must be a TLS ClientHello. TLS payloads are opaque: this
  cannot cryptographically prove the encrypted application protocol is HTTP
  without terminating TLS. The gateway sees target hostname/IP, timing and
  encrypted traffic size, and the website sees the gateway's public IP. The
  implementation does not print browsing hostnames, paths or decrypted data.
  Operators, DNS resolvers, Stars, destination sites or malicious software may
  independently observe metadata. Do not confuse PQ transport with anonymity.
- At most 24 gateway streams total, 8 per invited client, 16 KiB application
  payload per frame, 128 KiB per socket queue with backpressure, 32 MiB combined
  traffic per stream and 128 MiB per client per gateway process. Bounded request
  rate (160/sec), 16 concurrent handlers per peer and 64 global, 10s operation
  timeout, 60s idle and 20 minute maximum tunnel duration. Long downloads/high
  fan-out sites may fail intentionally under these research limits.
- A lost peer, malformed sequence, resource limit or network error closes
  the stream. No unchecked retry or fallback; reload to open a new tunnel.
  No traffic contents persisted. Browser cookies/storage are isolated in the
  temporary browser profile or in-memory session.

The gateway is a personal opt-in egress service. Consent and risk of operating
a public-IP egress node remain with its volunteer owner; independent security,
privacy, abuse, legal and operational review is required before broad public
service. There is no claim of working from any particular restricted network.

## Verification

`npm run test:gateway` runs local isolated real Swarm/SPQ peers and a synthetic
TLS server, verifies certificate hostname and trust, unauthorized clients,
private/malformed/non-443 and non-TLS traffic, concurrent limit and cleanup.
Test-only synthetic egress injection is under `test/fixtures/`, never packed or
exposed by the normal API. Set `CHROME_BIN` to an installed executable for
a real Chromium rendering check. Set `PEERNET_GATEWAY_PUBLIC_TEST=1` to opt
into a real public HTTPS request to example.com through the production CLI
gateway (no egress injection). Optional `ELECTRON_BIN` attempts the embedded browser shell qualification using a test-only loopback debugger; this remains a separate unqualified prototype gate.

## Certified-contract access (experimental, native host API)

The normal node can opt into a separate wallet-owned gateway application
namespace, scoped to the exact certified H3 chain ID. Static routing invitations
are still supported on their original application network, but the two modes
must not be mixed. No discovery relay or routing ID grants authority in
contract mode. A wallet owner is selected by its compact `lfc:` address;
the independent gateway routing identity is never published in chain state.

The native host imports `startNodeBrowserGateway` from
`@leofcoin/peernet/gateway-node` and passes a private canonical node root.
Contract access is explicit and requires all of:

- `owner`: compact owner wallet address; `chainId`: exact pinned H3 chain.
- `prove({role,localPeer,remotePeer,challenge})`: owner/client wallet creates
  the domain-separated ML-DSA-87 proof for the exact local signer, authenticated
  remote verifier and fresh 64-byte challenge, bound to chain and owner.
- `verify({role,localPeer,remotePeer,challenge,proof})`: verifies the peer's
  wallet proof and returns its derived, authenticated compact wallet address,
  or undefined. Here the signer is **remotePeer** and verifier is
  **localPeer**. Proofs are exactly 7,219 bytes (2,592 public key + 4,627
  signature), never a seed, secret key or reusable bearer token.
- `stillAllowed(account)`: returns true only for the current unexpired grant
  and owner registration in **fresh, independently certified** state on the
  exact chain. Required in both modes. Unknown, stale, errors or timeouts deny.
- Client additionally supplies its own `account`. Exit does not supply an
  account field; its wallet is `owner`.

```ts
await startNodeBrowserGateway(root, {
  mode: 'exit', stars, contractAccess: ownerCallbacks
})
await startNodeBrowserGateway(root, {
  mode: 'client', stars, contractAccess: { ...clientCallbacks, account },
  port: 0
})
```

Callback state and key custody belong to the normal certified-chain node, not
Peernet. The latter sees no wallet secrets. The owner proves itself first;
the requesting client then proves itself against a distinct one-use challenge
on the same authenticated required-PQ session. Challenge state is bounded and
expires after ten seconds. Discovery tries at most 48 authenticated candidate
connections in small groups; reconnect or expired authentication requires a
fresh proof. The provider checks permissions on every frame, closes revoked
or stale sessions and periodically fails closed on unchecked authorizations.
Existing stream, byte, rate and local HTTPS CONNECT limits still apply with
account-scoped budgets in contract mode. No open proxy, direct fallback,
backend, certificate bypass, or assertion of public anonymity.

The focused `npm run test:gateway` suite uses separate real authenticated PQ
peer processes and genuine ML-DSA-87 signatures, wrong-owner/peer/chain/replay
and revoked/stale callback tests, a test-only pinned local TLS fixture and
standard legacy gateway checks. End-to-end authorization against consensus
state must also be qualified in the normal Leofcoin node before deployment.
