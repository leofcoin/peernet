// Separate processes mirror Peernet's single-realm globals. All identities and
// certificates in this fixture are disposable. No network fetches permitted.
globalThis.fetch=async()=>{throw new Error('native PQ fixture forbids all fetches')}
const {default:Peernet}=await import('../exports/peernet.js')
let net
const seen=[]
process.on('message',async ({id,command,input})=>{
  try {
    let value
    switch(command){
      case 'start': {
        const identity={id:input.peerId,selectedAccount:`synthetic-${input.peerId}`,async load(){},get accounts(){return Promise.resolve([])}}
        let pqDiscoveryDirectory
        if(input.leaseRoot){
          const {PqDiscoveryDirectory}=await import('@netpeer/swarm/pq-discovery')
          const {FilePqDiscoveryStore}=await import('@netpeer/swarm/pq-discovery-store')
          const remote=input.transport.pqTls.peers[0]
          pqDiscoveryDirectory=new PqDiscoveryDirectory({network:input.network,protocolVersion:input.protocolVersion,chainId:input.chainId},
            await FilePqDiscoveryStore.open(input.leaseRoot),
            {isTrustedPeer:(_,id)=>id===remote.peerId,authorizeEndpoint:(_,id,end)=>id===remote.peerId&&end.host===remote.host&&end.port===remote.port&&end.servername===remote.servername})
        }
        net=await new Peernet({network:input.network,protocolVersion:input.protocolVersion,chainId:input.chainId,
          stars:[],root:'.pq-peernet-fixture',autoStart:false,routingId:input.peerId,identity,transport:input.transport,pqDiscoveryDirectory})
        net.addRequestHandler('echo',requested=>new net.protos['peernet-response']({response:requested}))
        net.subscribe('pq-fixture-topic',data=>seen.push(Array.from(data)))
        await net.start();value=net.client.transportSecurity
        break
      }
      case 'peers': value=Object.keys(net.connections);break
      case 'request': value=Array.from(await net.request('echo',Uint8Array.from(input))??[]);break
      case 'publish': await net.publish(new TextEncoder().encode('pq-fixture-topic'),Uint8Array.from(input));value=true;break
      case 'seen': value=seen;break
      case 'put': await net.put(input.hash,Uint8Array.from(input.bytes),'data');value=true;break
      case 'get': value=Array.from(await net.get(input,'data')??[]);break
      case 'close': await net.client.close();value=true;break
      case 'reinit': await net.client.reinit();value=true;break
      case 'shutdown': await net?.client?.close();process.send({id,value:true},()=>process.exit(0));return
      default: throw new Error('unknown fixture command')
    }
    process.send({id,value})
  }catch(error){process.send({id,error:error.message})}
})
