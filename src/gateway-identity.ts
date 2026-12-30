/** Independent gateway routing credential. Never read a chain or wallet key. */
import {constants} from 'node:fs'
import {open,realpath} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {randomBytes} from 'node:crypto'

async function canonicalIdentity(path:string){
 const file=resolve(path)
 if(process.platform==='win32'||await realpath(dirname(file))!==dirname(file))throw Error('Gateway identity requires a canonical private POSIX path')
 return file
}
export async function readGatewaySeed(file:string){
 const path=await canonicalIdentity(file),handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const s=await handle.stat();if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||s.size!==32)throw Error('Expected owner-only gateway identity')
  const seed=await handle.readFile();if(seed.length!==32){seed.fill(0);throw Error('Identity changed')}return seed
 }finally{await handle.close()}
}
export async function createGatewaySeed(file:string){
 const path=await canonicalIdentity(file),seed=randomBytes(32)
 let handle
 try{handle=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);await handle.writeFile(seed);await handle.sync()
  const directory=await open(dirname(path),'r');try{await directory.sync()}finally{await directory.close()}
  return seed
 }catch(error){seed.fill(0);throw error}finally{await handle?.close()}
}
