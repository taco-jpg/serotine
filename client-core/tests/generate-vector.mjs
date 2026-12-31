// Public-only, synthetic fixture; the fixed scalar is NEVER a real identity.
// ECDSA WebCrypto signatures are randomized, so regenerate only intentionally.
import { createECDH, webcrypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const crypto = webcrypto;
const encode = new TextEncoder();
const ec = createECDH('prime256v1');
const d = Buffer.alloc(32, 7);
ec.setPrivateKey(d);
const point = ec.getPublicKey();
const address = point.toString('hex');
const key = await crypto.subtle.importKey('jwk', {
  kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'),
  y: point.subarray(33).toString('base64url'), d: d.toString('base64url'),
  key_ops: ['sign'], ext: false,
}, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
const sign = async text => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encode.encode(text)));
const action = 'event:sync';
const payload = { z: 1, '10': 'ten', '2': 'two', a: 'a\nb\u0000雪🎵', small: 1e-7, large: 1e21, nested: { '01': 'not an index', '0': true, v: [null, -0, 1.25] } };
const proof = { publicKey: address, timestamp: 123456789, nonce: '7eadb399-d7bc-4877-9cd9-c684e8463d8b' };
const requestText = JSON.stringify(['serotine:request:v2', action, address, proof.timestamp, proof.nonce, payload]);
proof.signature = (await sign(requestText)).toString('hex');
const suite = 'Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256';
// Deliberately NOT actual PQ public keys: only exercise the address-binding
// format, strict lengths, canonical encodings and fingerprint.
const bundle = { address, kem: Buffer.alloc(1665, 0x42).toString('base64'), verification: Buffer.alloc(2592, 0x71).toString('base64') };
const bindingText = JSON.stringify([suite, 'address binding', address, bundle.kem, bundle.verification]);
bundle.binding = (await sign(bindingText)).toString('base64');
const alternateBinding = (await sign(bindingText)).toString('base64');
const bundleId = Buffer.from(await crypto.subtle.digest('SHA-512', encode.encode(bindingText))).toString('hex');
writeFileSync(new URL('vector.json', import.meta.url), JSON.stringify({ action, payload, proof, requestText, bundle, alternateBinding, bundleId }, null, 2) + '\n');
