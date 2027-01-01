// Provider-independent experimental account/device trust layer. The provider
// must be locally pinned, never selected by untrusted wire data.
const enc=new TextEncoder(),text=(...x)=>enc.encode(JSON.stringify(x))
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
const unhex=(s,len)=>{if(typeof s!=='string'||s.length!==len*2||!/^[0-9a-f]+$/.test(s))throw TypeError('Invalid key or signature encoding');return Uint8Array.from(s.match(/../g),x=>parseInt(x,16))}
const digest=async b=>hex(new Uint8Array(await crypto.subtle.digest('SHA-512',b)))
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const time=t=>Number.isSafeInteger(t)&&t>0,uid=s=>typeof s==='string'&&/^s5:[0-9a-f]{128}$/.test(s),id=s=>typeof s==='string'&&/^[0-9a-f]{128}$/.test(s)
const DAY=86400000,WINDOW=60000
const certFields=['uid','device','publicKey','epoch','issued','expires']
const certText=c=>text('Serotine experimental v5 device certificate',...certFields.map(k=>c[k]))
const proofFields=['uid','device','epoch','action','timestamp','nonce','payloadHash']
const rootFields=['uid','action','timestamp','nonce','payloadHash']
const proofText=p=>text('Serotine experimental v5 request',...proofFields.map(k=>p[k]))
const rootText=p=>text('Serotine experimental v5 root request',...rootFields.map(k=>p[k]))
const validAction=s=>typeof s==='string'&&/^[a-z][a-z0-9:-]{0,63}$/.test(s)
export async function identityUid(root){if(!exact(root,['ml','slh']))throw TypeError('Invalid root');unhex(root.ml,2592);unhex(root.slh,64);return 's5:'+await digest(text('Serotine experimental v5 root',root.ml,root.slh))}
function checkCert(c,now){if(!time(now)||!exact(c,[...certFields,'mlSignature','slhSignature'])||!uid(c.uid)||!id(c.device)||!time(c.epoch)||!time(c.issued)||!time(c.expires)||c.expires<=c.issued||c.expires-c.issued>30*DAY||c.issued>now||c.expires<=now)throw TypeError('Invalid or expired device certificate');unhex(c.publicKey,2592)}
function checkBaseProof(p,now){if(!time(now)||!uid(p.uid)||!validAction(p.action)||!time(p.timestamp)||Math.abs(now-p.timestamp)>WINDOW||typeof p.nonce!=='string'||!/^[0-9a-f]{64}$/.test(p.nonce)||!id(p.payloadHash))throw TypeError('Invalid request proof')}
function checkProof(p,now){if(!exact(p,[...proofFields,'signature'])||!id(p.device)||!time(p.epoch))throw TypeError('Invalid request proof');checkBaseProof(p,now)}
function checkRootProof(p,now){if(!exact(p,[...rootFields,'mlSignature','slhSignature']))throw TypeError('Invalid root proof');checkBaseProof(p,now)}
export function createPqIdentity({ml,slh}){
 if(![ml,slh].every(p=>p&&['keygen','sign','verify'].every(k=>typeof p[k]==='function')))throw TypeError('Missing PQ provider')
 async function generateRoot(){const m=await ml.keygen(),s=await slh.keygen(),publicKeys=Object.freeze({ml:hex(m.publicKey),slh:hex(s.publicKey)});return {uid:await identityUid(publicKeys),publicKeys,mlSecret:m.secretKey,slhSecret:s.secretKey}}
 async function generateDevice(){const keys=await ml.keygen(),publicKey=hex(keys.publicKey);return {publicKey,secretKey:keys.secretKey,id:await digest(text('Serotine experimental v5 device',publicKey))}}
 async function certifyDevice(root,device,epoch,issued,expires){const c={uid:root.uid,device:device.id,publicKey:device.publicKey,epoch,issued,expires,mlSignature:'',slhSignature:''};checkCert(c,issued);if(await identityUid(root.publicKeys)!==c.uid||await digest(text('Serotine experimental v5 device',c.publicKey))!==c.device)throw TypeError('Key commitment mismatch');const data=certText(c);return Object.freeze({...c,mlSignature:hex(await ml.sign(data,root.mlSecret)),slhSignature:hex(await slh.sign(data,root.slhSecret))})}
 async function verifyDeviceCertificate(expectedUid,root,certificate,now=Date.now()){
  const c={...certificate},keys={...root}
  try{checkCert(c,now);if(c.uid!==expectedUid||await identityUid(keys)!==expectedUid||await digest(text('Serotine experimental v5 device',c.publicKey))!==c.device)return false;const data=certText(c);return await ml.verify(unhex(c.mlSignature,4627),data,unhex(keys.ml,2592))&&await slh.verify(unhex(c.slhSignature,29792),data,unhex(keys.slh,64))}catch{return false}
 }
 async function signRequest(device,certificate,action,canonicalPayload,timestamp=Date.now()){
  const c={...certificate};if(!(canonicalPayload instanceof Uint8Array)||device.id!==c.device||device.publicKey!==c.publicKey)throw TypeError('Invalid request input');checkCert(c,timestamp)
  const p={uid:c.uid,device:device.id,epoch:c.epoch,action,timestamp,nonce:hex(crypto.getRandomValues(new Uint8Array(32))),payloadHash:await digest(Uint8Array.from(canonicalPayload)),signature:''};checkProof(p,timestamp);return Object.freeze({...p,signature:hex(await ml.sign(proofText(p),device.secretKey))})
 }
 // Use only a certificate loaded from the trusted registry; current epoch,
 // operation authorization and nonce consumption are transactional obligations.
 async function verifyRequest(certificate,proof,action,payload,now=Date.now()){
  const c={...certificate},p={...proof};try{checkCert(c,now);checkProof(p,now);if(!(payload instanceof Uint8Array)||p.uid!==c.uid||p.device!==c.device||p.epoch!==c.epoch||p.action!==action||p.payloadHash!==await digest(Uint8Array.from(payload)))return false;return !!await ml.verify(unhex(p.signature,4627),proofText(p),unhex(c.publicKey,2592))}catch{return false}
 }
 async function signRootRequest(root,action,payload,timestamp=Date.now()){
  if(!(payload instanceof Uint8Array)||await identityUid(root.publicKeys)!==root.uid)throw TypeError('Invalid root input')
  const p={uid:root.uid,action,timestamp,nonce:hex(crypto.getRandomValues(new Uint8Array(32))),payloadHash:await digest(Uint8Array.from(payload)),mlSignature:'',slhSignature:''};checkRootProof(p,timestamp);const data=rootText(p);return Object.freeze({...p,mlSignature:hex(await ml.sign(data,root.mlSecret)),slhSignature:hex(await slh.sign(data,root.slhSecret))})
 }
 async function verifyRootRequest(expectedUid,root,proof,action,payload,now=Date.now()){
  const p={...proof},keys={...root};try{checkRootProof(p,now);if(!(payload instanceof Uint8Array)||p.uid!==expectedUid||await identityUid(keys)!==expectedUid||p.action!==action||p.payloadHash!==await digest(Uint8Array.from(payload)))return false;const data=rootText(p);return await ml.verify(unhex(p.mlSignature,4627),data,unhex(keys.ml,2592))&&await slh.verify(unhex(p.slhSignature,29792),data,unhex(keys.slh,64))}catch{return false}
 }
 return Object.freeze({identityUid,generateRoot,generateDevice,certifyDevice,verifyDeviceCertificate,signRequest,verifyRequest,signRootRequest,verifyRootRequest})
}
