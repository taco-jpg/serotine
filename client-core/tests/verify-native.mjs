// Consume actual Rust example output; fail when input is missing or invalid.
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { action, payload, proof } = JSON.parse(readFileSync(0, 'utf8'));
const key = await webcrypto.subtle.importKey('raw', Buffer.from(proof.publicKey, 'hex'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
const text = JSON.stringify(['serotine:request:v2', action, proof.publicKey, proof.timestamp, proof.nonce, payload]);
assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(proof.signature, 'hex'), new TextEncoder().encode(text)), true);
console.log('Native proof verified by WebCrypto.');
