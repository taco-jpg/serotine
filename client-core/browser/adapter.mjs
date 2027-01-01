// Optional browser adapter. Not imported by the live app. Pass the initialized
// wasm-bindgen exports, the existing nonextractable ECDSA signing CryptoKey,
// and the same JSON-safe payload that would be transmitted to the relay.
export async function createSignedRequest(wasm, signingKey, address, action, payload) {
  const payloadJSON = JSON.stringify(payload);
  if (payloadJSON === undefined) throw new Error('Invalid request payload');
  const data = JSON.parse(payloadJSON);
  const timestamp = Date.now();
  const nonce = globalThis.crypto.randomUUID();
  const text = wasm.signingText(action, payloadJSON, address, timestamp, nonce);
  // Check JS serialization parity before using the identity's signing key.
  if (text !== JSON.stringify(['serotine:request:v2', action, address, timestamp, nonce, data])) {
    throw new Error('Request serialization mismatch');
  }
  const bytes = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, signingKey, new TextEncoder().encode(text));
  const signature = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  const proof = { publicKey: address, timestamp, nonce, signature };
  // A mismatched signing key, stale timestamp, or invalid wire proof fails closed.
  wasm.verifyProof(action, payloadJSON, JSON.stringify(proof), Date.now());
  return { data, proof };
}

// Exactly one existing owner-scoped legacy message, no schema upgrade, no
// history scan, no writes. Missing database/blocked storage reject, rather
// than being misreported as missing history. This is a raw row, not a display
// decision: the live store still owns deletion markers and retention filters.
export function readLegacyMessage(wasm, owner, peer, sender, id, storage = globalThis.indexedDB) {
  const { database, key } = JSON.parse(wasm.legacyMessageKey(owner, peer, sender, id));
  if (!storage) return Promise.reject(new Error('IndexedDB unavailable'));
  return new Promise((resolve, reject) => {
    const request = storage.open(database);
    let settled = false;
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    request.onupgradeneeded = () => {
      request.transaction.abort();
      fail(new Error('Existing history database unavailable'));
    };
    request.onblocked = () => fail(new Error('History database blocked'));
    request.onerror = () => fail(request.error ?? new Error('History database unavailable'));
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      try {
        if (db.version !== 1 || !db.objectStoreNames.contains('messages')) throw new Error('Unsupported history database');
        const tx = db.transaction('messages', 'readonly');
        const store = tx.objectStore('messages');
        if (JSON.stringify(store.keyPath) !== JSON.stringify(['peerPubKey', 'senderPubKey', 'id'])) throw new Error('Unexpected history key');
        const read = store.get(key);
        let result;
        read.onsuccess = () => { result = read.result; };
        read.onerror = () => fail(read.error ?? new Error('History read failed'));
        tx.onabort = () => { db.close(); fail(tx.error ?? new Error('History read aborted')); };
        tx.onerror = () => fail(tx.error ?? new Error('History read failed'));
        tx.oncomplete = () => {
          db.close();
          if (!settled) { settled = true; resolve(result); }
        };
      } catch (error) { db.close(); fail(error); }
    };
  });
}
