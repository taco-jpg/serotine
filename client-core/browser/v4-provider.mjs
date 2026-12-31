// Experimental v4 adapter. NO production import, relay access or key ownership.
// Rust/WASM constructs and validates public wire transcripts; the existing
// v4 host keeps private identity, enrollment, lookup and durable pinning.
// Crypto primitives are exclusively the pinned noble and platform WebCrypto
// providers already used by lib/pq-envelope.ts.
import { ml_kem1024_p384 as kem } from '@noble/post-quantum/hybrid.js';
import { ml_dsa87 as dsa } from '@noble/post-quantum/ml-dsa.js';

const SUITE = 'Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256';
const MAX_PACKET_LENGTH = 1_950_000;
const aes = { name: 'AES-GCM', length: 256 };
const ecSignature = { name: 'ECDSA', hash: 'SHA-256' };
const utf8 = new TextEncoder();
const invalid = () => new Error('Invalid or unauthenticated v4 packet.');

function encode(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return globalThis.btoa(binary);
}

function decode(text, size) {
  if (typeof text !== 'string' || (size !== undefined && text.length !== 4 * Math.ceil(size / 3))) throw invalid();
  const bytes = Uint8Array.from(globalThis.atob(text), c => c.charCodeAt(0));
  if ((size !== undefined && bytes.length !== size) || encode(bytes) !== text) throw invalid();
  return bytes;
}

/**
 * Stable, local-only host interface (same semantics as lib/pq-peer.ts):
 * deviceFor(key): validated local device incl bundle, id, signing, kemSecret, dsaSecret
 * recipientKeys(key, peer): authenticate immutable directory entry and pin
 * pinKey(owner, peer, id): compare-and-set durable pin; throw on failure
 * Key is the original v4 private CryptoKey, not a user ID or relay credential.
 * The host must own identity/backup validation, enrollment and storage locks.
 * No fallback or alternate suite is available.
 */
export function createV4PacketProvider(wasm, host) {
  for (const name of ['deviceFor', 'recipientKeys', 'pinKey']) {
    if (typeof host[name] !== 'function') throw new Error('Missing v4 host operation: ' + name);
  }
  const authenticatedId = (bundle, address) => wasm.authenticatedBundleId(JSON.stringify(bundle), address);
  async function localDevice(key) {
    const device = await host.deviceFor(key);
    if (authenticatedId(device.bundle, device.bundle.address) !== device.id) throw invalid();
    return device;
  }
  async function wrappingKey(secret, ctx, role, encapsulation) {
    try {
      const info = decode(wasm.wrapInfo(...ctx, role, encapsulation), 64);
      const material = await globalThis.crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
      return await globalThis.crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-512', salt: decode(ctx[4], 12), info },
        material, { name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey']);
    } finally {
      secret.fill(0);
    }
  }
  async function wrap(key, bundle, ctx, role) {
    const { cipherText, sharedSecret } = kem.encapsulate(decode(bundle.kem, 1665));
    const encapsulation = encode(cipherText);
    const wrapping = await wrappingKey(sharedSecret, ctx, role, encapsulation);
    return { encapsulation, wrapped: encode(await globalThis.crypto.subtle.wrapKey('raw', key, wrapping, 'AES-KW')) };
  }
  async function seal(message, key, peer) {
    if (typeof message !== 'string') throw invalid();
    const device = await localDevice(key);
    const recipient = await host.recipientKeys(key, peer);
    const recipientId = authenticatedId(recipient, peer);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ctx = [device.bundle.address, peer, device.id, recipientId, encode(iv)];
    const contentKey = await globalThis.crypto.subtle.generateKey(aes, true, ['encrypt']);
    const header = { version: 4, suite: SUITE, sender: device.bundle, recipient: peer, recipientId, iv: ctx[4],
      to: await wrap(contentKey, recipient, ctx, 'to'), sent: await wrap(contentKey, device.bundle, ctx, 'sent') };
    const headerJSON = JSON.stringify(header);
    const aad = decode(wasm.headerAad(headerJSON));
    const ciphertext = encode(await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, contentKey, utf8.encode(message)));
    const signed = utf8.encode(wasm.packetSigningText(headerJSON, ciphertext));
    const signature = encode(await globalThis.crypto.subtle.sign(ecSignature, device.signing, signed));
    const pqSignature = encode(dsa.sign(signed, device.dsaSecret));
    const packed = JSON.stringify({ ...header, ciphertext, signature, pqSignature });
    if (packed.length > MAX_PACKET_LENGTH) throw invalid();
    return packed;
  }
  async function open(packed, key, peer, direction) {
    if (typeof packed !== 'string' || packed.length > MAX_PACKET_LENGTH) throw invalid();
    const device = await localDevice(key);
    const owner = device.bundle.address;
    // Rust checks canonical wire JSON, direction, both relevant local IDs,
    // sender bundle and ECDSA. That is deliberately NOT full authentication.
    const info = JSON.parse(wasm.inspectClassicalPacket(packed, owner, device.id, peer, direction));
    const p = JSON.parse(packed);
    if (!dsa.verify(decode(p.pqSignature, 4627), utf8.encode(info.signedText), decode(p.sender.verification, 2592))) throw invalid();
    const slot = p[info.role];
    const ctx = [p.sender.address, p.recipient, info.senderId, p.recipientId, p.iv];
    const secret = kem.decapsulate(decode(slot.encapsulation, 1665), device.kemSecret);
    const wrapping = await wrappingKey(secret, ctx, info.role, slot.encapsulation);
    const contentKey = await globalThis.crypto.subtle.unwrapKey('raw', decode(slot.wrapped, 40), wrapping, 'AES-KW', aes, false, ['decrypt']);
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(p.iv, 12), additionalData: decode(info.aadBase64), tagLength: 128 }, contentKey, decode(p.ciphertext));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
    if (owner !== peer) await host.pinKey(owner, peer, info.peerId);
    return text;
  }
  return Object.freeze({ seal, open });
}
