// Research-only authenticated one-time KEM handshake. NOT PQXDH or a Triple Ratchet.
// The injected provider must implement the pinned hybrid KEM and ML-DSA-87.
// Trust resolution must verify device certification, revocation and current epoch.
const enc = new TextEncoder(), subtle = globalThis.crypto.subtle
const SUITE = 'Serotine research v5 MLKEM1024-P384 MLDSA87 HKDF512'
const text = (...x) => enc.encode(JSON.stringify([SUITE,...x]))
const hex = b => Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
const bytes = (x,n) => x instanceof Uint8Array && x.length===n
const unhex = (x,n) => {
  if(typeof x!=='string'||x.length!==2*n||!/^[0-9a-f]+$/.test(x)) throw Error('Invalid handshake encoding')
  return Uint8Array.from(x.match(/../g),s=>parseInt(s,16))
}
const fail = () => Error('Invalid, expired or consumed handshake')
const hash = async x => new Uint8Array(await subtle.digest('SHA-512',x))
const exact = (o,ks) => !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k))
const validDevice = d => !!d&&typeof d.uid==='string'&&/^s5:[0-9a-f]{128}$/.test(d.uid)&&typeof d.device==='string'&&/^[0-9a-f]{128}$/.test(d.device)&&Number.isSafeInteger(d.epoch)&&d.epoch>0
const identity = d => [d.uid,d.device,d.epoch]
const WINDOW = 300000, MAX_AGE = 86400000*7
const pkFields = ['suite','uid','device','epoch','id','kem','ratchet','issued','expires','signature']
const offerFields = ['suite','uid','device','epoch','prekey','ciphertext','issued','signature','confirmation']
const signedPrekey = p => text('prekey',...identity(p),p.id,p.kem,p.ratchet,p.issued,p.expires)
const signedOffer = (o,p,digest) => text('offer',...identity(o),...identity(p),digest,o.prekey,o.ciphertext,o.issued)
async function derive(shared,transcript) {
  if(!bytes(shared,32)) throw fail()
  const th = await hash(transcript), key = await subtle.importKey('raw',shared,'HKDF',false,['deriveBits'])
  const material = new Uint8Array(await subtle.deriveBits({name:'HKDF',hash:'SHA-512',salt:th,info:text('root and confirmation keys')},key,768))
  try {return {root:material.slice(0,32),send:material.slice(32,64),recv:material.slice(64),sessionId:th.slice(0,32)}}
  finally {material.fill(0)}
}
function wipe(x) {x?.root.fill(0);x?.send.fill(0);x?.recv.fill(0)}
async function tag(key,role,id,received) {
  const k=await subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,[received?'verify':'sign'])
  const data=text('key confirmation',role,hex(id))
  return received?subtle.verify('HMAC',k,unhex(received,32),data):hex(new Uint8Array(await subtle.sign('HMAC',k,data)))
}
function checkPrekey(p,now) {
  if(!exact(p,pkFields)||p.suite!==SUITE||!validDevice(p)||!Number.isSafeInteger(now)||!Number.isSafeInteger(p.issued)||!Number.isSafeInteger(p.expires)||p.issued>now||p.expires<=now||p.expires-p.issued>MAX_AGE)throw fail()
  unhex(p.id,64);unhex(p.kem,1665);if(unhex(p.ratchet,97)[0]!==4)throw fail();unhex(p.signature,4627)
}
function checkOffer(o,now) {
  if(!exact(o,offerFields)||o.suite!==SUITE||!validDevice(o)||!Number.isSafeInteger(o.issued)||Math.abs(now-o.issued)>WINDOW)throw fail()
  unhex(o.prekey,64);unhex(o.ciphertext,1665);unhex(o.signature,4627);unhex(o.confirmation,32)
}
export function createHandshake(provider,resolveTrustedDevice,clock=Date.now) {
  // resolveTrustedDevice(uid,device,epoch) returns the certified raw ML-DSA-87 public key or null.
  // Never resolve an unverified bundle supplied by the offer itself.
  async function verify(d,data,sig) {
    const pk=await resolveTrustedDevice(d.uid,d.device,d.epoch)
    if(!bytes(pk,2592)||!await provider.verify(data,unhex(sig,4627),pk))throw fail()
  }
  async function sign(d,data) {
    if(!validDevice(d))throw fail()
    const sig=await provider.sign(data,d.secretKey)
    if(!bytes(sig,4627))throw fail()
    return hex(sig)
  }
  return Object.freeze({
    async publish(device,ratchetPublic,expires) {
      const now=clock()
      if(!validDevice(device)||!bytes(ratchetPublic,97))throw fail()
      const pair=await provider.keygen()
      try {
        if(!bytes(pair.publicKey,1665))throw fail()
        const p={suite:SUITE,uid:device.uid,device:device.device,epoch:device.epoch,id:hex(crypto.getRandomValues(new Uint8Array(64))),kem:hex(pair.publicKey),ratchet:hex(ratchetPublic),issued:now,expires,signature:'00'.repeat(4627)}
        checkPrekey(p,now);p.signature=await sign(device,signedPrekey(p));await verify(p,signedPrekey(p),p.signature)
        let used=false, tail=Promise.resolve()
        const prekey=Object.freeze(p)
        return Object.freeze({prekey,accept(offer) {
          const o={...offer};const result=tail.then(async()=>{
            if(used)throw fail();const now=clock();checkPrekey(p,now);checkOffer(o,now)
            if(o.prekey!==p.id||o.uid===p.uid&&o.device===p.device)throw fail()
            const digest=hex(await hash(signedPrekey(p))), transcript=signedOffer(o,p,digest)
            await verify(p,signedPrekey(p),p.signature);await verify(o,transcript,o.signature)
            let shared,keys
            try {
              shared=await provider.decapsulate(unhex(o.ciphertext,1665),pair.secretKey)
              keys=await derive(shared,transcript)
              if(!await tag(keys.send,'initiator',keys.sessionId,o.confirmation))throw fail()
              const confirmation=await tag(keys.recv,'responder',keys.sessionId)
              // In-memory single-use gate. Durable consume + session commit is required before deployment.
              used=true;provider.destroy(pair.secretKey)
              return {root:keys.root.slice(),sessionId:keys.sessionId.slice(),confirmation,peer:{uid:o.uid,device:o.device,epoch:o.epoch}}
            }finally{shared?.fill(0);wipe(keys)}
          });tail=result.catch(()=>{});return result
        },destroy(){const r=tail.then(()=>{if(!used){used=true;provider.destroy(pair.secretKey)}});tail=r.catch(()=>{});return r}})
      }catch(e){provider.destroy(pair.secretKey);throw e}
    },
    async initiate(device,expectedPeer,publicPrekey) {
      const p={...publicPrekey},now=clock();checkPrekey(p,now)
      if(!validDevice(device)||!validDevice(expectedPeer)||identity(p).some((v,i)=>v!==identity(expectedPeer)[i])||device.uid===p.uid&&device.device===p.device)throw fail()
      await verify(p,signedPrekey(p),p.signature)
      let shared,keys,handed=false
      try {
        const result=await provider.encapsulate(unhex(p.kem,1665));shared=result.sharedSecret
        if(!bytes(result.cipherText,1665))throw fail()
        const o={suite:SUITE,uid:device.uid,device:device.device,epoch:device.epoch,prekey:p.id,ciphertext:hex(result.cipherText),issued:now,signature:'',confirmation:''}
        const transcript=signedOffer(o,p,hex(await hash(signedPrekey(p))))
        o.signature=await sign(device,transcript);await verify(o,transcript,o.signature)
        keys=await derive(shared,transcript);o.confirmation=await tag(keys.send,'initiator',keys.sessionId)
        let used=false,tail=Promise.resolve()
        const pending=Object.freeze({offer:Object.freeze(o),finish(confirmation){
          const r=tail.then(async()=>{
            if(used)throw fail()
            if(clock()>Math.min(p.expires,now+WINDOW)){used=true;wipe(keys);throw fail()}
            if(!await tag(keys.recv,'responder',keys.sessionId,confirmation))throw fail()
            used=true;const result={root:keys.root.slice(),sessionId:keys.sessionId.slice(),ratchetPublic:unhex(p.ratchet,97)};wipe(keys);return result
          });tail=r.catch(()=>{});return r
        },destroy(){const r=tail.then(()=>{used=true;wipe(keys)});tail=r.catch(()=>{});return r}})
        handed=true;return pending
      }finally{shared?.fill(0);if(!handed)wipe(keys)}
    }
  })
}
