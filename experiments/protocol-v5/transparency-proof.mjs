// RFC 9162 §2.1 Merkle proof verification, research component only.
// Signed, independently witnessed tree heads, latest-value proofs and durable
// checkpoints are required for key transparency; inclusion alone is insufficient.
const subtle=crypto.subtle, valid=x=>x instanceof Uint8Array&&x.length===32
const eq=(a,b)=>valid(a)&&valid(b)&&a.every((x,i)=>x===b[i])
const size=x=>Number.isSafeInteger(x)&&x>=0
async function digest(prefix,...parts){const x=new Uint8Array(1+parts.reduce((n,b)=>n+b.length,0));x[0]=prefix;let i=1;for(const p of parts){x.set(p,i);i+=p.length}return new Uint8Array(await subtle.digest('SHA-256',x))}
export async function leafHash(leaf){if(!(leaf instanceof Uint8Array)||leaf.length>65536)throw Error('Invalid leaf');return digest(0,leaf)}
export async function nodeHash(left,right){if(!valid(left)||!valid(right))throw Error('Invalid node');return digest(1,left,right)}
const goodProof=p=>Array.isArray(p)&&p.length<=64&&p.every(valid)
export async function verifyInclusion(leaf,index,treeSize,root,proof){
 if(!size(index)||!size(treeSize)||index>=treeSize||!valid(leaf)||!valid(root)||!goodProof(proof))return false
 let fn=BigInt(index),sn=BigInt(treeSize-1),r=leaf.slice();const target=Uint8Array.from(root),path=proof.map(x=>Uint8Array.from(x))
 for(const p of path){if(sn===0n)return false;if((fn&1n)!==0n||fn===sn){r=await nodeHash(p,r);while(fn!==0n&&(fn&1n)===0n){fn>>=1n;sn>>=1n}}else r=await nodeHash(r,p);fn>>=1n;sn>>=1n}
 return sn===0n&&eq(r,target)
}
export async function verifyConsistency(first,second,oldRoot,newRoot,proof){
 if(!size(first)||!size(second)||first===0||first>second||!valid(oldRoot)||!valid(newRoot)||!goodProof(proof))return false
 if(first===second)return proof.length===0&&eq(oldRoot,newRoot)
 if(proof.length===0)return false
 const old=Uint8Array.from(oldRoot),next=Uint8Array.from(newRoot),path=proof.map(x=>Uint8Array.from(x));let fn=BigInt(first-1),sn=BigInt(second-1)
 if((BigInt(first)&BigInt(first-1))===0n)path.unshift(old)
 while((fn&1n)!==0n){fn>>=1n;sn>>=1n}
 let fr=path[0],sr=path[0]
 for(const c of path.slice(1)){
  if(sn===0n)return false
  if((fn&1n)!==0n||fn===sn){fr=await nodeHash(c,fr);sr=await nodeHash(c,sr);while(fn!==0n&&(fn&1n)===0n){fn>>=1n;sn>>=1n}}
  else sr=await nodeHash(sr,c)
  fn>>=1n;sn>>=1n
 }
 return sn===0n&&eq(fr,old)&&eq(sr,next)
}
