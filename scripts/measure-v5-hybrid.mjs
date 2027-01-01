// Opt-in synthetic reference benchmark, not browser or production measurements.
import {performance} from 'node:perf_hooks'
import {randomBytes} from 'node:crypto'
import os from 'node:os'
import assert from 'node:assert/strict'
import {createHybridRatchet,generateHybridDhKey} from '../experiments/protocol-v5/hybrid-ratchet.mjs'
const native=process.env.SEROTINE_TEST_NATIVE==='1'
const kem=native?(await import('../tests/support/v5-openssl-ratchet-kem.mjs')).opensslRatchetKem:(await import('../experiments/protocol-v5/noble-ratchet-kem.mjs')).nobleRatchetKem
const stats=a=>{const x=[...a].sort((a,b)=>a-b),q=p=>+x[Math.ceil(p*x.length)-1].toFixed(3);return {median:q(.5),p95:q(.95),min:q(0.001),max:q(1)}}
async function pair(refreshEvery){const root=randomBytes(32),id=randomBytes(32),bob=await generateHybridDhKey();const a=await createHybridRatchet(root,id,'initiator',bob.publicKey,kem,{protectHeaders:true,refreshEvery}),b=await createHybridRatchet(root,id,'responder',bob,kem,{protectHeaders:true,refreshEvery});root.fill(0);return {a,b}}
const results=[]
for(const bytes of [1,64,1024]){
 const {a,b}=await pair(1024),payload=new Uint8Array(bytes).fill(7),seal=[],open=[],packet=[]
 for(let n=-10;n<100;n++){const t=performance.now(),p=await a.seal(payload),s=performance.now();assert.deepEqual(await b.open(p),payload);const e=performance.now();if(n>=0){seal.push(s-t);open.push(e-s);packet.push(p.length)}}
 results.push({case:'established one-way, protected headers, no KEM refresh',payload:bytes,samples:seal.length,sealMs:stats(seal),openMs:stats(open),packetBytes:stats(packet)});await a.destroy();await b.destroy()
}
{
 const {a,b}=await pair(1),payload=new Uint8Array(64).fill(8),seal=[],open=[],packet=[]
 for(let n=0;n<18;n++){const sender=n%2?b:a,receiver=n%2?a:b,t=performance.now(),p=await sender.seal(payload),s=performance.now();assert.deepEqual(await receiver.open(p),payload);const e=performance.now();if(n>=2){seal.push(s-t);open.push(e-s);packet.push(p.length)}}
 results.push({case:'alternating conversation, protected headers, refreshEvery=1, mixed KEM/control and normal messages',payload:64,samples:seal.length,sealMs:stats(seal),openMs:stats(open),packetBytes:stats(packet)});await a.destroy();await b.destroy()
}
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,provider:native?'OpenSSL CLI synthetic oracle (process overhead included)':'pinned noble JS',results},null,2))
