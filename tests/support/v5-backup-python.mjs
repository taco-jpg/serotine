// Independent synthetic test oracle only. Python cryptography >= 46.
import {execFileSync} from 'node:child_process'
const program=`import sys,json
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
from cryptography.hazmat.primitives.ciphers.aead import AESGCMSIV
x=json.load(sys.stdin)
b=lambda n:bytes.fromhex(x[n])
if x['op']=='derive':
 p=x['params']; r=Argon2id(salt=b('salt'),length=p['dkLen'],iterations=p['t'],lanes=p['p'],memory_cost=p['m']).derive(b('pw'))
else:
 c=AESGCMSIV(b('key'));r=getattr(c,x['op'])(b('nonce'),b('data'),b('aad'))
print(r.hex())`
function call(op,fields){const x={op};for(const[k,v]of Object.entries(fields))x[k]=v instanceof Uint8Array?Buffer.from(v).toString('hex'):v;return new Uint8Array(Buffer.from(execFileSync('python3',['-c',program],{input:JSON.stringify(x),stdio:['pipe','pipe','pipe']}).toString().trim(),'hex'))}
export const pythonBackupProvider={derive:(pw,salt,params)=>call('derive',{pw,salt,params}),encrypt:(key,nonce,data,aad)=>call('encrypt',{key,nonce,data,aad}),decrypt:(key,nonce,data,aad)=>call('decrypt',{key,nonce,data,aad})}
