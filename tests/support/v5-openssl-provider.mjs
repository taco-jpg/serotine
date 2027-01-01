// Independent local test oracle only; requires OpenSSL 3.5+. Never use with real keys.
import { execFileSync } from 'node:child_process'
import { mkdtempSync,writeFileSync,readFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createECDH,createHash } from 'node:crypto'
const kemPrefix=Buffer.from('30820632300b06096086480165030404030382062100','hex')
const dsaPrefix=Buffer.from('30820a32300b060960864801650304031303820a2100','hex')
function run(args,input){return execFileSync('openssl',args,{input,stdio:['pipe','pipe','pipe']})}
function temp(fn){const dir=mkdtempSync(join(tmpdir(),'serotine-synthetic-'));try{return fn((name,value)=>{const p=join(dir,name);writeFileSync(p,value,{mode:0o600});return p},name=>readFileSync(join(dir,name)),name=>join(dir,name))}finally{rmSync(dir,{recursive:true,force:true})}}
function keygen(alg,prefix,n){
  const secretKey=run(['genpkey','-algorithm',alg]),der=run(['pkey','-pubout','-outform','DER'],secretKey)
  if(der.length!==n+prefix.length||!der.subarray(0,prefix.length).equals(prefix))throw Error('Unexpected SPKI')
  return {publicKey:Uint8Array.from(der.subarray(prefix.length)),secretKey}
}
export function generateDeviceKey(){return keygen('ML-DSA-87',dsaPrefix,2592)}
// Independent CG/C2PRI combiner for the named draft instance, using OpenSSL
// primitives and independently random component keys; not seeded KAT conformance.
const combine=(pq,dh,ct,pk)=>{try{return new Uint8Array(createHash('sha3-256').update(pq).update(dh).update(ct).update(pk).update('MLKEM1024-P384').digest())}finally{pq.fill(0);dh.fill(0)}}
export const opensslProvider={
  keygen(){const pq=keygen('ML-KEM-1024',kemPrefix,1568),ec=createECDH('secp384r1');ec.generateKeys();const scalar=ec.getPrivateKey(),point=ec.getPublicKey();return {publicKey:Buffer.concat([pq.publicKey,point]),secretKey:{pq:pq.secretKey,scalar,point}}},
  encapsulate(pk){return temp((write,read,path)=>{
    const pub=write('pk.der',Buffer.concat([kemPrefix,pk.subarray(0,1568)]))
    run(['pkeyutl','-encap','-pubin','-keyform','DER','-inkey',pub,'-out',path('ct'),'-secret',path('ss')]);const pq=read('ss'),ct=read('ct'),ec=createECDH('secp384r1');ec.generateKeys();const point=ec.getPublicKey(),dh=ec.computeSecret(pk.subarray(1568));return {cipherText:Buffer.concat([ct,point]),sharedSecret:combine(pq,dh,point,pk.subarray(1568))}
  })},
  decapsulate(ct,sk){return temp((write,read,path)=>{
    run(['pkeyutl','-decap','-inkey',write('sk.pem',sk.pq),'-in',write('ct',ct.subarray(0,1568)),'-secret',path('ss')]);const pq=read('ss'),ec=createECDH('secp384r1');ec.setPrivateKey(sk.scalar);return combine(pq,ec.computeSecret(ct.subarray(1568)),ct.subarray(1568),sk.point)
  })},
  sign(data,sk){return temp((write)=>run(['pkeyutl','-sign','-rawin','-inkey',write('sk.pem',sk),'-in',write('msg',data)]))},
  verify(data,sig,pk){return temp(write=>{try{run(['pkeyutl','-verify','-rawin','-pubin','-keyform','DER','-inkey',write('pk.der',Buffer.concat([dsaPrefix,pk])),'-in',write('msg',data),'-sigfile',write('sig',sig)]);return true}catch{return false}})},
  destroy(sk){sk.pq.fill(0);sk.scalar.fill(0)}
}
