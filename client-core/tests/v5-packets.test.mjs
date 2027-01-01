// Deterministic browser-port fixture. Frame and vault I/O are recorded here.
// The full preview smoke exercises real ratchets and a local Rust relay.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { createHash } from "node:crypto"
const wasm = createRequire(import.meta.url)(resolve(process.env.SEROTINE_WASM_DIR ?? "client-core/pkg", "serotine_client_compat.js"))
const hash = input => createHash("sha256").update(input).digest("hex")
const alice = "04" + "a".repeat(128), bob = "04" + "b".repeat(128)
const a = "0".repeat(64), linked = "2".repeat(64), b = "1".repeat(64)
const accounts = { [alice]: { [a]: "A", [linked]: "linked" }, [bob]: { [b]: "B" } }
const plain = "winter ☃"
const encoded = new TextEncoder().encode(plain)

function device(owner, source) {
  const journal = new Map()
  return {
    owner, source, journal, committed: 0, frames: [],
    failure: message => new Error(message),
    async roster(address) { return JSON.stringify({ head: hash(address), devices: accounts[address] }) },
    async cached(id) { return journal.get(id) },
    async commit(id, value) { if (value) journal.set(id, value); this.committed++ },
    async wrap(target, address, identity, data) {
      assert.equal(identity, accounts[address][target])
      this.frames.push(target)
      return JSON.stringify({ initial: true, data })
    },
    unwrapFrame(sender, initial, data) { assert.equal(sender, a); assert.equal(initial, true); return data },
    async protect(header) { return header },
    async unprotect(header) { return header },
    decode: bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  }
}
test("Rust packet uses the deployed v5 AAD and interoperable body cipher", async () => {
  const origin = device(alice, a), id = crypto.randomUUID()
  const wire = await wasm.sealV5(origin, bob, encoded, id, true)
  const p = JSON.parse(wire), h = JSON.parse(p.header)
  assert.deepEqual(p.targets, [b, linked])
  assert.deepEqual(origin.frames, p.targets)
  const aad = Buffer.from(JSON.stringify([5, "Serotine-v5/PQXDH-SPQR-1", alice, bob, a, id, hash(alice), hash(bob), [b, linked], p.iv]))
  assert.equal(h.binding, hash(aad))
  assert.equal(h.body, hash(p.body))
  const secret = Buffer.from(h.frames[0].data, "base64")
  assert.equal(secret.subarray(32).toString("hex"), h.binding)
  const key = await crypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["decrypt"])
  const body = await crypto.subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(p.iv, "base64"), additionalData: aad }, key, Buffer.from(p.body, "base64"))
  assert.equal(Buffer.from(body).toString(), plain)
  assert.equal(await wasm.sealV5(origin, bob, encoded, id, true), wire)
  await assert.rejects(wasm.sealV5(origin, bob, new Uint8Array(1), id, true), /different content/)
  assert.equal(origin.committed, 1)
  const dest = device(bob, b)
  assert.equal(await wasm.openV5(dest, alice, wire, "incoming", id), plain)
  assert.equal(await wasm.openV5(dest, alice, wire, "incoming", id), plain)
  assert.equal(dest.committed, 1)
  assert.equal(await wasm.openV5(device(alice, linked), bob, wire, "outgoing", id), plain)
  await assert.rejects(wasm.openV5(origin, bob, wire, "outgoing", id))
})
test("unmatched event IDs, changed bodies and failed writes never release a message", async () => {
  const receiver = device(bob, b), sender = device(alice, a), id = crypto.randomUUID()
  const wire = await wasm.sealV5(sender, bob, encoded, id, true)
  const p = JSON.parse(wire)
  await assert.rejects(wasm.openV5(receiver, alice, wire, "incoming", crypto.randomUUID()))
  await assert.rejects(wasm.openV5(receiver, alice, wire, "outgoing", id))
  await assert.rejects(wasm.openV5(receiver, alice, JSON.stringify({ ...p, body: p.body + "X" }), "incoming", id))
  assert.equal(receiver.committed, 0)
  receiver.commit = async () => { throw new Error("storage offline") }
  await assert.rejects(wasm.openV5(receiver, alice, wire, "incoming", id), /storage offline/)
})
