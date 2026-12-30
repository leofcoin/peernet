/** Native egress boundary. DNS is performed exactly once per tunnel and all
 * results must be public; the chosen numeric address is used for TCP dialing. */
import {isIP,BlockList} from 'node:net'
import {lookup} from 'node:dns/promises'
import {domainToASCII} from 'node:url'

const denied4=new BlockList()
for(const [ip,bits] of [
 ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
 ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
 ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]
])denied4.addSubnet(ip,bits,'ipv4')
const global6=new BlockList();global6.addSubnet('2000::',3,'ipv6')
const denied6=new BlockList()
for(const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])denied6.addSubnet(ip,bits,'ipv6')

export function publicAddress(address){
 const family=isIP(address)
 if(family===4)return !denied4.check(address,'ipv4')
 if(family===6)return global6.check(address,'ipv6')&&!denied6.check(address,'ipv6')
 return false
}
export function parseHttpsAuthority(authority){
 if(typeof authority!=='string'||authority.length>260||!/^[\x21-\x7e]+$/.test(authority))throw Error('Target denied')
 let host
 const v6=/^\[([0-9a-fA-F:]+)\]:443$/.exec(authority)
 if(v6){host=v6[1];if(isIP(host)!==6)throw Error('Target denied')}
 else{
  const match=/^([A-Za-z0-9.-]+):443$/.exec(authority)
  if(!match)throw Error('Target denied')
  host=match[1].toLowerCase()
 }
 const family=isIP(host)
 if(family){if(!publicAddress(host))throw Error('Target denied');return {host,family}}
 if(v6||host.length>253||domainToASCII(host)!==host||!host.includes('.')||host.endsWith('.')||
    /^[0-9.]+$/.test(host)||!/[a-z]/.test(host.split('.').at(-1))||
    host.split('.').some(part=>!part||part.length>63||!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part))||
    /(?:^|\.)(?:localhost|local|internal|invalid|test|example|onion|lan|home|corp|arpa)$/.test(host))
  throw Error('Target denied')
 return {host,family:0}
}
export async function resolvePublic443(authority,resolver=lookup){
 const {host,family}=parseHttpsAuthority(authority)
 if(family)return {address:host,family,port:443}
 // Absolute DNS name prevents accidental use of the host's search suffix.
 const answers=await resolver(host+'.',{all:true,order:'verbatim'})
 if(!Array.isArray(answers)||!answers.length||answers.length>16||
    answers.some(x=>x.family!==isIP(x.address)||!publicAddress(x.address)))throw Error('Target denied')
 const {address,family:pinnedFamily}=answers[0]
 return {address,family:pinnedFamily,port:443}
}
