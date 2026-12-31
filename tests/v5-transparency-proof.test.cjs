const {test}=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto')
const H=(n,...p)=>new Uint8Array(createHash('sha256').update(Uint8Array.of(n)).update(Buffer.concat(p)).digest())
const split=n=>2**Math.floor(Math.log2(n-1))
function tree(l){if(l.length===1)return H(0,l[0]);const k=split(l.length);return H(1,tree(l.slice(0,k)),tree(l.slice(k)))}
function inclusion(i,l){if(l.length===1)return [];const k=split(l.length);return i<k?[...inclusion(i,l.slice(0,k)),tree(l.slice(k))]:[...inclusion(i-k,l.slice(k)),tree(l.slice(0,k))]}
function consistency(m,l,b=true){if(m===l.length)return b?[]:[tree(l)];const k=split(l.length);return m<=k?[...consistency(m,l.slice(0,k),b),tree(l.slice(k))]:[...consistency(m-k,l.slice(k),false),tree(l.slice(0,k))]}
const corrupt=b=>{const c=b.slice();c[0]^=1;return c}
test('RFC 9162 inclusion and consistency proofs for every position and prefix in 1..32 leaves',async()=>{
 const p=await import('../experiments/protocol-v5/transparency-proof.mjs');const leaves=Array.from({length:32},(_,i)=>Uint8Array.of(i));
 for(let n=1;n<=32;n++){const l=leaves.slice(0,n),root=tree(l);for(let i=0;i<n;i++){const leaf=await p.leafHash(l[i]);assert.deepEqual(leaf,H(0,l[i]));const path=inclusion(i,l);assert.equal(await p.verifyInclusion(leaf,i,n,root,path),true);assert.equal(await p.verifyInclusion(leaf,i,n,corrupt(root),path),false)}for(let m=1;m<=n;m++){const path=consistency(m,l),old=tree(l.slice(0,m));assert.equal(await p.verifyConsistency(m,n,old,root,path),true);assert.equal(await p.verifyConsistency(m,n,old,corrupt(root),path),false)}}
})
test('reject extra, truncated, substituted, oversized and rollback proofs',async()=>{
 const p=await import('../experiments/protocol-v5/transparency-proof.mjs'),l=Array.from({length:7},(_,i)=>Uint8Array.of(i)),r=tree(l),old=tree(l.slice(0,3)),a=inclusion(2,l),b=consistency(3,l),leaf=H(0,l[2]);
 for(const bad of [[...a,a[0]],a.slice(1),[corrupt(a[0]),...a.slice(1)],Array(65).fill(a[0])])assert.equal(await p.verifyInclusion(leaf,2,7,r,bad),false)
 for(const bad of [[...b,b[0]],b.slice(1),[corrupt(b[0]),...b.slice(1)]])assert.equal(await p.verifyConsistency(3,7,old,r,bad),false)
 assert.equal(await p.verifyConsistency(7,3,r,old,b),false);assert.equal(await p.verifyInclusion(leaf,7,7,r,a),false);assert.equal(await p.verifyConsistency(0,7,old,r,b),false)
})
