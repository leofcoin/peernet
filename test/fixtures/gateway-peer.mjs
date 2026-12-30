/** Synthetic HTTPS fixture. Never included in the published files. The
 * gateway's actual public-IP check is preserved; only the final TCP dial
 * for one pinned synthetic IP is redirected to an isolated local TLS server. */
import {readFile} from 'node:fs/promises'
import {createConnection} from 'node:net'
import {once} from 'node:events'
import {createPqSessionIdentity,createPqSessionProvider} from '@netpeer/swarm/pq-session'
import {serveGatewayCore} from '../../src/gateway-core.js'
import {resolvePublic443} from '../../src/gateway-policy.js'
const seed=await readFile(process.env.GATEWAY_TEST_SEED)
const identity=createPqSessionIdentity(seed);seed.fill(0)
const provider=createPqSessionProvider({identity,allowExperimental:true})
const session={routingId:provider.peerId,security:{mode:'required-pq',provider}}
const allowed=JSON.parse(process.env.GATEWAY_TEST_PEERS)
const server=await serveGatewayCore({session,stars:[process.env.GATEWAY_TEST_STAR],allowPeers:allowed,allowLoopback:true},
 authority=>resolvePublic443(authority,async(host)=>{if(host!=='example.org.')throw Error('Synthetic host only');return [{address:'93.184.216.34',family:4}]}),
 async target=>{if(target.address!=='93.184.216.34'||target.family!==4||target.port!==443)throw Error('Synthetic egress denied');const socket=createConnection({host:'127.0.0.1',port:Number(process.env.GATEWAY_TEST_HTTPS_PORT),allowHalfOpen:true});await once(socket,'connect');return socket})
process.send({ready:server.peerId})
process.on('message',m=>{if(m==='stats')process.send({stats:server.stats()})})
const stop=async()=>{await server.close();identity.destroy();process.disconnect?.()}
process.once('SIGTERM',()=>void stop())
