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
import { createV4PacketProvider } from '../browser/v4-provider.mjs';
const require = createRequire(import.meta.url);
const wasm = require(resolve(process.env.SEROTINE_WASM_DIR ?? 'client-core/pkg', 'serotine_client_compat.js'));
const root = new URL('../../', import.meta.url).pathname;
const compiled = buildSync({ absWorkingDir: root, stdin: { resolveDir: root, contents: [
  'export * from "./lib/identity"', 'export * from "./lib/crypto"',
  'export * from "./lib/pq-peer"', 'export * from "./lib/pq-public"',
  'export * from "./lib/request-auth"',
  'export * from "./lib/message-format"', 'export * from "./lib/composer-mentions"',
  'export * from "./lib/group-admission"', 'export * from "./lib/private-messaging"',
  'export * from "./lib/retention-protocol"',
  'export * from "./lib/messaging-history"', 'export * from "./lib/rust-client"',
].join('\n') }, bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', write: false }).outputFiles[0].text;
function client(fetcher = () => { throw new Error('Network forbidden'); }, engine) {
  const storage = new Map();
  const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  const mod = { exports: {} };
  new Function('module', 'exports', 'localStorage', 'window', 'fetch', '__SEROTINE_CLIENT__', compiled)(mod, mod.exports, localStorage, new EventTarget(), fetcher, engine);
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


// Existing HTTP route and in-memory SQLite only. Every client module, local
// store, key and backup in this test is independently synthetic.
test('Rust transcript + noble/WebCrypto v4 packets interoperate with original clients and linked backups', async t => {
  const { harness, origin } = require('../../tests/support/lifecycle-harness.cjs');
  const h = harness(t);
  const route = h.load(resolve(root, 'app/api/relay/route.ts'));
  const fetcher = async (url, init) => {
    assert.equal(url, '/api/relay');
    return route.POST(new Request(origin + url, init));
  };
  async function newClient(backup, engine) {
    const c = client(fetcher, engine);
    const password = 'synthetic transfer password';
    const identity = backup
      ? await c.api.restoreIdentityBackup(backup, password)
      : await c.api.createIdentity();
    const key = await c.api.importKey(identity.privateKey, 'encryption', 'private');
    const address = identity.publicKey;
    const provider = createV4PacketProvider(wasm, c.api);
    return { ...c, identity, key, address, password, provider };
  }
  const a = await newClient();
  const b = await newClient();
  assert.notEqual(a.address, b.address);
  await a.api.confirmDeviceEnrollment(a.key);
  await b.api.confirmDeviceEnrollment(b.key);

  const rust = await newClient(undefined, wasm);
  assert.equal(rust.api.rustClient, wasm);
  await rust.api.confirmDeviceEnrollment(rust.key);
  const direct = await rust.api.encryptForPeer('rust to legacy', rust.key, b.address);
  assert.equal(await b.api.decryptFromPeer(direct, b.key, rust.address, 'incoming'), 'rust to legacy');
  assert.equal(await rust.api.decryptFromPeer(direct, rust.key, b.address, 'outgoing'), 'rust to legacy');
  const response = await b.api.encryptForPeer('legacy to rust', b.key, rust.address);
  assert.equal(await rust.api.decryptFromPeer(response, rust.key, b.address, 'incoming'), 'legacy to rust');
  for (const field of ['signature', 'pqSignature', 'ciphertext']) {
    const packet = JSON.parse(response);
    packet[field] = (packet[field].startsWith('A') ? 'B' : 'A') + packet[field].slice(1);
    await assert.rejects(rust.api.decryptFromPeer(JSON.stringify(packet), rust.key, b.address, 'incoming'));
  }

  const message = 'synthetic \u{1F9EA} cross-language v4 packet';
  const first = await a.provider.seal(message, a.key, b.address);
  const second = await a.provider.seal(message, a.key, b.address);
  const p = JSON.parse(first);
  assert.equal(p.version, 4);
  assert.equal(first.includes(message), false);
  assert.notEqual(first, second);
  assert.notEqual(p.to.encapsulation, JSON.parse(second).to.encapsulation);
  assert.notEqual(p.sent.encapsulation, JSON.parse(second).sent.encapsulation);
  assert.equal(await b.api.decryptFromPeer(first, b.key, a.address, 'incoming'), message);
  assert.equal(await a.api.decryptFromPeer(first, a.key, b.address, 'outgoing'), message);
  assert.equal(await b.provider.open(first, b.key, a.address, 'incoming'), message);

  // Independently reconstruct the exact public transcripts with WebCrypto and
  // ECMAScript JSON.stringify, not the Rust adapter. Test both role domains.
  const senderId = await a.api.bundleId(p.sender);
  const ctx = [p.suite, 4, a.address, b.address, senderId, p.recipientId, p.iv];
  const { ciphertext, signature, pqSignature, ...header } = p;
  const aad = Buffer.from(JSON.stringify(['payload', ...ctx, p.sender.binding, p.to.encapsulation,
    p.to.wrapped, p.sent.encapsulation, p.sent.wrapped]), 'utf8').toString('base64');
  assert.equal(wasm.headerAad(JSON.stringify(header)), aad);
  assert.equal(wasm.packetSigningText(JSON.stringify(header), ciphertext),
    JSON.stringify([p.suite, 'signed packet', aad, ciphertext]));
  for (const role of ['to', 'sent']) {
    const expected = Buffer.from(await webcrypto.subtle.digest('SHA-512', new TextEncoder().encode(
      JSON.stringify(['key wrap', role, ...ctx, p[role].encapsulation])))).toString('base64');
    assert.equal(wasm.wrapInfo(a.address, b.address, senderId, p.recipientId, p.iv, role, p[role].encapsulation), expected);
  }
  assert.throws(() => wasm.wrapInfo(a.address, b.address, senderId, p.recipientId, p.iv, 'legacy', p.to.encapsulation));

  const reply = await b.api.encryptForPeer('reply from original provider', b.key, a.address);
  assert.equal(await a.provider.open(reply, a.key, b.address, 'incoming'), 'reply from original provider');
  assert.equal(await b.provider.open(reply, b.key, a.address, 'outgoing'), 'reply from original provider');
  const self = await a.provider.seal('self', a.key, a.address);
  assert.equal(await a.provider.open(self, a.key, a.address), 'self');
  assert.equal(await a.provider.open(self, a.key, a.address, 'outgoing'), 'self');
  assert.equal(await a.api.decryptFromPeer(self, a.key, a.address, 'incoming'), 'self');

  const backup = await a.api.exportIdentityBackup(a.identity, a.password);
  const linked = await newClient(backup);
  assert.equal(linked.address, a.address);
  assert.equal(linked.identity.privateKey.serotinePQ, a.identity.privateKey.serotinePQ);
  await linked.api.confirmDeviceEnrollment(linked.key);
  assert.equal(await linked.provider.open(first, linked.key, b.address, 'outgoing'), message);
  assert.equal(await linked.provider.open(reply, linked.key, b.address, 'incoming'), 'reply from original provider');
  const linkedReply = await linked.provider.seal('linked reply', linked.key, b.address);
  assert.equal(await b.api.decryptFromPeer(linkedReply, b.key, a.address, 'incoming'), 'linked reply');

  // Existing server enforces immutable enrollment. A competing seed under the
  // same original P-256 address must not be accepted, nor open the old packet.
  const loser = client(fetcher);
  const losingKey = await loser.api.importKey({ ...a.identity.privateKey, serotinePQ: loser.api.newPrivateSeed() }, 'encryption', 'private');
  await assert.rejects(loser.api.enrollDevice(losingKey), /different post-quantum keys/i);
  const losingProvider = createV4PacketProvider(wasm, loser.api);
  await assert.rejects(losingProvider.open(first, losingKey, b.address, 'outgoing'));
  const absent = await newClient();
  await assert.rejects(a.provider.seal('no fallback', a.key, absent.address), /no post-quantum keys/i);
  const legacyJwk = { ...a.identity.privateKey };
  delete legacyJwk.serotinePQ;
  const oldKey = await a.api.importKey(legacyJwk, 'encryption', 'private');
  await assert.rejects(a.provider.seal('no fallback', oldKey, b.address));
  await assert.rejects(a.provider.open(first, oldKey, b.address, 'outgoing'));

  // PQ-only tampering leaves the ECDSA signature valid, but must still fail.
  const flip = s => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  const patches = [{ version: 3 }, { suite: 'legacy' }, { extra: true }, { recipientId: '0'.repeat(128) }];
  for (const name of ['ciphertext', 'signature', 'pqSignature', 'iv']) patches.push({ [name]: flip(p[name]) });
  for (const name of ['binding', 'kem', 'verification']) patches.push({ sender: { ...p.sender, [name]: flip(p.sender[name]) } });
  for (const role of ['to', 'sent']) for (const name of ['encapsulation', 'wrapped']) {
    patches.push({ [role]: { ...p[role], [name]: flip(p[role][name]) } });
  }
  for (const patch of patches) await assert.rejects(b.provider.open(JSON.stringify({ ...p, ...patch }), b.key, a.address, 'incoming'));
  await assert.rejects(b.provider.open(first.replace('"version":4', '"version":4,"version":4'), b.key, a.address, 'incoming'));
  await assert.rejects(b.provider.open(first, b.key, a.address, 'outgoing'));
  await assert.rejects(a.provider.open(first, a.key, b.address, 'incoming'));
  const pin = 'serotine_pq_pin:' + b.address + ':' + a.address;
  const prior = b.localStorage.getItem(pin);
  assert.equal(prior, senderId);
  b.localStorage.setItem(pin, '0'.repeat(128));
  await assert.rejects(b.provider.open(first, b.key, a.address, 'incoming'));
  b.localStorage.setItem(pin, prior);
  assert.equal(await b.provider.open(first, b.key, a.address, 'incoming'), message);
  const visible = JSON.stringify([first, reply, linkedReply, backup, h.sqlite.prepare('SELECT * FROM PeerEncryptionKey').all()]);
  for (const c of [a, b]) for (const secret of [c.identity.privateKey.d, c.identity.privateKey.serotinePQ]) {
    assert.equal(visible.includes(secret), false);
  }
});

test('Rust and original browser agree on UTF-16 edits, formatting and deletion merges', () => {
  const old = client().api, rust = client(undefined, wasm).api;
  const compare = (name, ...args) => {
    const actual = rust[name](...args);
    assert.deepEqual(actual, old[name](...args), name);
    return actual;
  };
  const { content, span } = compare('insertMention', '🦇 @Lo', {start: 3, end: 6}, 'pk', ' Louis  B. ');
  compare('findMentionQuery', '🦇 @Lo', 6);
  compare('serializeMentionDraft', content, [span]);
  compare('updateMentionSpans', content, 'x ' + content, [span]);
  compare('updateMentionSpans', content, content, [span], span);
  const ticks = String.fromCharCode(96);
  for (const s of ['a $1.5 $$f$$', '🦇 \\(x\\) \\[z\\]', ticks+'x'+ticks, ticks.repeat(3)+'js\nx\n'+ticks.repeat(3),
    ticks.repeat(3)+'\nabc', '\\('+'😀'.repeat(501)+'\\)', '\\\\(old\\)']) compare('parseMessageFormatting', s);
  const marker = (admin, deletedAt) => ({ room: { deletedAt, eventKeys:[admin], messageIds:[admin], leftMembers:[admin],
    group: { admin, epoch:deletedAt, signature: admin }, groupEvents: [{key:'a', receivedAt:deletedAt}] } });
  compare('mergeMessageDeletions', marker('a', 12), marker('b', 3));
  compare('mergeConversationDeletions', marker('a', 8), marker('a', 9));
});

test('Rust shares relay rules for group admission, retention and private history cutoffs', async () => {
  const old = client().api, rust = client(undefined, wasm).api;
  const first = await old.createIdentity(), second = await rust.createIdentity();
  const admin = first.publicKey, invitee = second.publicKey;
  const createdAt = Date.now();
  const invitation = await old.signGroupInvitation({
    id: webcrypto.randomUUID(), groupId: 'group:' + webcrypto.randomUUID(),
    admin, invitee, createdAt, expiresAt: createdAt + 60000,
  }, first);
  assert.equal(await rust.validateGroupInvitation(invitation), true);
  const acceptance = await rust.signGroupAcceptance(invitation, second);
  assert.equal(await rust.validateGroupAcceptance(acceptance), true);
  assert.equal(await old.validateGroupAcceptance(acceptance), true);
  assert.equal(await rust.validateGroupAcceptance({ ...acceptance, acceptedAt: createdAt + 70000 }), false);
  assert.equal(await rust.validateGroupInvitation({ ...invitation, invitee: admin }), false);
  const descriptor = old.retentionDescriptor(invitee, admin, createdAt);
  assert.equal(await rust.retentionScopeId(descriptor), await old.retentionScopeId(descriptor));
  const record = {event: {kind:'private-destroy', author:admin, conversationId:invitee, recipients:[invitee],
    timestamp:123, payload:{destroyBefore:122}}};
  const events = [record, {...record, legacy:true}, {event:{...record.event, payload:{destroyBefore:124}}}];
  assert.deepEqual(rust.privateDestroyCutoffs(events, invitee), old.privateDestroyCutoffs(events, invitee));
  assert.deepEqual(rust.privateDestroyCutoffs(events, invitee), {[admin]:122});
});
