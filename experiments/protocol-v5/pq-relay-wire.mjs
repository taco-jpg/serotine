// Experimental shared canonical request encoding for clients and reference relay.
const enc=new TextEncoder(),fail=()=>Error('Invalid or unauthorized v5 relay operation')
const uid=x=>typeof x==='string'&&/^s5:[0-9a-f]{128}$/.test(x),id=x=>typeof x==='string'&&/^[0-9a-f]{128}$/.test(x),token=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const time=x=>Number.isSafeInteger(x)&&x>0,hex=x=>typeof x==='string'&&x.length%2===0&&/^[0-9a-f]+$/.test(x)
const exact=(o,k)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x))
const MAX_PACKET=262144,MAX_DEVICES=8,MAX_MEMBERS=20
const sorted=x=>Array.isArray(x)&&x.length<=MAX_MEMBERS&&x.every(uid)&&x.every((v,i)=>i===0||x[i-1]<v)
const certKeys=['uid','device','publicKey','epoch','issued','expires','mlSignature','slhSignature']
function canonicalCert(c){if(!exact(c,certKeys))throw fail();return certKeys.map(k=>c[k])}
function packet(p){if(!exact(p,['uid','device','packet'])||!uid(p.uid)||!id(p.device)||!hex(p.packet)||p.packet.length>MAX_PACKET*2)throw fail();return [p.uid,p.device,p.packet]}
// Only explicitly allowed actions and exact fields; signatures cover these
// arrays, not untrusted object property order or a caller-supplied payload hash.
export function relayPayload(action,d){
 let body
 switch(action){
  case 'device:enroll':if(!exact(d,['root','certificate'])||!exact(d.root,['ml','slh']))throw fail();body=[d.root.ml,d.root.slh,canonicalCert(d.certificate)];break
  case 'device:revoke':if(!exact(d,['device'])||!id(d.device))throw fail();body=[d.device];break
  case 'device:list':if(!exact(d,['uid'])||!uid(d.uid))throw fail();body=[d.uid];break
  case 'prekey:publish':if(!exact(d,['id','bundle','expires'])||!id(d.id)||!hex(d.bundle)||d.bundle.length>131072||!time(d.expires))throw fail();body=[d.id,d.bundle,d.expires];break
  case 'prekey:claim':if(!exact(d,['uid','device'])||!uid(d.uid)||!id(d.device))throw fail();body=[d.uid,d.device];break
  case 'group:create':case 'group:update':if(!exact(d,['group','epoch','members'])||!token(d.group)||!time(d.epoch)||!sorted(d.members)||!d.members.length)throw fail();body=[d.group,d.epoch,d.members];break
  case 'group:read':if(!exact(d,['group'])||!token(d.group))throw fail();body=[d.group];break
  case 'message:send':if(!exact(d,['id','to'])||!token(d.id))throw fail();body=[d.id,packet(d.to)];break
  case 'group:send':if(!exact(d,['id','group','epoch','to'])||!token(d.id)||!token(d.group)||!time(d.epoch)||!Array.isArray(d.to)||d.to.length>MAX_MEMBERS*MAX_DEVICES)throw fail();body=[d.id,d.group,d.epoch,d.to.map(packet)];break
  case 'event:poll':if(!exact(d,[]))throw fail();body=[];break
  case 'event:ack':if(!exact(d,['id','sender','device'])||!token(d.id)||!uid(d.sender)||!id(d.device))throw fail();body=[d.id,d.sender,d.device];break
  default:throw fail()
 }
 const raw=enc.encode(JSON.stringify(['Serotine reference v5 relay',action,body]));if(raw.length>20*1024*1024)throw fail();return raw
}
