// Synthetic local signature oracle; never invoke with real user keys.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const run=(args,input)=>execFileSync('openssl',args,{input,stdio:['pipe','pipe','pipe']})
const temp=fn=>{const dir=mkdtempSync(join(tmpdir(),'serotine-pq-sign-test-'));try{return fn((name,value)=>{const p=join(dir,name);writeFileSync(p,value,{mode:0o600});return p})}finally{rmSync(dir,{recursive:true,force:true})}}
function provider(algorithm,prefixHex,size){const prefix=Buffer.from(prefixHex,'hex');return {
 keygen(){const secretKey=run(['genpkey','-algorithm',algorithm]),der=run(['pkey','-pubout','-outform','DER'],secretKey);if(der.length!==size+prefix.length||!der.subarray(0,prefix.length).equals(prefix))throw Error('Unexpected public key DER');return {secretKey,publicKey:Uint8Array.from(der.subarray(prefix.length))}},
 sign(data,sk){return temp(write=>run(['pkeyutl','-sign','-rawin','-inkey',write('sk',sk),'-in',write('msg',data)]))},
 verify(sig,data,pk){return temp(write=>{try{run(['pkeyutl','-verify','-rawin','-pubin','-keyform','DER','-inkey',write('pk',Buffer.concat([prefix,pk])),'-in',write('msg',data),'-sigfile',write('sig',sig)]);return true}catch{return false}})}
}}
export const ml=provider('ML-DSA-87','30820a32300b060960864801650304031303820a2100',2592)
export const slh=provider('SLH-DSA-SHA2-256s','3050300b0609608648016503040318034100',64)
