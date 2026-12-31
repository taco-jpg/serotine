// Requires repository npm dependencies and wasm-bindgen's --target nodejs build.
// Runs original v4 TS/noble provider against the actual Rust WASM exports, no relay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';
import { buildSync } from 'esbuild';
import { IDBFactory } from 'fake-indexeddb';
import { createSignedRequest, readLegacyMessage } from '../browser/adapter.mjs';
const require = createRequire(import.meta.url);
const wasm = require(resolve(process.env.SEROTINE_WASM_DIR ?? 'client-core/pkg', 'serotine_client_compat.js'));
const root = new URL('../../', import.meta.url).pathname;
const compiled = buildSync({ absWorkingDir: root, stdin: { resolveDir: root, contents: [
  'export * from "./lib/identity"', 'export * from "./lib/crypto"',
  'export * from "./lib/pq-peer"', 'export * from "./lib/pq-public"',
  'export * from "./lib/request-auth"',
].join('\n') }, bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', write: false }).outputFiles[0].text;
function client() {
  const storage = new Map();
  const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  const mod = { exports: {} };
  new Function('module', 'exports', 'localStorage', 'window', 'fetch', compiled)(mod, mod.exports, localStorage, new EventTarget(), () => { throw new Error('Network forbidden'); });
  return { api: mod.exports, localStorage };
}

test('original v4 provider and real WASM agree on signing, fingerprints and legacy/linked restore decisions', async () => {
  const { api, localStorage } = client();
  const identity = await api.createIdentity();
  const owner = identity.publicKey;
  const key = await api.importKey(identity.privateKey, 'encryption', 'private');
  const device = await api.deviceFor(key);
  const original = device.bundle;
  const id = await api.bundleId(original);
  assert.equal(wasm.authenticatedBundleId(JSON.stringify(original), owner), id);
  wasm.confirmReadback(owner, id, JSON.stringify(original), id);
  assert.throws(() => wasm.confirmReadback(owner, id, 'null', id));
  const payload = { address: owner };
  const ts = await api.createRequestProof('keys:read', payload, identity.privateKey, owner);
  wasm.verifyProof('keys:read', JSON.stringify(payload), JSON.stringify(ts), Date.now());
  const { serotinePQ, ...ec } = identity.privateKey;
  const signing = await webcrypto.subtle.importKey('jwk', { ...ec, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signed = await createSignedRequest(wasm, signing, owner, 'keys:read', payload);
  assert.equal(await api.verifyRequestProof('keys:read', signed.data, signed.proof), true);
  const old = { ...identity, privateKey: ec };
  localStorage.setItem(`serotine_pq_pin:${owner}:${owner}`, id);
  assert.equal(wasm.restoreSeedSource(owner, false, owner, true, id), 'same-owner-saved');
  const restored = await api.restoreValidatedIdentity(old);
  assert.equal(restored.privateKey.serotinePQ, serotinePQ);
  assert.equal(restored.publicKey, owner);
  assert.throws(() => wasm.restoreSeedSource(owner, false, undefined, false, id));
  const linked = client();
  const password = 'synthetic transfer password';
  const encrypted = await api.exportIdentityBackup(identity, password);
  const copy = await linked.api.restoreIdentityBackup(encrypted, password);
  assert.equal(copy.publicKey, owner);
  assert.equal(copy.privateKey.serotinePQ, serotinePQ);
  const linkedDevice = await linked.api.deviceFor(await linked.api.importKey(copy.privateKey, 'encryption', 'private'));
  wasm.checkRestoreBundle(owner, JSON.stringify(linkedDevice.bundle), id);
  assert.equal(await linked.api.bundleId(linkedDevice.bundle), id);
  const different = { ...identity.privateKey, serotinePQ: api.newPrivateSeed() };
  const loser = await api.deviceFor(await api.importKey(different, 'encryption', 'private'));
  assert.throws(() => wasm.checkRestoreBundle(owner, JSON.stringify(loser.bundle), id));
});

test('actual WASM legacy key reads only the existing owner-scoped IndexedDB row', async () => {
  const { api } = client();
  const owner = (await api.createIdentity()).publicKey;
  const peer = (await client().api.createIdentity()).publicKey;
  const storage = new IDBFactory();
  await assert.rejects(readLegacyMessage(wasm, owner, peer, peer, 'one', storage));
  assert.deepEqual(await storage.databases(), []);
  const db = await new Promise((resolve, reject) => {
    const request = storage.open(`serotine-messages:${owner}`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('messages', { keyPath: ['peerPubKey', 'senderPubKey', 'id'] });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const row = { peerPubKey: peer, senderPubKey: peer, id: 'one', content: 'synthetic row', timestamp: 1 };
  await new Promise((resolve, reject) => {
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').put(row);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  assert.deepEqual(await readLegacyMessage(wasm, owner, peer, peer, 'one', storage), row);
  assert.equal(await readLegacyMessage(wasm, owner, peer, peer, 'absent', storage), undefined);
  await assert.rejects(readLegacyMessage(wasm, peer, owner, peer, 'one', storage));
  assert.equal((await storage.databases()).length, 1);
});
