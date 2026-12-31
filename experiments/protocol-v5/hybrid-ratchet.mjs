// Research implementation of independent EC and PQ key chains combined as in
// Signal Double Ratchet rev.4 §6. Whole-ML-KEM refresh, NOT ML-KEM Braid/SPQR
// wire compatibility. Requires independently authenticated fresh session setup.
import { deriveChainStep } from './chain-kdf.mjs'
import { encodeRatchetSnapshot, decodeRatchetSnapshot } from './ratchet-snapshot.mjs'
const enc = new TextEncoder(), subtle = crypto.subtle
const SUITE = 'Serotine research v5 P384 MLKEM1024 dual-ratchet 1'
const MAGIC = Uint8Array.of(83,82,5,3), SEALED_MAGIC = Uint8Array.of(83,82,5,4), H = 165, OUTER = 55, KEM = 1568, MAX = 65536, SKIP = 128, LIM = 0xffffffff
const EC = {name:'ECDH',namedCurve:'P-384'}
const cp = x => x == null ? null : Uint8Array.from(x)
const bytes = (x,n) => x instanceof Uint8Array && x.length === n
const eq = (a,b) => !!a && !!b && a.length === b.length && a.every((v,i)=>v===b[i])
const hex = x => Array.from(x,v=>v.toString(16).padStart(2,'0')).join('')
const fail = () => Error('Invalid research hybrid ratchet packet or state')
const wipe = x => x?.fill(0)
async function hkdf(ikm,salt,label,n) {
  const key=await subtle.importKey('raw',ikm,'HKDF',false,['deriveBits'])
  return new Uint8Array(await subtle.deriveBits({name:'HKDF',hash:'SHA-512',salt,info:enc.encode(SUITE+' '+label)},key,n*8))
}
export async function generateHybridDhKey({persistent=false}={}) {
  const pair=await subtle.generateKey(EC,persistent,['deriveBits'])
  return {privateKey:pair.privateKey,publicKey:new Uint8Array(await subtle.exportKey('raw',pair.publicKey))}
}
async function dhRoot(root,own,remote,he=false) {
  if(!bytes(remote,97)||remote[0]!==4)throw fail()
  const pk=await subtle.importKey('raw',remote,EC,false,[])
  const dh=new Uint8Array(await subtle.deriveBits({name:'ECDH',public:pk},own.privateKey,384))
  try {const out=await hkdf(dh,root,he?'EC root HE':'EC root',he?96:64);try{return [out.slice(0,32),out.slice(32,64),he?out.slice(64):null]}finally{wipe(out)}}finally{wipe(dh)}
}
function cloneEc(s) {return {...s,rk:cp(s.rk),ckS:cp(s.ckS),ckR:cp(s.ckR),skipped:new Map([...s.skipped].map(([k,v])=>[k,cp(v)])),retired:new Set(s.retired),hkS:cp(s.hkS),hkR:cp(s.hkR),nhkS:cp(s.nhkS),nhkR:cp(s.nhkR),oldHeaders:new Map([...s.oldHeaders].map(([k,v])=>[k,cp(v)]))}}
function wipeEc(s){wipe(s.rk);wipe(s.ckS);wipe(s.ckR);for(const k of s.skipped.values())wipe(k);s.skipped.clear();for(const k of [s.hkS,s.hkR,s.nhkS,s.nhkR])wipe(k);for(const k of s.oldHeaders.values())wipe(k);s.oldHeaders.clear()}
async function ecSkip(s,until){
  if(until<s.nr||until-s.nr>SKIP||s.skipped.size+until-s.nr>SKIP||(!s.ckR&&until!==s.nr))throw fail()
  while(s.nr<until){const {messageKey,nextChainKey}=await deriveChainStep(s.ckR);wipe(s.ckR);s.ckR=nextChainKey;const rid=hex(s.remote);s.skipped.set(rid+':'+s.nr++,messageKey);if(s.he&&!s.oldHeaders.has(rid))s.oldHeaders.set(rid,cp(s.hkR))}
}
async function ecSend(s){
  if(!s.ckS||s.ns>=LIM)throw fail()
  const {messageKey,nextChainKey}=await deriveChainStep(s.ckS);wipe(s.ckS);s.ckS=nextChainKey
  return {key:messageKey,pk:s.own.publicKey,pn:s.pn,n:s.ns++}
}
async function ecReceive(s,pk,pn,n){
  if(n>=LIM||!bytes(pk,97)||pk[0]!==4)throw fail()
  const rid=hex(pk),id=rid+':'+n
  if(s.skipped.has(id)){const k=s.skipped.get(id);s.skipped.delete(id);if(![...s.skipped.keys()].some(x=>x.startsWith(rid+':'))){wipe(s.oldHeaders.get(rid));s.oldHeaders.delete(rid)}return k}
  if(!eq(s.remote,pk)){
    if(s.retired.has(rid)||s.retired.size>=4096)throw fail()
    await ecSkip(s,pn);if(s.remote)s.retired.add(hex(s.remote))
    s.pn=s.ns;s.ns=0;s.nr=0;s.remote=cp(pk)
    if(s.he){wipe(s.hkS);wipe(s.hkR);s.hkS=s.nhkS;s.hkR=s.nhkR;s.nhkS=null;s.nhkR=null}
    const [r1,c1,h1]=await dhRoot(s.rk,s.own,pk,s.he);wipe(s.rk);wipe(s.ckR);s.rk=r1;s.ckR=c1;s.nhkR=h1
    s.own=await generateHybridDhKey({persistent:s.persist})
    const [r2,c2,h2]=await dhRoot(s.rk,s.own,pk,s.he);wipe(s.rk);wipe(s.ckS);s.rk=r2;s.ckS=c2;s.nhkS=h2
  }
  await ecSkip(s,n)
  const {messageKey,nextChainKey}=await deriveChainStep(s.ckR);wipe(s.ckR);s.ckR=nextChainKey;s.nr++
  return messageKey
}
function clonePq(s){return {...s,rk:cp(s.rk),send:cp(s.send),receivers:new Map([...s.receivers].map(([e,v])=>[e,{key:cp(v.key),n:v.n}])),skipped:new Map([...s.skipped].map(([k,v])=>[k,cp(v)])),own:s.own&&{pk:cp(s.own.pk),sk:cp(s.own.sk)},peer:cp(s.peer),response:cp(s.response),receivedResponse:cp(s.receivedResponse)}}
function wipePq(s){wipe(s.rk);wipe(s.send);wipe(s.own?.sk);for(const r of s.receivers.values())wipe(r.key);for(const k of s.skipped.values())wipe(k);s.receivers.clear();s.skipped.clear()}
// One designated offerer per epoch. Offers and responses are carried in the
// authenticated header until the next epoch is observed. Old receive chains
// are limited to one previous epoch, with a bounded skipped-key cache.
async function pqAdvance(s,secret,dir){
  if(!bytes(secret,32)||s.epoch>=LIM-1)throw fail()
  const material=await hkdf(secret,s.rk,'PQ add epoch',96)
  try{
    wipe(s.rk);wipe(s.send);s.rk=material.slice(0,32);s.send=material.slice(32+dir*32,64+dir*32)
    s.epoch++;s.ns=0;s.receivers.set(s.epoch,{key:material.slice(32+(1-dir)*32,64+(1-dir)*32),n:0})
    for(const [e,r]of s.receivers)if(e<s.epoch-1){wipe(r.key);s.receivers.delete(e)}
    for(const [k,v]of s.skipped)if(Number(k.split(':')[0])<s.epoch-1){wipe(v);s.skipped.delete(k)}
    wipe(s.own?.sk);s.own=null;s.peer=null;s.response=null;s.receivedResponse=null;s.peerConfirmed=false
  }finally{wipe(material)}
}
async function pqSend(s,dir,kem,every){
  let kind=0,data=new Uint8Array(0)
  if(s.peer){
    const {cipherText,sharedSecret}=await kem.encapsulate(s.peer)
    try{if(!bytes(cipherText,KEM))throw fail();await pqAdvance(s,sharedSecret,dir);s.response=cp(cipherText)}finally{wipe(sharedSecret)}
  }
  if(s.response){kind=2;data=s.response}
  else if(s.epoch%2===dir&&(s.epoch===0||s.peerConfirmed)&&(s.own||s.ns>=every-1)){
    if(!s.own){const {publicKey,secretKey}=await kem.keygen();try{if(!bytes(publicKey,KEM)||!(secretKey instanceof Uint8Array)||!secretKey.length||secretKey.length>16384)throw fail();s.own={pk:cp(publicKey),sk:cp(secretKey)}}finally{wipe(secretKey)}}
    kind=1;data=s.own.pk
  }
  if(s.ns>=LIM)throw fail()
  const {messageKey,nextChainKey}=await deriveChainStep(s.send);wipe(s.send);s.send=nextChainKey
  return {key:messageKey,epoch:s.epoch,n:s.ns++,kind,data}
}
async function pqReceive(s,dir,kem,epoch,n,kind,data){
  if(n>=LIM||epoch>=LIM||epoch>s.epoch+1||epoch<s.epoch-1)throw fail()
  if(epoch===s.epoch+1){
    if(kind!==2||!s.own||s.epoch%2!==dir||!bytes(data,KEM))throw fail()
    const ss=await kem.decapsulate(data,s.own.sk)
    try{await pqAdvance(s,ss,dir);s.receivedResponse=cp(data)}finally{wipe(ss)}
  }else if(epoch===s.epoch){
    if(kind===2&&(!s.receivedResponse||!eq(s.receivedResponse,data)))throw fail()
    if(kind===1){
      if(s.epoch%2===dir||!bytes(data,KEM)||s.peer&&!eq(s.peer,data))throw fail()
      s.peer=cp(data)
    }
  }
  const r=s.receivers.get(epoch),id=epoch+':'+n
  if(!r)throw fail()
  let key
  if(s.skipped.has(id)){key=s.skipped.get(id);s.skipped.delete(id)}
  else{
    if(n<r.n||n-r.n>SKIP||s.skipped.size+n-r.n>SKIP)throw fail()
    while(r.n<=n){const {messageKey,nextChainKey}=await deriveChainStep(r.key);wipe(r.key);r.key=nextChainKey;if(r.n===n)key=messageKey;else s.skipped.set(epoch+':'+r.n,messageKey);r.n++}
  }
  if(epoch===s.epoch){s.peerConfirmed=true;s.response=null}
  return key
}
async function combine(ec,pq){return hkdf(ec,pq,'Triple key',32)}
async function crypt(op,mk,h,body,aad=h){const k=await subtle.importKey('raw',mk,'AES-GCM',false,[op]);return new Uint8Array(await subtle[op]({name:'AES-GCM',iv:h.subarray(153,165),additionalData:aad,tagLength:128},k,body))}
async function headerCrypt(op,key,prefix,data){
 const k=await subtle.importKey('raw',key,'AES-GCM',false,[op]);return new Uint8Array(await subtle[op]({name:'AES-GCM',iv:prefix.subarray(37,53),additionalData:prefix,tagLength:128},k,data))
}
async function sealHeader(s,sid,dir,h){
 if(!bytes(s.hkS,32))throw fail()
 const prefix=new Uint8Array(OUTER);prefix.set(SEALED_MAGIC);prefix[4]=dir;prefix.set(sid,5);prefix.set(crypto.getRandomValues(new Uint8Array(16)),37);new DataView(prefix.buffer).setUint16(53,h.length+16)
 const encrypted=await headerCrypt('encrypt',s.hkS,prefix,h),aad=new Uint8Array(prefix.length+encrypted.length);aad.set(prefix);aad.set(encrypted,prefix.length);return aad
}
async function openHeader(s,packet,sid,dir){
 if(packet.length<OUTER+H+32||!eq(packet.subarray(0,4),SEALED_MAGIC)||packet[4]!==1-dir||!eq(packet.subarray(5,37),sid))throw fail()
 const len=new DataView(packet.buffer,packet.byteOffset).getUint16(53)
 if(![H+16,H+KEM+16].includes(len)||packet.length<OUTER+len+16||packet.length>OUTER+len+MAX+16)throw fail()
 const prefix=packet.subarray(0,OUTER),encrypted=packet.subarray(OUTER,OUTER+len),aad=packet.subarray(0,OUTER+len)
 const candidates=[['current',s.hkR],['next',s.nhkR],...[...s.oldHeaders].map(([id,key])=>['old',key,id])]
 for(const [type,key,id]of candidates){
  if(!key)continue
  let h;try{h=await headerCrypt('decrypt',key,prefix,encrypted)}catch{continue}
  const rid=hex(h.subarray(37,134)),n=new DataView(h.buffer,h.byteOffset).getUint32(138)
  if(type==='current'&&!eq(s.remote,h.subarray(37,134))||type==='next'&&eq(s.remote,h.subarray(37,134))||type==='old'&&(rid!==id||!s.skipped.has(rid+':'+n)))throw fail()
  return {h,aad,body:packet.subarray(OUTER+len)}
 }
 throw fail()
}
// No KEM downgrade. Provider must implement raw ML-KEM-1024 with 1568-byte
// public keys/ciphertexts and 32-byte shared secrets. Optional vault is local only.
export async function createHybridRatchet(root,id,role,initial,kem,{refreshEvery=16,vault=null,restore=false,protectHeaders=true}={}){
  if(typeof protectHeaders!=='boolean'||(restore?!vault:!bytes(root,32))||!bytes(id,32)||!['initiator','responder'].includes(role)||!Number.isSafeInteger(refreshEvery)||refreshEvery<1||refreshEvery>1024||!kem||!['keygen','encapsulate','decapsulate'].every(k=>typeof kem[k]==='function'))throw fail()
  const sid=cp(id),dir=role==='initiator'?0:1
  if(vault&&(vault.sid!==hex(sid)||vault.role!==role))throw fail()
  let ec,pq,version=0
  if(restore){
    const loaded=await vault.load();version=loaded.version
    try{({ec,pq}=await decodeRatchetSnapshot(loaded.snapshot,sid,dir,refreshEvery,protectHeaders))}finally{wipe(loaded.snapshot)}
  }else{
    const seed=cp(root);let initialKeys
    try{initialKeys=await hkdf(seed,sid,protectHeaders?'initial separate roots HE':'initial separate roots',protectHeaders?128:64)}finally{wipe(seed)}
    ec={rk:initialKeys.slice(0,32),own:null,remote:null,ckS:null,ckR:null,ns:0,nr:0,pn:0,skipped:new Map(),retired:new Set(),persist:!!vault,he:protectHeaders,hkS:protectHeaders&&dir===0?initialKeys.slice(64,96):null,hkR:null,nhkS:protectHeaders&&dir===1?initialKeys.slice(96,128):null,nhkR:protectHeaders?initialKeys.slice(dir===0?96:64,dir===0?128:96):null,oldHeaders:new Map()}
    try{
      const material=await hkdf(initialKeys.subarray(32,64),new Uint8Array(32),'PQ initial',96)
      try{pq={rk:material.slice(0,32),send:material.slice(32+dir*32,64+dir*32),ns:0,epoch:0,receivers:new Map([[0,{key:material.slice(32+(1-dir)*32,64+(1-dir)*32),n:0}]]),skipped:new Map(),own:null,peer:null,response:null,receivedResponse:null,peerConfirmed:false}}finally{wipe(material)}
      if(dir===0){ec.own=await generateHybridDhKey({persistent:!!vault});ec.remote=cp(initial);const [rk,ck,hk]=await dhRoot(ec.rk,ec.own,ec.remote,protectHeaders);wipe(ec.rk);ec.rk=rk;ec.ckS=ck;ec.nhkS=hk}
      else{if(!initial||!bytes(initial.publicKey,97)||initial.privateKey?.algorithm?.namedCurve!=='P-384'||initial.privateKey.type!=='private'||vault&&!initial.privateKey.extractable)throw fail();ec.own={privateKey:initial.privateKey,publicKey:cp(initial.publicKey)}}
      if(vault){const raw=await encodeRatchetSnapshot(sid,dir,refreshEvery,ec,pq,protectHeaders);try{await vault.initialize(raw)}finally{wipe(raw)}}
    }catch(e){wipeEc(ec);if(pq)wipePq(pq);throw e}finally{wipe(initialKeys)}
  }
  let closed=false,tail=Promise.resolve()
  const serial=fn=>{const r=tail.then(fn);tail=r.catch(()=>{});return r}
  const commit=async(e,p,direction,packet,plain)=>{
    if(vault){const raw=await encodeRatchetSnapshot(sid,dir,refreshEvery,e,p,protectHeaders);try{await vault.commit(version,raw,direction,packet,plain)}finally{wipe(raw)};version++}
    wipeEc(ec);wipePq(pq);ec=e;pq=p
  }
  return Object.freeze({
    async seal(plain){
      if(!(plain instanceof Uint8Array)||plain.length>MAX)throw fail()
      const input=cp(plain)
      try{return await serial(async()=>{
        if(closed)throw fail()
        const e=cloneEc(ec),p=clonePq(pq);let a,b,mk,ok=false
        try{
          a=await ecSend(e);b=await pqSend(p,dir,kem,refreshEvery);mk=await combine(a.key,b.key)
          const h=new Uint8Array(H+b.data.length),v=new DataView(h.buffer);h.set(MAGIC);h[4]=dir;h.set(sid,5);h.set(a.pk,37);v.setUint32(134,a.pn);v.setUint32(138,a.n);v.setUint32(142,b.epoch);v.setUint32(146,b.n);h[150]=b.kind;v.setUint16(151,b.data.length);h.set(crypto.getRandomValues(new Uint8Array(12)),153);h.set(b.data,H)
          const aad=protectHeaders?await sealHeader(e,sid,dir,h):h,ct=await crypt('encrypt',mk,h,input,aad),out=new Uint8Array(aad.length+ct.length);out.set(aad);out.set(ct,aad.length);await commit(e,p,'outbound',out);ok=true;return out
        }finally{wipe(a?.key);wipe(b?.key);wipe(mk);if(!ok){wipeEc(e);wipePq(p)}}
      })}finally{wipe(input)}
    },
    async open(packet){
      if(!(packet instanceof Uint8Array)||packet.length<H+16||packet.length>OUTER+H+KEM+MAX+32)throw fail()
      const input=cp(packet)
      return serial(async()=>{
        if(closed)throw fail()
        let h,aad,body
        if(protectHeaders)({h,aad,body}=await openHeader(ec,input,sid,dir))
        else{
          if(input.length<H+16)throw fail();const length=new DataView(input.buffer).getUint16(151)
          if(input.length<H+length+16)throw fail();h=input.subarray(0,H+length);aad=h;body=input.subarray(h.length)
        }
        if(h.length<H||!eq(h.subarray(0,4),MAGIC)||h[4]!==1-dir||!eq(h.subarray(5,37),sid))throw fail()
        const v=new DataView(h.buffer,h.byteOffset),kind=h[150],len=v.getUint16(151)
        if(![0,1,2].includes(kind)||len!==(kind?KEM:0)||h.length!==H+len||body.length<16||body.length>MAX+16)throw fail()
        const e=cloneEc(ec),p=clonePq(pq);let a,b,mk,ok=false
        try{
          a=await ecReceive(e,h.subarray(37,134),v.getUint32(134),v.getUint32(138));b=await pqReceive(p,dir,kem,v.getUint32(142),v.getUint32(146),kind,h.subarray(H));mk=await combine(a,b)
          const plain=await crypt('decrypt',mk,h,body,aad);try{await commit(e,p,'inbound',input,plain);ok=true;return plain}catch(err){wipe(plain);throw err}
        }finally{wipe(a);wipe(b);wipe(mk);if(!ok){wipeEc(e);wipePq(p)}}
      })
    },
    async destroy(){await serial(()=>{closed=true;wipeEc(ec);wipePq(pq);ec.own=null;ec.remote=null})},
  })
}
