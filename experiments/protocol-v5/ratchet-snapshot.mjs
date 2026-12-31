// Internal research snapshot codec. Use only inside an authenticated local vault.
// Exportable ECDH keys are required for persistence; no claim of secure erasure.
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true}),subtle=crypto.subtle
const fail=()=>Error('Invalid research ratchet snapshot')
const H=x=>x==null?null:Array.from(x,v=>v.toString(16).padStart(2,'0')).join('')
function B(x,n,max=n){if(typeof x!=='string'||x.length%2||x.length<2*n||x.length>2*max||!/^[0-9a-f]+$/.test(x))throw fail();return Uint8Array.from(x.match(/../g),s=>parseInt(s,16))}
const optional=(x,n,max=n)=>x===null?null:B(x,n,max)
const count=x=>{if(!Number.isSafeInteger(x)||x<0||x>=0xffffffff)throw fail();return x}
const array=(x,max)=>{if(!Array.isArray(x)||x.length>max)throw fail();return x}
function keys(x,pattern,max){const m=new Map();for(const entry of array(x,max)){if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||!pattern.test(entry[0])||m.has(entry[0]))throw fail();m.set(entry[0],B(entry[1],32))}return m}
export async function encodeRatchetSnapshot(sid,dir,every,ec,pq,he){
 const d={v:1,sid:H(sid),dir,every,he,ec:{rk:H(ec.rk),privateKey:await subtle.exportKey('jwk',ec.own.privateKey),publicKey:H(ec.own.publicKey),remote:H(ec.remote),ckS:H(ec.ckS),ckR:H(ec.ckR),ns:ec.ns,nr:ec.nr,pn:ec.pn,skipped:[...ec.skipped].map(([k,v])=>[k,H(v)]),retired:[...ec.retired],hkS:H(ec.hkS),hkR:H(ec.hkR),nhkS:H(ec.nhkS),nhkR:H(ec.nhkR),oldHeaders:[...ec.oldHeaders].map(([k,v])=>[k,H(v)])},pq:{rk:H(pq.rk),send:H(pq.send),ns:pq.ns,epoch:pq.epoch,receivers:[...pq.receivers].map(([k,v])=>[k,H(v.key),v.n]),skipped:[...pq.skipped].map(([k,v])=>[k,H(v)]),own:pq.own?{pk:H(pq.own.pk),sk:H(pq.own.sk)}:null,peer:H(pq.peer),response:H(pq.response),receivedResponse:H(pq.receivedResponse),peerConfirmed:pq.peerConfirmed}}
 const result=enc.encode(JSON.stringify(d));if(result.length>1000000)throw fail();return result
}
export async function decodeRatchetSnapshot(raw,sid,dir,every,he){
 if(!(raw instanceof Uint8Array)||raw.length>1000000)throw fail()
 const d=JSON.parse(dec.decode(raw));if(d.v!==1||d.sid!==H(sid)||d.dir!==dir||d.every!==every||d.he!==he)throw fail()
 const e=d.ec,p=d.pq,ec={rk:B(e.rk,32),own:null,remote:optional(e.remote,97),ckS:optional(e.ckS,32),ckR:optional(e.ckR,32),ns:count(e.ns),nr:count(e.nr),pn:count(e.pn),skipped:keys(e.skipped,/^04[0-9a-f]{192}:[0-9]{1,10}$/,128),retired:new Set(array(e.retired,4096)),persist:true,he,hkS:optional(e.hkS,32),hkR:optional(e.hkR,32),nhkS:optional(e.nhkS,32),nhkR:optional(e.nhkR,32),oldHeaders:keys(e.oldHeaders,/^04[0-9a-f]{192}$/,128)}
 if(ec.retired.size!==e.retired.length||[...ec.retired].some(x=>typeof x!=='string'||!/^04[0-9a-f]{192}$/.test(x)))throw fail()
 const jwk=e.privateKey,alg={name:'ECDH',namedCurve:'P-384'}
 if(jwk?.kty!=='EC'||jwk.crv!=='P-384'||typeof jwk.d!=='string')throw fail()
 const privateKey=await subtle.importKey('jwk',jwk,alg,true,['deriveBits'])
 const publicKey=B(e.publicKey,97),pub=await subtle.importKey('jwk',{kty:'EC',crv:'P-384',x:jwk.x,y:jwk.y,ext:true},alg,true,[])
 if(H(new Uint8Array(await subtle.exportKey('raw',pub)))!==e.publicKey)throw fail()
 ec.own={privateKey,publicKey}
 const pq={rk:B(p.rk,32),send:B(p.send,32),ns:count(p.ns),epoch:count(p.epoch),receivers:new Map(),skipped:keys(p.skipped,/^[0-9]{1,10}:[0-9]{1,10}$/,128),own:p.own===null?null:{pk:B(p.own.pk,1568),sk:B(p.own.sk,1,16384)},peer:optional(p.peer,1568),response:optional(p.response,1568),receivedResponse:optional(p.receivedResponse,1568),peerConfirmed:p.peerConfirmed}
 if(typeof pq.peerConfirmed!=='boolean')throw fail()
 for(const r of array(p.receivers,2)){if(!Array.isArray(r)||r.length!==3)throw fail();const epoch=count(r[0]);if(epoch>pq.epoch||epoch<pq.epoch-1||pq.receivers.has(epoch))throw fail();pq.receivers.set(epoch,{key:B(r[1],32),n:count(r[2])})}
 if(!pq.receivers.has(pq.epoch))throw fail();return {ec,pq}
}
