// Research local encrypted persistence adapter. Never put these records on the
// relay. The vault key is provisioned separately and must not be stored here.
// CAS protects against concurrent writers, not a rollback of the entire disk.
const enc=new TextEncoder(),subtle=crypto.subtle
const hex=x=>Array.from(x,v=>v.toString(16).padStart(2,'0')).join('')
const hash=async(s,x)=>hex(new Uint8Array(await subtle.digest(s,x)))
const fail=()=>Error('Invalid research ratchet vault record')
export async function createRatchetVault(store,key,sessionId,role){
 if(key?.type!=='secret'||key.algorithm?.name!=='AES-GCM'||key.algorithm.length!==256||key.extractable||!key.usages.includes('encrypt')||!key.usages.includes('decrypt')||!(sessionId instanceof Uint8Array)||sessionId.length!==32||!['initiator','responder'].includes(role))throw fail()
 const sid=hex(sessionId),id=await hash('SHA-512',enc.encode(JSON.stringify(['Serotine research local ratchet vault',sid,role])))
 function aad(kind,version){return enc.encode(JSON.stringify(['Serotine research local ratchet vault',id,kind,version]))}
 async function seal(kind,version,plain){
  if(!(plain instanceof Uint8Array)||plain.length>1000000)throw fail()
  const nonce=crypto.getRandomValues(new Uint8Array(12)),ct=new Uint8Array(await subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad(kind,version),tagLength:128},key,plain)),out=new Uint8Array(nonce.length+ct.length);out.set(nonce);out.set(ct,12);return out
 }
 async function open(kind,version,record){
  if(!(record instanceof Uint8Array)||record.length<28||record.length>1000028)throw fail()
  return new Uint8Array(await subtle.decrypt({name:'AES-GCM',iv:record.subarray(0,12),additionalData:aad(kind,version),tagLength:128},key,record.subarray(12)))
 }
 return Object.freeze({sid,role,
  async initialize(snapshot){store.createSession(id,await seal('snapshot',0,snapshot))},
  async load(){const row=store.readSession(id);if(!row||!Number.isSafeInteger(row.version)||row.version<0)throw fail();return {version:row.version,snapshot:await open('snapshot',row.version,row.sealed)}},
  async commit(version,snapshot,direction,packet,plain){
   if(!Number.isSafeInteger(version)||version<0||version>=Number.MAX_SAFE_INTEGER||!['outbound','inbound'].includes(direction))throw fail()
   const message=await hash('SHA-256',packet),sealed=await seal('snapshot',version+1,snapshot)
   if(direction==='outbound')store.commitOutbound(id,version,sealed,message,packet)
   else store.commitInbound(id,version,sealed,message,await seal('inbound',message,plain))
  },
  pending(){return store.pending(id)},
  async readInbound(message){if(typeof message!=='string'||!(/^[0-9a-f]{64}$/).test(message))throw fail();const row=store.readInbound(id,message);return row?open('inbound',message,row):null},
  acknowledgeVerified(message){store.acknowledgeVerified(id,message)},
 })
}
