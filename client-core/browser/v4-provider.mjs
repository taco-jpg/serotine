// Bind the same Rust packet implementation to independent client hosts.
import { ml_kem1024_p384 as kem } from '@noble/post-quantum/hybrid.js';
import { ml_dsa87 as dsa } from '@noble/post-quantum/ml-dsa.js';

const MAX_PACKET_LENGTH = 1_950_000;
const utf8 = new TextEncoder();
const invalid = () => new Error('Invalid or unauthenticated v4 packet.');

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
  const providers = Object.freeze({kem, dsa, pinKey: host.pinKey.bind(host),
    decode: bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes)});
  async function seal(message, key, peer) {
    if (typeof message !== 'string') throw invalid();
    const device = await host.deviceFor(key);
    return wasm.sealV4(providers, device, peer, await host.recipientKeys(key, peer), utf8.encode(message));
  }
  async function open(packed, key, peer, direction) {
    if (typeof packed !== 'string' || packed.length > MAX_PACKET_LENGTH) throw invalid();
    return wasm.openV4(providers, await host.deviceFor(key), peer, packed, direction);
  }
  return Object.freeze({seal, open});
}
