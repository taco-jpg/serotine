// Research client-side group manifest verification and per-device E2EE copies.
// Requires a trusted current directory and one independent authenticated session
// per device. Group messages use session authentication, not public per-message
// signatures; the admin manifest itself is signed. No global group secret.
import {relayPayload} from './pq-relay-wire.mjs'
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true}),fail=()=>Error('Invalid group device copy or manifest')
const uid=x=>typeof x==='string'&&/^s5:[0-9a-f]{128}$/.test(x),id=x=>typeof x==='string'&&/^[0-9a-f]{128}$/.test(x),token=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const hex=x=>Array.from(x,v=>v.toString(16).padStart(2,'0')).join('')
const bytes=x=>Uint8Array.from(x.match(/../g)||[],s=>parseInt(s,16))
const member=(state,u)=>state.members.includes(u)
export async function verifyGroupManifest(auth,manifest,expected,resolveTrustedDevice){
 try{
  const {action,data,proof,certificate}=structuredClone(manifest)
  const raw=relayPayload(action,data)
  if(!['group:create','group:update'].includes(action)||data.group!==expected.group||proof.uid!==expected.owner||!member(data,expected.owner)||data.epoch<expected.minimumEpoch||action==='group:create'&&data.epoch!==1)return null
  const trusted=await resolveTrustedDevice(proof.uid,proof.device,proof.epoch)
  if(!trusted||trusted.certificate.device!==certificate.device||trusted.certificate.publicKey!==certificate.publicKey||trusted.certificate.epoch!==certificate.epoch||!await auth.verifyDeviceCertificate(proof.uid,trusted.root,certificate,proof.timestamp)||!await auth.verifyRequest(certificate,proof,action,raw,proof.timestamp))return null
  return Object.freeze({group:data.group,owner:expected.owner,epoch:data.epoch,members:Object.freeze([...data.members])})
 }catch{return null}
}
// Caller supplies an independently verified, latest active roster per member.
export function planGroupCopies(state,author,roster){
 if(!uid(author.uid)||!id(author.device)||!member(state,author.uid)||!Array.isArray(roster))throw fail()
 const out=[],seen=new Set()
 for(const r of roster){if(!uid(r.uid)||!id(r.device)||!member(state,r.uid)||seen.has(r.uid+':'+r.device))throw fail();seen.add(r.uid+':'+r.device);if(r.uid!==author.uid||r.device!==author.device)out.push(Object.freeze({uid:r.uid,device:r.device}))}
 if(!seen.has(author.uid+':'+author.device))throw fail()
 return Object.freeze(out.sort((a,b)=>(a.uid+':'+a.device).localeCompare(b.uid+':'+b.device)))
}
function context(state,author,target,message){
 if(!token(state.group)||!Number.isSafeInteger(state.epoch)||state.epoch<1||!uid(author.uid)||!id(author.device)||!uid(target.uid)||!id(target.device)||!member(state,author.uid)||!member(state,target.uid)||author.uid===target.uid&&author.device===target.device||!token(message))throw fail()
 return ['Serotine research v5 group copy',state.group,state.epoch,message,author.uid,author.device,target.uid,target.device]
}
export async function sealGroupCopy(ratchet,state,author,target,message,plain){
 if(!(plain instanceof Uint8Array)||plain.length>24000)throw fail()
 return ratchet.seal(enc.encode(JSON.stringify([...context(state,author,target,message),hex(plain)])))
}
export async function openGroupCopy(ratchet,state,author,target,message,packet){
 const raw=await ratchet.open(packet)
 try{const value=JSON.parse(dec.decode(raw)),expected=context(state,author,target,message);if(!Array.isArray(value)||value.length!==expected.length+1||expected.some((v,i)=>v!==value[i]))throw fail();const body=value.at(-1);if(typeof body!=='string'||body.length>48000||body.length%2||!/^[0-9a-f]*$/.test(body))throw fail();return bytes(body)}finally{raw.fill(0)}
}
