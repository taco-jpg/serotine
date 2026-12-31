import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignedRequest } from '../browser/adapter.mjs';
const v = JSON.parse(readFileSync(new URL('vector.json', import.meta.url), 'utf8'));
const encode = new TextEncoder();
const key = await webcrypto.subtle.importKey('raw', Buffer.from(v.proof.publicKey, 'hex'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
const verify = (text, signature) => webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, encode.encode(text));

test('public fixture contains exact WebCrypto-signed request text', async () => {
  const p = v.proof;
  const expected = JSON.stringify(['serotine:request:v2', v.action, p.publicKey, p.timestamp, p.nonce, v.payload]);
  assert.equal(expected, v.requestText);
  assert.equal(await verify(expected, Buffer.from(p.signature, 'hex')), true);
  assert.equal(await verify(expected.replace('event:sync', 'event:send'), Buffer.from(p.signature, 'hex')), false);
});

test('binding fingerprint ignores randomized ECDSA signature; changed bytes fail', async () => {
  const { address, kem, verification, binding } = v.bundle;
  const text = JSON.stringify(['Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256', 'address binding', address, kem, verification]);
  for (const signature of [binding, v.alternateBinding]) assert.equal(await verify(text, Buffer.from(signature, 'base64')), true);
  assert.equal(Buffer.from(await webcrypto.subtle.digest('SHA-512', encode.encode(text))).toString('hex'), v.bundleId);
  assert.equal(await verify(text.replace(kem, 'A' + kem.slice(1)), Buffer.from(binding, 'base64')), false);
});

test('browser adapter signs an immutable snapshot and rejects serializer disagreement (boundary stub, not WASM)', async () => {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const address = Buffer.from(await webcrypto.subtle.exportKey('raw', keys.publicKey)).toString('hex');
  const request = { a: 1, nested: { b: 2 } };
  const wasmStub = {
    signingText: (action, json, owner, time, nonce) => JSON.stringify(['serotine:request:v2', action, owner, time, nonce, JSON.parse(json)]),
    verifyProof: (action, json, proof) => {
      assert.equal(JSON.parse(proof).publicKey, address);
      assert.equal(JSON.parse(json).nested.b, 2);
    },
  };
  const pending = createSignedRequest(wasmStub, keys.privateKey, address, 'event:sync', request);
  request.nested.b = 3;
  const { data, proof } = await pending;
  assert.deepEqual(data, { a: 1, nested: { b: 2 } });
  const text = wasmStub.signingText('event:sync', JSON.stringify(data), address, proof.timestamp, proof.nonce);
  assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, keys.publicKey, Buffer.from(proof.signature, 'hex'), encode.encode(text)), true);
  await assert.rejects(createSignedRequest({ ...wasmStub, signingText: () => 'wrong text' }, keys.privateKey, address, 'event:sync', data), /serialization mismatch/);
});
