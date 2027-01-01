// Experimental backup envelope, independent of account/session migration.
// RFC 9106 second recommended profile; RFC 8452 AES-256-GCM-SIV.
const enc=new TextEncoder(), MAX=16*1024*1024
const suite='Serotine research v5 Argon2id AES256GCMSIV'
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
function fromHex(s,n){if(typeof s!=='string'||s.length!==2*n||!/^[0-9a-f]+$/.test(s))throw Error('Invalid backup encoding');return Uint8Array.from(s.match(/../g),x=>parseInt(x,16))}
const exact=(o,ks)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k))
const params=Object.freeze({t:3,m:65536,p:4,dkLen:32})
const aad=(salt,nonce)=>enc.encode(JSON.stringify([suite,3,65536,4,32,salt,nonce]))
function passwordBytes(password){if(typeof password!=='string'||password.length<12||password.length>1024)throw Error('Invalid backup password');return enc.encode(password)}
export function createBackupCodec(provider){
  return Object.freeze({
    async seal(plain,password){
      if(!(plain instanceof Uint8Array)||plain.length>MAX)throw Error('Invalid backup size')
      const pw=passwordBytes(password),copy=Uint8Array.from(plain),salt=crypto.getRandomValues(new Uint8Array(16)),nonce=crypto.getRandomValues(new Uint8Array(12));let key
      try{key=await provider.derive(pw,salt,params);if(!(key instanceof Uint8Array)||key.length!==32)throw Error('Invalid provider key');const ct=await provider.encrypt(key,nonce,copy,aad(hex(salt),hex(nonce)));if(!(ct instanceof Uint8Array)||ct.length!==copy.length+16)throw Error('Invalid provider ciphertext');return {suite,salt:hex(salt),nonce:hex(nonce),ciphertext:hex(ct)}}finally{pw.fill(0);copy.fill(0);key?.fill(0)}
    },
    async open(envelope,password){
      const e={...envelope};if(!exact(e,['suite','salt','nonce','ciphertext'])||e.suite!==suite||typeof e.ciphertext!=='string'||e.ciphertext.length<32||e.ciphertext.length>(MAX+16)*2||e.ciphertext.length%2)throw Error('Invalid backup envelope')
      const salt=fromHex(e.salt,16),nonce=fromHex(e.nonce,12),ct=fromHex(e.ciphertext,e.ciphertext.length/2),pw=passwordBytes(password);let key
      try{key=await provider.derive(pw,salt,params);if(!(key instanceof Uint8Array)||key.length!==32)throw Error('Invalid provider key');const plain=await provider.decrypt(key,nonce,ct,aad(e.salt,e.nonce));if(!(plain instanceof Uint8Array)||plain.length!==ct.length-16)throw Error('Invalid provider plaintext');return plain}catch{throw Error('Backup authentication failed')}finally{pw.fill(0);key?.fill(0)}
    }
  })
}
