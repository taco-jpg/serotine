// Node/SQLite reference relay for the experimental PQ identity protocol.
// Not a production endpoint, network server, or Rust/D1 integration.
// All cryptographic checks occur before a transaction; trusted row/epoch and
// operation authorization are rechecked under the same lock as nonce/effect.
import {DatabaseSync} from 'node:sqlite'
import {relayPayload} from './pq-relay-wire.mjs'
export {relayPayload}
const enc=new TextEncoder(),fail=()=>Error('Invalid or unauthorized v5 relay operation')
const uid=x=>typeof x==='string'&&/^s5:[0-9a-f]{128}$/.test(x),id=x=>typeof x==='string'&&/^[0-9a-f]{128}$/.test(x),token=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const time=x=>Number.isSafeInteger(x)&&x>0,hex=x=>typeof x==='string'&&x.length%2===0&&/^[0-9a-f]+$/.test(x)
const exact=(o,k)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x))
const copy=x=>JSON.parse(JSON.stringify(x))
const MAX_PACKET=262144,MAX_DEVICES=8,MAX_MEMBERS=20
const sorted=x=>Array.isArray(x)&&x.length<=MAX_MEMBERS&&x.every(uid)&&x.every((v,i)=>i===0||x[i-1]<v)
const certKeys=['uid','device','publicKey','epoch','issued','expires','mlSignature','slhSignature']
function canonicalCert(c){if(!exact(c,certKeys))throw fail();return certKeys.map(k=>c[k])}
function packet(p){if(!exact(p,['uid','device','packet'])||!uid(p.uid)||!id(p.device)||!hex(p.packet)||p.packet.length>MAX_PACKET*2)throw fail();return [p.uid,p.device,p.packet]}
export function openPqRelay(path,auth,{clock=Date.now,allowContact=()=>false}={}){
 const db=new DatabaseSync(path);db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS account(uid TEXT PRIMARY KEY,root TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS device(uid TEXT,device TEXT,epoch INTEGER NOT NULL,expires INTEGER NOT NULL,cert TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(uid,device),FOREIGN KEY(uid) REFERENCES account(uid));
 CREATE TABLE IF NOT EXISTS directory_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,event TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS nonce(uid TEXT,principal TEXT,nonce TEXT,expires INTEGER,PRIMARY KEY(uid,principal,nonce));
 CREATE TABLE IF NOT EXISTS prekey(uid TEXT,device TEXT,id TEXT,bundle TEXT,expires INTEGER,consumed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(uid,device,id),FOREIGN KEY(uid,device) REFERENCES device(uid,device));
 CREATE TABLE IF NOT EXISTS grp(id TEXT PRIMARY KEY,owner TEXT NOT NULL,epoch INTEGER NOT NULL,members TEXT NOT NULL,manifest TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS delivery(sender TEXT,senderDevice TEXT,id TEXT,recipient TEXT,recipientDevice TEXT,packet TEXT,groupId TEXT,groupEpoch INTEGER,acked INTEGER DEFAULT 0,PRIMARY KEY(sender,senderDevice,id,recipient,recipientDevice));`)
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}
 const account=u=>db.prepare('SELECT root FROM account WHERE uid=?').get(u)
 const active=(u,d,now)=>db.prepare('SELECT * FROM device WHERE uid=? AND device=? AND revoked=0 AND expires>?').get(u,d,now)
 const devices=(u,now)=>db.prepare('SELECT * FROM device WHERE uid=? AND revoked=0 AND expires>? ORDER BY device').all(u,now)
 const consume=(p,principal,now)=>{if(!time(now)||!time(p.timestamp)||Math.abs(now-p.timestamp)>60000||!token(p.nonce))throw fail();db.prepare('INSERT INTO nonce VALUES (?,?,?,?)').run(p.uid,principal,p.nonce,p.timestamp+60001)}
 const contact=(actor,target,action)=>actor===target||allowContact(actor,target,action)===true
 const group=g=>db.prepare('SELECT * FROM grp WHERE id=?').get(g)
 const members=g=>JSON.parse(g.members)
 function checkDelivery(from,fromDevice,to,now){if(from===to.uid&&fromDevice===to.device||!active(to.uid,to.device,now))throw fail()}
 function insertDelivery(p,msg,to,g=null,e=null){db.prepare('INSERT INTO delivery(sender,senderDevice,id,recipient,recipientDevice,packet,groupId,groupEpoch) VALUES (?,?,?,?,?,?,?,?)').run(p.uid,p.device,msg,to.uid,to.device,to.packet,g,e)}
 async function enroll(d,p,raw){
  const c=d.certificate,now=clock()
  if(!await auth.verifyDeviceCertificate(c.uid,d.root,c,now)||!await auth.verifyRequest(c,p,'device:enroll',raw,now))throw fail()
  const storedRoot=JSON.stringify([d.root.ml,d.root.slh]),storedCert=JSON.stringify(Object.fromEntries(certKeys.map(k=>[k,c[k]])))
  return tx(()=>{
   const at=clock();if(c.expires<=at)throw fail();const existing=account(c.uid);if(existing&&existing.root!==storedRoot)throw fail()
   if(!existing)db.prepare('INSERT INTO account VALUES (?,?)').run(c.uid,storedRoot)
   const old=db.prepare('SELECT * FROM device WHERE uid=? AND device=?').get(c.uid,c.device)
   if(old?.revoked||old&&old.epoch>c.epoch||old&&old.epoch===c.epoch&&old.cert!==storedCert)throw fail()
   if((!old||old.expires<=at)&&devices(c.uid,at).length>=MAX_DEVICES)throw fail()
   consume(p,p.device,at)
   if(!old)db.prepare('INSERT INTO device(uid,device,epoch,expires,cert) VALUES (?,?,?,?,?)').run(c.uid,c.device,c.epoch,c.expires,storedCert)
   else if(old.epoch<c.epoch){db.prepare('UPDATE device SET epoch=?,expires=?,cert=? WHERE uid=? AND device=?').run(c.epoch,c.expires,storedCert,c.uid,c.device);db.prepare('UPDATE prekey SET consumed=1 WHERE uid=? AND device=?').run(c.uid,c.device)}
   db.prepare('INSERT INTO directory_log(event) VALUES (?)').run(JSON.stringify({action:'device:enroll',data:d,proof:p,at}));return {success:true}
  })
 }
 async function revoke(d,p,raw){const a=account(p.uid),now=clock();if(!a)throw fail();const [ml,slh]=JSON.parse(a.root);if(!await auth.verifyRootRequest(p.uid,{ml,slh},p,'device:revoke',raw,now))throw fail();return tx(()=>{if(account(p.uid)?.root!==a.root)throw fail();const at=clock();consume(p,'root',at);if(db.prepare('UPDATE device SET revoked=1 WHERE uid=? AND device=?').run(p.uid,d.device).changes!==1)throw fail();db.prepare('UPDATE prekey SET consumed=1 WHERE uid=? AND device=?').run(p.uid,d.device);db.prepare("UPDATE delivery SET acked=1,packet='' WHERE recipient=? AND recipientDevice=?").run(p.uid,d.device);db.prepare('INSERT INTO directory_log(event) VALUES (?)').run(JSON.stringify({action:'device:revoke',data:d,proof:p,at}));return {success:true}})}
 return Object.freeze({
  async execute(action,data,proof){
   // Snapshot exact inputs before asynchronous cryptographic verification.
   if(!data||!proof||typeof proof.uid!=='string'||!uid(proof.uid))throw fail()
   const d=copy(data),p=copy(proof),raw=relayPayload(action,d)
   if(action==='device:enroll')return enroll(d,p,raw)
   if(action==='device:revoke')return revoke(d,p,raw)
   if(!id(p.device))throw fail();const row=active(p.uid,p.device,clock())
   if(!row||!await auth.verifyRequest(JSON.parse(row.cert),p,action,raw,clock()))throw fail()
   return tx(()=>{
    const now=clock(),current=active(p.uid,p.device,now);if(!current||current.epoch!==p.epoch||current.cert!==row.cert)throw fail();consume(p,p.device,now)
    switch(action){
     case 'device:list':{if(!contact(p.uid,d.uid,action))throw fail();const a=account(d.uid);if(!a)throw fail();const [ml,slh]=JSON.parse(a.root);return {root:{ml,slh},certificates:devices(d.uid,now).map(r=>JSON.parse(r.cert))}}
     case 'prekey:publish':{if(d.expires<=now||d.expires-now>7*86400000||db.prepare('SELECT count(*) n FROM prekey WHERE uid=? AND device=? AND expires>? AND consumed=0').get(p.uid,p.device,now).n>=128)throw fail();db.prepare('INSERT INTO prekey(uid,device,id,bundle,expires) VALUES (?,?,?,?,?)').run(p.uid,p.device,d.id,d.bundle,d.expires);return {success:true}}
     case 'prekey:claim':{if(!contact(p.uid,d.uid,action)||!active(d.uid,d.device,now))throw fail();const r=db.prepare('SELECT id,bundle FROM prekey WHERE uid=? AND device=? AND consumed=0 AND expires>? ORDER BY expires,id LIMIT 1').get(d.uid,d.device,now);if(!r||db.prepare('UPDATE prekey SET consumed=1 WHERE uid=? AND device=? AND id=? AND consumed=0').run(d.uid,d.device,r.id).changes!==1)throw fail();return r}
     case 'group:create':case 'group:update':{
      if(!d.members.includes(p.uid)||!d.members.every(u=>account(u)&&contact(p.uid,u,action)))throw fail();const old=group(d.group)
      if(action==='group:create'?(!!old||d.epoch!==1):(!old||old.owner!==p.uid||d.epoch!==old.epoch+1))throw fail()
      const manifest=JSON.stringify({action,data:d,proof:p,certificate:JSON.parse(row.cert)})
      if(!old)db.prepare('INSERT INTO grp VALUES (?,?,?,?,?)').run(d.group,p.uid,d.epoch,JSON.stringify(d.members),manifest)
      else db.prepare('UPDATE grp SET epoch=?,members=?,manifest=? WHERE id=?').run(d.epoch,JSON.stringify(d.members),manifest,d.group)
      return {success:true}
     }
     case 'group:read':{const g=group(d.group);if(!g||!members(g).includes(p.uid))throw fail();return JSON.parse(g.manifest)}
     case 'message:send':{if(!contact(p.uid,d.to.uid,action))throw fail();checkDelivery(p.uid,p.device,d.to,now);insertDelivery(p,d.id,d.to);return {success:true}}
     case 'group:send':{
      const g=group(d.group);if(!g||g.epoch!==d.epoch||!members(g).includes(p.uid))throw fail()
      const expected=members(g).flatMap(u=>devices(u,now).filter(r=>u!==p.uid||r.device!==p.device).map(r=>u+':'+r.device)).sort(),actual=d.to.map(r=>r.uid+':'+r.device).sort()
      if(expected.length!==actual.length||expected.some((v,i)=>v!==actual[i])||new Set(d.to.map(r=>r.packet)).size!==d.to.length)throw fail()
      for(const to of d.to){checkDelivery(p.uid,p.device,to,now);insertDelivery(p,d.id,to,d.group,d.epoch)}return {success:true}
     }
     case 'event:poll':return db.prepare('SELECT sender,senderDevice,id,packet,groupId,groupEpoch FROM delivery WHERE recipient=? AND recipientDevice=? AND acked=0 ORDER BY rowid LIMIT 50').all(p.uid,p.device)
     case 'event:ack':{db.prepare("UPDATE delivery SET acked=1,packet='' WHERE sender=? AND senderDevice=? AND id=? AND recipient=? AND recipientDevice=?").run(d.sender,d.device,d.id,p.uid,p.device);return {success:true}}
     default:throw fail()
    }
   })
  },
  // Local witness fixture only. Do not expose this full log as an unauthenticated HTTP route.
  directoryLog(){return db.prepare('SELECT event FROM directory_log ORDER BY seq').all().map(r=>r.event)},
  close(){db.close()},
 })
}
