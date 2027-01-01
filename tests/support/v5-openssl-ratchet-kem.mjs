// Independent synthetic fixture only, never use with actual user secrets.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const prefix=Buffer.from('30820632300b06096086480165030404030382062100','hex')
const run=(args,input)=>execFileSync('openssl',args,{input,stdio:['pipe','pipe','pipe']})
function temp(fn){const dir=mkdtempSync(join(tmpdir(),'serotine-ratchet-test-'));try{return fn((name,value)=>{const p=join(dir,name);writeFileSync(p,value,{mode:0o600});return p},name=>readFileSync(join(dir,name)),name=>join(dir,name))}finally{rmSync(dir,{recursive:true,force:true})}}
export const opensslRatchetKem={
 keygen(){const sk=run(['genpkey','-algorithm','ML-KEM-1024']),der=run(['pkey','-pubout','-outform','DER'],sk);if(der.length!==1568+prefix.length||!der.subarray(0,prefix.length).equals(prefix))throw Error('Unexpected public key encoding');return {publicKey:Uint8Array.from(der.subarray(prefix.length)),secretKey:sk}},
 encapsulate(pk){return temp((write,read,path)=>{run(['pkeyutl','-encap','-pubin','-keyform','DER','-inkey',write('pk',Buffer.concat([prefix,pk])),'-out',path('ct'),'-secret',path('ss')]);return {cipherText:read('ct'),sharedSecret:read('ss')}})},
 decapsulate(ct,sk){return temp((write,read,path)=>{run(['pkeyutl','-decap','-inkey',write('sk',sk),'-in',write('ct',ct),'-secret',path('ss')]);return read('ss')})},
}
