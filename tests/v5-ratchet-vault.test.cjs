const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomBytes,createHash}=require('node:crypto')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const msg=n=>Uint8Array.of(n)
async function fixture(t,protectHeaders=false){
 const {createHybridRatchet,generateHybridDhKey}=await import('../experiments/protocol-v5/hybrid-ratchet.mjs')
 const {createRatchetVault}=await import('../experiments/protocol-v5/ratchet-vault.mjs')
 const {openAtomicStore}=await import('../experiments/protocol-v5/atomic-store.mjs')
 const kem=process.env.SEROTINE_TEST_NATIVE==='1'?(await import('./support/v5-openssl-ratchet-kem.mjs')).opensslRatchetKem:(await import('../experiments/protocol-v5/noble-ratchet-kem.mjs')).nobleRatchetKem
 const dir=mkdtempSync(join(tmpdir(),'serotine-research-vault-')),file=join(dir,'test.sqlite'),root=randomBytes(32),id=randomBytes(32),initial=await generateHybridDhKey({persistent:true})
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);let store=openAtomicStore(file)
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
 const roleA='initiator',roleB='responder',every=1
 async function make(role,restore=false){const vault=await createRatchetVault(store,key,id,role);return {vault,ratchet:await createHybridRatchet(restore?null:root,id,role,restore?null:role===roleA?initial.publicKey:initial,kem,{refreshEvery:every,vault,restore,protectHeaders})}}
 const a=await make(roleA),b=await make(roleB);root.fill(0)
 return {a,b,file,id,key,make,createRatchetVault,async restart(){store.close();store=openAtomicStore(file);return {a:await make(roleA,true),b:await make(roleB,true)}},get store(){return store}}
}
test('encrypted state, PQ private prekeys, pending packets and inbound plaintext survive restart',async t=>{
 const f=await fixture(t);let {a,b}=f
 const p=await a.ratchet.seal(msg(1));assert.equal(p[150],1);assert.deepEqual(a.vault.pending()[0].packet,p)
 await a.ratchet.destroy();await b.ratchet.destroy();({a,b}=await f.restart());assert.deepEqual(a.vault.pending()[0].packet,p)
 assert.deepEqual(await b.ratchet.open(p),msg(1));const message=createHash('sha256').update(p).digest('hex');assert.deepEqual(await b.vault.readInbound(message),msg(1))
 const q=await b.ratchet.seal(msg(2));assert.equal(q[150],2);await a.ratchet.destroy();await b.ratchet.destroy();({a,b}=await f.restart());assert.deepEqual(b.vault.pending()[0].packet,q);assert.deepEqual(await a.ratchet.open(q),msg(2))
 const next=await a.ratchet.seal(msg(3));assert.deepEqual(await b.ratchet.open(next),msg(3));await assert.rejects(b.ratchet.open(p));a.vault.acknowledgeVerified(message);assert.ok(!a.vault.pending().some(r=>r.message===message));await a.ratchet.destroy();await b.ratchet.destroy()
})
test('stale process cannot release new ciphertext and corrupted snapshots fail closed',async t=>{
 const f=await fixture(t),stale=await f.make('initiator',true);const p=await f.a.ratchet.seal(msg(7));await assert.rejects(stale.ratchet.seal(msg(8)));assert.equal(f.a.vault.pending().length,1);assert.deepEqual(f.a.vault.pending()[0].packet,p)
 const db=new DatabaseSync(f.file);try{db.prepare("UPDATE sessions SET sealed=zeroblob(length(sealed))").run()}finally{db.close()}
 await assert.rejects(f.make('initiator',true));await assert.rejects(f.make('responder',true));await f.a.ratchet.destroy();await f.b.ratchet.destroy();await stale.ratchet.destroy()
})
test('vault rejects wrong key, role and copied records',async t=>{
 const f=await fixture(t);const wrong=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);const v=await f.createRatchetVault(f.store,wrong,f.id,'initiator');await assert.rejects(v.load())
 const db=new DatabaseSync(f.file);try{const rows=db.prepare('SELECT session,sealed FROM sessions ORDER BY session').all();db.prepare('UPDATE sessions SET sealed=? WHERE session=?').run(rows[0].sealed,rows[1].session)}finally{db.close()}
 const results=await Promise.allSettled([f.a.vault.load(),f.b.vault.load()]);assert.equal(results.filter(x=>x.status==='rejected').length,1)
})

test('protected header state and prior-epoch skipped keys survive encrypted persistence',async t=>{
 const f=await fixture(t,true);let {a,b}=f;const first=await a.ratchet.seal(msg(1)),late=await a.ratchet.seal(msg(2));assert.equal(first[3],4);await b.ratchet.open(first)
 const reply=await b.ratchet.seal(msg(3));await a.ratchet.open(reply);assert.deepEqual(await b.ratchet.open(await a.ratchet.seal(msg(4))),msg(4));await a.ratchet.destroy();await b.ratchet.destroy();({a,b}=await f.restart());assert.deepEqual(await b.ratchet.open(late),msg(2));await assert.rejects(b.ratchet.open(late));assert.deepEqual(await a.ratchet.open(await b.ratchet.seal(msg(5))),msg(5));await a.ratchet.destroy();await b.ratchet.destroy()
})
