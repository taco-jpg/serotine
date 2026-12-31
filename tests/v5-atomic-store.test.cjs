const {test}=require('node:test')
const assert=require('node:assert/strict')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const U=n=>'s5:'+n.repeat(128), I=n=>n.repeat(128), T=n=>n.repeat(64)
const B=n=>Uint8Array.of(n), now=Date.now()
const proof=(u,d,n,epoch=1)=>({uid:U(u),device:I(d),epoch,nonce:T(n),timestamp:now})
async function fixture(t){
  const {openAtomicStore}=await import('../experiments/protocol-v5/atomic-store.mjs')
  const dir=mkdtempSync(join(tmpdir(),'serotine-v5-test-')), file=join(dir,'test.sqlite')
  let store=openAtomicStore(file); t.after(()=>{store?.close();rmSync(dir,{recursive:true,force:true})})
  return {get store(){return store},restart(){store.close();store=openAtomicStore(file)},other(){return openAtomicStore(file)}}
}
test('one-time public prekeys survive restart; epoch rotation and revocation are enforced',async t=>{
  const f=await fixture(t); let s=f.store
  for(const [u,d] of [['a','1'],['b','2'],['c','3']]) s.registerVerifiedDevice(U(u),I(d),1,now+60000,now)
  s.publishVerifiedPrekey(proof('b','2','1'),I('a'),B(9),now+30000,now)
  const other=f.other(); try {
    assert.deepEqual(other.claimVerifiedPrekey(proof('a','1','2'),U('b'),I('2'),now),{prekey:I('a'),bundle:B(9)})
    assert.throws(()=>s.claimVerifiedPrekey(proof('c','3','3'),U('b'),I('2'),now))
  }finally{other.close()}
  f.restart();s=f.store
  assert.throws(()=>s.publishVerifiedPrekey(proof('b','2','4'),I('a'),B(9),now+30000,now))
  s.publishVerifiedPrekey(proof('b','2','5'),I('b'),B(8),now+30000,now)
  assert.throws(()=>s.publishVerifiedPrekey(proof('b','2','5'),I('c'),B(8),now+30000,now))
  s.registerVerifiedDevice(U('b'),I('2'),2,now+60000,now)
  assert.throws(()=>s.claimVerifiedPrekey(proof('a','1','6'),U('b'),I('2'),now))
  assert.throws(()=>s.publishVerifiedPrekey(proof('b','2','7'),I('c'),B(8),now+30000,now))
  s.publishVerifiedPrekey(proof('b','2','7',2),I('c'),B(8),now+30000,now)
  s.revokeVerifiedDevice(U('b'),I('2'))
  assert.throws(()=>s.claimVerifiedPrekey(proof('a','1','8'),U('b'),I('2'),now))
  assert.throws(()=>s.registerVerifiedDevice(U('b'),I('2'),3,now+60000,now))
})
test('atomic state and outbox, stale writer rejection, exact packet recovery and deduplication',async t=>{
  const f=await fixture(t);let s=f.store; const session=I('d')
  s.createSession(session,B(1)); s.commitOutbound(session,0,B(2),T('a'),B(10))
  const other=f.other();try{assert.throws(()=>other.commitOutbound(session,0,B(3),T('b'),B(11)))}finally{other.close()}
  assert.throws(()=>s.commitOutbound(session,1,B(9),T('a'),B(99)))
  assert.deepEqual(s.readSession(session),{version:1,sealed:B(2)})
  f.restart();s=f.store;assert.deepEqual(s.pending(session),[{message:T('a'),packet:B(10)}])
  s.commitInbound(session,1,B(3),T('b'),B(20));assert.throws(()=>s.commitInbound(session,2,B(4),T('b'),B(21)))
  assert.deepEqual(s.readSession(session),{version:2,sealed:B(3)})
  s.acknowledgeVerified(session,T('a'));f.restart();assert.deepEqual(f.store.pending(session),[])
  assert.throws(()=>f.store.commitOutbound(session,2,B(9),T('a'),B(99)))
  assert.deepEqual(f.store.readSession(session),{version:2,sealed:B(3)})
})
