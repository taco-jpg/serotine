// Research directory transparency: independently replay the signed directory
// log, commit an ordered latest-value map, and verify a pinned witness quorum.
// Bounded full-log replay for reference tests; not a scalable service or a
// privacy-preserving public log. Merkle proof algorithms follow RFC 9162.
import {leafHash,nodeHash,verifyInclusion,verifyConsistency} from './transparency-proof.mjs'
import {relayPayload} from './pq-relay-wire.mjs'
const enc=new TextEncoder(),hash=async b=>new Uint8Array(await crypto.subtle.digest('SHA-256',b)),text=(...x)=>enc.encode(JSON.stringify(x))
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join(''),fail=()=>Error('Invalid witnessed directory state')
const uid=x=>typeof x==='string'&&/^s5:[0-9a-f]{128}$/.test(x),token=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x),time=x=>Number.isSafeInteger(x)&&x>0,size=x=>Number.isSafeInteger(x)&&x>=0
function unhex(s,n){if(typeof s!=='string'||s.length!==n*2||!/^[0-9a-f]+$/.test(s))throw fail();return Uint8Array.from(s.match(/../g),x=>parseInt(x,16))}
const split=n=>2**Math.floor(Math.log2(n-1))
async function root(leaves){if(!leaves.length)return hash(new Uint8Array(0));if(leaves.length===1)return leaves[0];const k=split(leaves.length);return nodeHash(await root(leaves.slice(0,k)),await root(leaves.slice(k)))}
async function inclusion(leaves,i){if(leaves.length===1)return [];const k=split(leaves.length);return i<k?[...await inclusion(leaves.slice(0,k),i),await root(leaves.slice(k))]:[...await inclusion(leaves.slice(k),i-k),await root(leaves.slice(0,k))]}
async function consistency(n,leaves,complete=true){if(n===leaves.length)return complete?[]:[await root(leaves)];const k=split(leaves.length);return n<=k?[...await consistency(n,leaves.slice(0,k),complete),await root(leaves.slice(k))]:[...await consistency(n-k,leaves.slice(k),false),await root(leaves.slice(0,k))]}
const certFields=['uid','device','publicKey','epoch','issued','expires','mlSignature','slhSignature']
function canonicalCert(c){return certFields.map(k=>c[k])}
function recordText(r){return text('Serotine research directory record',r.uid,r.root.ml,r.root.slh,r.devices.map(d=>[canonicalCert(d.certificate),d.revoked]))}
async function mapLeaf(u,d){return leafHash(text('Serotine research directory leaf',u,d))}
const checkpointFields=['log','size','logRoot','mapSize','mapRoot','timestamp']
function headText(h){return text('Serotine research directory checkpoint',...checkpointFields.map(k=>h[k]))}
function checkHead(h){if(!h||Object.keys(h).length!==checkpointFields.length||!checkpointFields.every(k=>Object.hasOwn(h,k))||!token(h.log)||!size(h.size)||!size(h.mapSize)||h.mapSize>h.size||!token(h.logRoot)||!token(h.mapRoot)||!time(h.timestamp))throw fail()}
function sameHead(a,b){return checkpointFields.every(k=>a[k]===b[k])}
export async function replayDirectory(auth,events,log,timestamp){
 if(!Array.isArray(events)||events.length>4096||!token(log)||!time(timestamp))throw fail()
 const accounts=new Map(),nonces=new Set(),leaves=[];let last=0
 for(const event of events){
  if(typeof event!=='string'||event.length>200000)throw fail()
  const {action,data,proof,at}=JSON.parse(event)
  if(!time(at)||at<last||at>timestamp||!uid(proof?.uid)||Math.abs(at-proof.timestamp)>60000)throw fail();last=at
  const raw=relayPayload(action,data),principal=action==='device:revoke'?'root':proof.device,nonce=proof.uid+':'+principal+':'+proof.nonce
  if(nonces.has(nonce))throw fail();nonces.add(nonce)
  let account=accounts.get(proof.uid)
  if(action==='device:enroll'){
   const c=data.certificate
   if(c.uid!==proof.uid||!await auth.verifyDeviceCertificate(c.uid,data.root,c,at)||!await auth.verifyRequest(c,proof,action,raw,at))throw fail()
   if(!account){account={uid:c.uid,root:{...data.root},devices:new Map()};accounts.set(c.uid,account)}
   else if(account.root.ml!==data.root.ml||account.root.slh!==data.root.slh)throw fail()
   const old=account.devices.get(c.device)
   if(old?.revoked||old&&old.certificate.epoch>c.epoch||old&&old.certificate.epoch===c.epoch&&JSON.stringify(canonicalCert(old.certificate))!==JSON.stringify(canonicalCert(c)))throw fail()
   if((!old||old.certificate.expires<=at)&&[...account.devices.values()].filter(x=>!x.revoked&&x.certificate.expires>at).length>=8)throw fail()
   account.devices.set(c.device,{certificate:c,revoked:false})
  }else if(action==='device:revoke'){
   if(!account||!await auth.verifyRootRequest(account.uid,account.root,proof,action,raw,at)||!account.devices.has(data.device))throw fail()
   account.devices.get(data.device).revoked=true
  }else throw fail()
  leaves.push(await leafHash(await hash(enc.encode(event))))
 }
 const records=[...accounts.values()].sort((a,b)=>a.uid<b.uid?-1:a.uid>b.uid?1:0).map(r=>({uid:r.uid,root:r.root,devices:[...r.devices.values()].sort((a,b)=>a.certificate.device<b.certificate.device?-1:1)}))
 const digests=await Promise.all(records.map(async r=>hex(await hash(recordText(r))))),mapLeaves=await Promise.all(records.map((r,i)=>mapLeaf(r.uid,digests[i])))
 const head={log,size:leaves.length,logRoot:hex(await root(leaves)),mapSize:records.length,mapRoot:hex(await root(mapLeaves)),timestamp}
 return Object.freeze({head:Object.freeze(head),records,leaves,mapLeaves,digests})
}
export async function signCheckpoint(provider,secret,head){checkHead(head);return hex(await provider.sign(headText(head),secret))}
async function validSignature(provider,publicKey,head,sig){try{return !!await provider.verify(unhex(sig,4627),headText(head),unhex(publicKey,2592))}catch{return false}}
export async function consistencyPath(view,first){if(!size(first)||first>view.leaves.length||first===0)throw fail();return (await consistency(first,view.leaves)).map(hex)}
// Store implements load() -> head|null and compareAndSwap(expectedHead,nextHead)
// atomically. An independent witness must keep its key and anchor outside the
// log operator's control. This reference replays the full log each time.
export function createDirectoryWitness({auth,provider,secret,logPublic,logId,store}){
 return Object.freeze({async witness(events,head,logSignature){
  checkHead(head);if(head.log!==logId||!await validSignature(provider,logPublic,head,logSignature))throw fail()
  const view=await replayDirectory(auth,events,logId,head.timestamp);if(!sameHead(view.head,head))throw fail()
  const previous=store.load();if(previous){checkHead(previous);if(previous.log!==logId||previous.size>head.size||previous.timestamp>head.timestamp||hex(await root(view.leaves.slice(0,previous.size)))!==previous.logRoot||previous.size===head.size&&previous.mapRoot!==head.mapRoot)throw fail()}
  const signature=await signCheckpoint(provider,secret,head);if(!store.compareAndSwap(previous,head))throw fail();return signature
 }})
}
export async function verifyWitnessedHead({provider,logPublic,witnesses,threshold,logId,previous,head,logSignature,signatures,proof=[],now=Date.now(),maxAge=86400000}){
 try{
  checkHead(head);if(head.log!==logId||!time(now)||!Number.isSafeInteger(maxAge)||maxAge<0||head.timestamp>now+60000||now-head.timestamp>maxAge||!Number.isSafeInteger(threshold)||threshold<1||threshold>witnesses.size||!Array.isArray(signatures)||signatures.length>witnesses.size||!await validSignature(provider,logPublic,head,logSignature))return false
  const seen=new Set(),keys=new Set();let valid=0
  for(const item of signatures){if(!item||seen.has(item.id)||!witnesses.has(item.id))return false;seen.add(item.id);const key=witnesses.get(item.id);if(key===logPublic||keys.has(key))return false;keys.add(key);if(await validSignature(provider,key,head,item.signature))valid++}
  if(valid<threshold)return false
  if(previous){checkHead(previous);if(previous.log!==head.log||previous.timestamp>head.timestamp||previous.size>head.size)return false;if(previous.size===head.size)return proof.length===0&&previous.logRoot===head.logRoot&&previous.mapRoot===head.mapRoot&&previous.mapSize===head.mapSize;if(previous.size>0&&!await verifyConsistency(previous.size,head.size,unhex(previous.logRoot,32),unhex(head.logRoot,32),proof.map(x=>unhex(x,32))))return false;if(previous.size===0&&(proof.length!==0||previous.logRoot!==hex(await root([]))))return false}
  return true
 }catch{return false}
}
async function neighbor(view,i){if(i<0||i>=view.records.length)return null;return {uid:view.records[i].uid,digest:view.digests[i],index:i,path:(await inclusion(view.mapLeaves,i)).map(hex)}}
export async function directoryProof(view,u){if(!uid(u))throw fail();const index=view.records.findIndex(r=>r.uid>=u);if(index>=0&&view.records[index].uid===u)return {found:true,record:structuredClone(view.records[index]),index,path:(await inclusion(view.mapLeaves,index)).map(hex)};const n=index<0?view.records.length:index;return {found:false,left:await neighbor(view,n-1),right:await neighbor(view,n)}}
// Caller MUST first verify a fresh witnessed checkpoint and pin its continuity.
export async function verifyDirectoryProof(head,u,proof){
 try{
  checkHead(head);if(!uid(u)||!proof||typeof proof.found!=='boolean')return false
  const r=unhex(head.mapRoot,32),check=async x=>!!x&&uid(x.uid)&&token(x.digest)&&size(x.index)&&Array.isArray(x.path)&&await verifyInclusion(await mapLeaf(x.uid,x.digest),x.index,head.mapSize,r,x.path.map(y=>unhex(y,32)))
  if(proof.found){if(proof.record?.uid!==u)return false;return check({uid:u,digest:hex(await hash(recordText(proof.record))),index:proof.index,path:proof.path})}
  const {left,right}=proof;if(head.mapSize===0)return left===null&&right===null&&head.mapRoot===hex(await root([]))
  if(left!==null&&(!await check(left)||!(left.uid<u)))return false;if(right!==null&&(!await check(right)||!(u<right.uid)))return false
  if(!left)return !!right&&right.index===0;if(!right)return left.index===head.mapSize-1;return left.index+1===right.index
 }catch{return false}
}
