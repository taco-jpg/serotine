// Isolated local workerd/SQLite DO probe. No production URLs or bindings.
// Primitive interop is NOT hybrid KEM compatibility or an operational bot.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {spawnSync} from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),req=createRequire(resolve(root,'package.json'));
const modernRoot=process.env.MANAGED_MINIFLARE_ROOT;
const mfRequire=modernRoot?createRequire(resolve(modernRoot,'package.json')):req;
const {Miniflare,convertV4MiniflareOptions}=modernRoot?mfRequire('miniflare'):req(req.resolve('miniflare',{paths:[dirname(req.resolve('wrangler/package.json'))]}));
const esbuild=req('esbuild');
const source=[
"import {generateEncryptionKeyPair,exportPublicKeyToHex,encryptForPeer,decryptFromPeer} from './lib/crypto';",
"import {ManagedPoller} from './managed-worker/poller.mjs';",
"import {ml_kem1024 as kem} from '@noble/post-quantum/ml-kem.js';",
"import {ml_dsa87 as dsa} from '@noble/post-quantum/ml-dsa.js';",
"const eq=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);",
"const check=(v)=>{if(!v)throw Error('Interoperability assertion failed');};",
"async function nativeProbe(){",
" const s=crypto.subtle;if(typeof s.encapsulateBits!=='function'||typeof s.getPublicKey!=='function')return {supported:false,reason:'modern API absent'};",
" const ks=crypto.getRandomValues(new Uint8Array(64)),ds=crypto.getRandomValues(new Uint8Array(32)),msg=new TextEncoder().encode('synthetic primitive compatibility');",
" let nativeKem,nativeDsa;try{nativeKem=await s.importKey('raw-seed',ks,'ML-KEM-1024',true,['decapsulateBits']);nativeDsa=await s.importKey('raw-seed',ds,'ML-DSA-87',true,['sign']);}catch(e){if(e.name==='NotSupportedError')return {supported:false,reason:'native algorithm or raw seed import unsupported'};throw e;}",
" const k=kem.keygen(ks),d=dsa.keygen(ds);",
" const kp=await s.getPublicKey(nativeKem,['encapsulateBits']),dp=await s.getPublicKey(nativeDsa,['verify']);",
" check(eq(new Uint8Array(await s.exportKey('raw-public',kp)),k.publicKey));check(eq(new Uint8Array(await s.exportKey('raw-public',dp)),d.publicKey));",
" const a=kem.encapsulate(k.publicKey);check(eq(new Uint8Array(await s.decapsulateBits('ML-KEM-1024',nativeKem,a.cipherText)),a.sharedSecret));",
" const b=await s.encapsulateBits('ML-KEM-1024',kp);check(eq(kem.decapsulate(new Uint8Array(b.ciphertext),k.secretKey),new Uint8Array(b.sharedKey)));",
" check(await s.verify('ML-DSA-87',dp,dsa.sign(msg,d.secretKey),msg));check(dsa.verify(new Uint8Array(await s.sign('ML-DSA-87',nativeDsa,msg)),msg,d.publicKey));",
" ks.fill(0);ds.fill(0);k.secretKey.fill(0);d.secretKey.fill(0);return {supported:true,primitiveOnly:true};}",
"export class Probe{constructor(ctx){this.ctx=ctx;this.poller=new ManagedPoller(ctx.storage,{step:async()=>{const ticks=(await ctx.storage.get('ticks'))??0;await ctx.storage.put('ticks',ticks+1);return {done:true};},invoke:async()=>({pending:false})});}async alarm(){await this.poller.alarm();}async fetch(req){if(new URL(req.url).pathname==='/native')return Response.json(await nativeProbe());",
" if(new URL(req.url).pathname==='/arm'){await this.poller.arm();return Response.json({armed:(await this.ctx.storage.getAlarm())!==null});}",
" if(new URL(req.url).pathname==='/ticks')return Response.json({ticks:(await this.ctx.storage.get('ticks'))??0,armed:(await this.ctx.storage.getAlarm())!==null});",
" const a=await generateEncryptionKeyPair(),b=await generateEncryptionKeyPair();const from=await exportPublicKeyToHex(a.publicKey),to=await exportPublicKeyToHex(b.publicKey);",
" const message='SYNTHETIC-DO-V4';const ciphertext=await encryptForPeer(message,a.privateKey,to);check(JSON.parse(ciphertext).version===4);check(!ciphertext.includes(message));",
" await this.ctx.storage.put('ciphertext',ciphertext);check(await decryptFromPeer(await this.ctx.storage.get('ciphertext'),b.privateKey,from,'incoming')===message);",
" return Response.json({v4:true,packetBytes:new TextEncoder().encode(ciphertext).length});}}",
"export default {fetch(req,env){return env.PROBE.get(env.PROBE.idFromName('synthetic-only')).fetch(req);}};"
].join('\n');
const built=await esbuild.build({stdin:{contents:source,resolveDir:root,loader:'ts',sourcefile:'managed-local-do.ts'},bundle:true,format:'esm',platform:'browser',target:'es2022',write:false});
const script=built.outputFiles[0].text;
async function run(flag){
 const options={modules:true,script,compatibilityDate:modernRoot?'2026-12-17':'2026-04-30',compatibilityFlags:flag?['webcrypto_modern_algorithms']:[],durableObjects:{PROBE:{className:'Probe',useSQLite:true}},cf:false};
 // Miniflare 5 changed the configuration schema; use the package's official v4 converter, including bindings, rather than guessing the new shape.
 if(modernRoot)assert.equal(typeof convertV4MiniflareOptions,'function');
 const mf=new Miniflare(modernRoot?{...convertV4MiniflareOptions(options),enableDevRegistry:false}:options);
 try{
  const t=performance.now(),r=await mf.dispatchFetch('http://localhost/v4');assert.equal(r.status,200);const v=await r.json();assert.equal(v.v4,true);console.log(JSON.stringify({localDO:v,wallMs:performance.now()-t,flag}));
  const armed=await mf.dispatchFetch('http://localhost/arm');assert.equal(armed.status,200);assert.equal((await armed.json()).armed,true);
  let tick;const until=Date.now()+10000;
  do{await new Promise(r=>setTimeout(r,200));const rr=await mf.dispatchFetch('http://localhost/ticks');assert.equal(rr.status,200);tick=await rr.json();if(Date.now()>until)throw Error('Local DO alarm did not fire');}while(tick.ticks<1);
  assert.equal(tick.ticks,1);assert.equal(tick.armed,true);console.log(JSON.stringify({localDOAlarm:tick,flag}));
  if(flag){const n=performance.now(),p=await mf.dispatchFetch('http://localhost/native');assert.equal(p.status,200);const result=await p.json();console.log(JSON.stringify({nativePrimitiveProbe:result,wallMs:performance.now()-n}));return result;}
 }finally{await mf.dispose();}
}
if(process.argv.includes('--native-only')){const result=await run(true);if(modernRoot)assert.equal(result?.supported,true,'Modern runtime primitive qualification unavailable');}
else{
 await run(false);
 const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--native-only'],{encoding:'utf8',timeout:60000,maxBuffer:1024*1024,env:process.env});
 process.stdout.write(child.stdout??'');process.stderr.write(child.stderr??'');
 if(child.error)throw child.error;
 if(child.status!==0){if(!modernRoot&&/No such compatibility flag: webcrypto_modern_algorithms/.test(child.stderr??''))console.log('Native primitive probe unsupported by pinned April workerd; exact flag rejection verified');else throw Error('Native probe failed');}
}
console.log('External wall time only; not CPU, peak isolate memory, full hybrid-native compatibility, or production free-tier qualification.');
