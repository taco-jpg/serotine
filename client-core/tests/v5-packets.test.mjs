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

test("Rust directory replay binds both signatures, pins, device removal and the claimed offer", async () => {
  const { ml_dsa87 } = await import("@noble/post-quantum/ml-dsa.js")
  const { generateKeyPairSync, randomBytes, sign } = await import("node:crypto")
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const { x, y } = pair.publicKey.export({ format: "jwk" })
  const address = "04" + Buffer.from(x, "base64url").toString("hex") + Buffer.from(y, "base64url").toString("hex")
  const pq = ml_dsa87.keygen()
  const verification = Buffer.from(pq.publicKey).toString("base64")
  const raw = randomBytes(33), identity = raw.toString("base64"), device = hash(raw)
  function signatures(tuple) {
    const bytes = Buffer.from(JSON.stringify(tuple))
    return {
      signature: sign("sha256", bytes, { key: pair.privateKey, dsaEncoding: "ieee-p1363" }).toString("hex"),
      pqSignature: Buffer.from(ml_dsa87.sign(bytes, pq.secretKey)).toString("base64"),
    }
  }
  function change(revision, previous, op) {
    const tuple = ["Serotine-V5-Directory", address, revision, previous, op, device, identity]
    return { entry: { op, device, identity, previous, revision, ...signatures(tuple) }, head: hash(JSON.stringify(tuple)) }
  }
  const first = change(1, "0".repeat(64), "add"), removed = change(2, first.head, "revoke")
  const pin = { revision: 1, head: first.head }
  function replay(changes, saved) {
    return JSON.parse(wasm.directoryV5(address, verification, JSON.stringify({ changes: changes.map(e => JSON.stringify(e)), pin: saved })))
  }
  assert.deepEqual(replay([first.entry]).devices, { [device]: identity })
  const next = replay([first.entry, removed.entry], pin)
  assert.deepEqual(next.devices, {})
  assert.equal(next.head, removed.head)
  assert.throws(() => replay([], pin))
  assert.throws(() => replay([first.entry], { ...pin, head: removed.head }))
  assert.throws(() => replay([first.entry, removed.entry, change(3, removed.head, "add").entry]))
  for (const field of ["signature", "pqSignature"]) {
    assert.throws(() => replay([{ ...first.entry, [field]: removed.entry[field] }]))
  }
  const now = Date.now(), bundle = randomBytes(1763).toString("base64"), expires = now + 60_000
  const signed = { id: 1, expires, bundle, ...signatures(["Serotine-V5-Prekey", address, device, 1, expires, bundle]) }
  const claim = (d, time, offer = signed) => JSON.parse(wasm.offerV5(address, verification, d, JSON.stringify(offer), time))
  assert.deepEqual(claim(device, now), signed)
  assert.throws(() => claim(device, expires))
  assert.throws(() => claim(removed.head, now))
  assert.throws(() => claim(device, now, { ...signed, id: 2 }))
})

async function vaultFixture() {
  const current = "1".repeat(64)
  const storage = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  return {
    owner: alice, storage, current, head: { previous: a }, remote: current, actions: [], writes: [], issued: 0,
    snapshot: { state: "test snapshot", device: b, sessions: [], pins: {} },
    serialize: data => new TextEncoder().encode(JSON.stringify(data)),
    failure: text => new Error(text),
    async persist(next, digest, id, entry) {
      this.actions.push("write")
      if (this.blockWrite) throw new Error("transaction aborted")
      this.head = next
      this.current = digest
      this.writes.push({ next, digest, id, entry })
    },
    async issue() { return { id: ++this.issued, expires: Date.now() + 60_000 } },
    async relay(action, data) {
      assert.equal(data.device, b)
      this.actions.push(action)
      if (action === "status") return { token: this.remote, available: 2 }
      if (action === "anchor") {
        if (this.blockAnchor) throw new Error("interrupted")
        assert.equal(data.previous, this.remote)
        assert.equal(data.token, this.current)
        this.remote = data.token
      }
      if (action === "publish") {
        if (this.blockPublish) throw new Error("unavailable")
        this.published = data.keys
      }
      return { success: true }
    },
  }
}

test("Rust vault records interoperate with old WebCrypto and wipe temporary bytes", async () => {
  const { storage } = await vaultFixture()
  const tag = "v5/state/" + alice + "/" + a, bytes = encoded.slice()
  const row = await wasm.sealVaultRecord(storage, tag, bytes)
  assert.ok(bytes.every(n => n === 0))
  const alg = { name: "AES-GCM", iv: row.iv, additionalData: new TextEncoder().encode(tag) }
  assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt(alg, storage, row.data)), encoded)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ ...alg, iv }, storage, encoded)
  assert.deepEqual(await wasm.openVaultRecord(storage, tag, { iv, data }), encoded)
  await assert.rejects(wasm.openVaultRecord(storage, tag + "x", row))
  assert.equal(wasm.vaultToken({ ...row, previous: a }), hash(JSON.stringify([
    a, Buffer.from(row.iv).toString("base64"), Buffer.from(row.data).toString("base64"),
  ])))
})

test("failed writes publish nothing and an interrupted anchor replays its exact durable successor", async () => {
  const port = await vaultFixture(), start = port.current
  const journal = { id: "out/test", value: { packed: "saved ciphertext" } }
  port.blockWrite = true
  await assert.rejects(wasm.commitVault(port, journal), /transaction aborted/)
  assert.deepEqual(port.actions, ["write"])
  assert.equal(port.current, start)
  port.blockWrite = false
  port.blockAnchor = true
  await assert.rejects(wasm.commitVault(port, journal), /interrupted/)
  const staged = port.current
  assert.notEqual(staged, start)
  assert.equal(port.remote, start)
  const [{ id, entry, next }] = port.writes
  assert.equal(id, journal.id)
  assert.equal(wasm.vaultToken(next), staged)
  const bytes = await wasm.openVaultRecord(port.storage, "v5/journal/" + alice + "/" + id, entry)
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)), journal.value)
  port.blockAnchor = false
  assert.equal(await wasm.reconcileVault(port), 2)
  assert.equal(port.remote, staged)
  assert.equal(port.writes.length, 1)
  port.remote = "9".repeat(64)
  await assert.rejects(wasm.reconcileVault(port), /behind the relay/)
  assert.equal(port.actions.at(-1), "status")
})

test("prekey publication resumes the stored batch, discards expired entries and never generates a second batch", async () => {
  const port = await vaultFixture()
  await wasm.replenishVault(port, 3)
  assert.equal(port.actions.length, 0)
  port.blockPublish = true
  await assert.rejects(wasm.replenishVault(port, 2), /unavailable/)
  assert.deepEqual(port.actions, ["write", "anchor", "publish"])
  assert.equal(port.issued, 4)
  port.snapshot.publishing[0].expires = 1
  port.blockPublish = false
  await wasm.replenishVault(port, 5)
  assert.deepEqual(port.published.map(k => k.id), [2, 3, 4])
  assert.equal(port.issued, 4)
  assert.equal(port.snapshot.publishing, undefined)
  assert.deepEqual(port.actions.slice(-3), ["publish", "write", "anchor"])
})
