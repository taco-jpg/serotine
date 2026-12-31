const {test}=require('node:test'),assert=require('node:assert/strict')
const corrupt=s=>(s[0]==='0'?'1':'0')+s.slice(1)
test('Argon2id and AES-256-GCM-SIV backup round trips; wrong password and field tampering fail',async()=>{
 const {createBackupCodec}=await import('../experiments/protocol-v5/protected-backup.mjs'),{pythonBackupProvider}=await import('./support/v5-backup-python.mjs');const codec=createBackupCodec(pythonBackupProvider),plain=Uint8Array.of(1,2,3,4),pw='synthetic test password'
 const a=await codec.seal(plain,pw),b=await codec.seal(plain,pw);assert.notEqual(a.salt,b.salt);assert.notEqual(a.ciphertext,b.ciphertext);assert.deepEqual(await codec.open(a,pw),plain)
 await assert.rejects(codec.open(a,'wrong synthetic password'));for(const k of ['salt','nonce','ciphertext'])await assert.rejects(codec.open({...a,[k]:corrupt(a[k])},pw));await assert.rejects(codec.open({...a,suite:'legacy'},pw));await assert.rejects(codec.open({...a,m:1},pw));await assert.rejects(codec.seal(plain,'short'))
})
test('independent provider matches RFC 8452 C.2 AES-256-GCM-SIV known answer',async()=>{
 const {pythonBackupProvider:p}=await import('./support/v5-backup-python.mjs');const k=new Uint8Array(32),n=new Uint8Array(12);k[0]=1;n[0]=3;assert.equal(Buffer.from(p.encrypt(k,n,new Uint8Array(),new Uint8Array())).toString('hex'),'07f5f4169bbf55a8400cd47ea6fd400f')
})
