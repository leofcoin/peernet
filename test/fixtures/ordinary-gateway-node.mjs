import Peernet,{createNetwork} from '../../exports/peernet.js'
import {stat,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {homedir} from 'node:os'
const node=await new Peernet({
 network:createNetwork('4c430d82-2185-4037-aa62-6a8f48c8e97b','ordinary-fixture'),
 protocolVersion:'ordinary-v1',root:'.peernet-gateway-test',stars:[process.env.ORDINARY_STAR],
 transport:{kinds:['webtransport'],fallback:{enabled:true,order:['circuit'],connectTimeoutMs:500}},
 freshIdentity:true
},'synthetic ordinary Peernet fixture password')
const gatewayId=await node.browserGatewayPeerId(),seedPath=join(homedir(),node.root,'browser-gateway','routing.seed')
process.send({ready:true,ordinaryId:node.id,gatewayId,mode:(await stat(seedPath)).mode&0o777})
let gateway
process.on('message',async m=>{
 try{
  let result
  if(m.op==='start'){gateway=await node.startBrowserGateway({...m.options,allowLoopback:true});result={mode:gateway.mode,peerId:gateway.peerId,port:gateway.port}}
  else if(m.op==='stop'){await node.stopBrowserGateway();gateway=undefined;result=true}
  else if(m.op==='status')result={ordinaryPeers:Object.keys(node.connections),bwDown:node.bw.down,identity:await node.browserGatewayPeerId(),gateway:gateway?.stats()}
  else if(m.op==='close'){await node.close();result=true}
  else throw Error('Unknown fixture command')
  process.send({id:m.id,result},()=>{if(m.op==='close')process.disconnect?.()})
 }catch(error){process.send({id:m.id,error:String(error.message)})}
})
process.once('SIGTERM',()=>void node.close().finally(()=>process.disconnect?.()))
