/** Serve the authenticated migration queue or observe named preview accounts.
 * Use a separate process, state directory and P-256 key on each witness host. */
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js"

const suite = "Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256"
const encoded = values => Buffer.from(JSON.stringify(values))
const digest = (b, hash = "sha256") => createHash(hash).update(b).digest("hex")
const point = /^04[0-9a-f]{128}$/
function check(ok, error = "Invalid signed v5 history") { if (!ok) throw new Error(error) }
function decode(text, size) {
  check(typeof text === "string" && text.length === Math.ceil(size / 3) * 4)
  const bytes = Buffer.from(text, "base64")
  check(bytes.length === size && bytes.toString("base64") === text)
  return bytes
}
function publicPoint(key) {
  const { x, y } = createPublicKey(key).export({ format: "jwk" })
  return "04" + Buffer.from(x, "base64url").toString("hex") + Buffer.from(y, "base64url").toString("hex")
}

export function initWitness(dir) {
  mkdirSync(dir, { mode: 0o700 })
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  writeFileSync(resolve(dir, "witness.pem"), privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 })
  const db = new DatabaseSync(resolve(dir, "history.sqlite"))
  try {
    db.exec("CREATE TABLE pins(origin TEXT, address TEXT, revision INTEGER, head TEXT, binding TEXT, PRIMARY KEY(origin,address))")
  } finally { db.close() }
  return publicPoint(privateKey)
}

export function validateHistory(address, bundle, changes, pin, preparing = false) {
  check(point.test(address) && bundle?.address === address && Array.isArray(changes) && (preparing || changes.length >= 1) && changes.length <= 64)
  const raw = Buffer.from(address, "hex")
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256",
    x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } })
  const options = { key, dsaEncoding: "ieee-p1363" }
  const verification = decode(bundle.verification, 2592)
  decode(bundle.kem, 1665)
  const material = encoded([suite, "address binding", address, bundle.kem, bundle.verification])
  check(verify("sha256", material, options, decode(bundle.binding, 64)))
  const binding = digest(material, "sha512")
  if (pin) check(pin.binding === binding && changes.length >= pin.revision, "Directory or address binding rolled back")
  const seen = new Set(), devices = new Map()
  let head = "0".repeat(64), revision = 0
  for (const raw of changes) {
    check(typeof raw === "string" && raw.length <= 8192)
    const d = JSON.parse(raw)
    check(d?.revision === ++revision && d.previous === head && d.device === digest(decode(d.identity, 33)))
    const data = encoded(["Serotine-V5-Directory", address, revision, head, d.op, d.device, d.identity])
    check(/^[0-9a-f]{128}$/.test(d.signature) && verify("sha256", data, options, Buffer.from(d.signature, "hex")))
    check(ml_dsa87.verify(decode(d.pqSignature, 4627), data, verification))
    if (d.op === "add") {
      check(!seen.has(d.device) && devices.size < 4)
      seen.add(d.device)
      devices.set(d.device, d.identity)
    } else {
      check(d.op === "revoke" && devices.get(d.device) === d.identity)
      devices.delete(d.device)
    }
    head = digest(data)
    if (pin?.revision === revision) check(head === pin.head, "Conflicting directory history")
  }
  return { address, revision, head, binding }
}

async function processQueue(dir, host, addresses, after = "") {
  const origin = new URL(host).origin
  check(host === origin && (origin.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)), "Use an HTTPS origin or loopback")
  const pulling = addresses === undefined
  if (!pulling) check(addresses.length > 0 && addresses.every(a => point.test(a)), "Supply explicit account addresses")
  const file = resolve(dir, "witness.pem")
  check(!(statSync(file).mode & 0o077) && !(statSync(dir).mode & 0o077), "Restrict witness state to its owner")
  const key = readFileSync(file)
  const publicKey = publicPoint(key)
  async function request(action, data, attempt = 0) {
    const proof = { publicKey, timestamp: Date.now(), nonce: randomUUID() }
    const text = encoded(["serotine:request:v2", action, publicKey, proof.timestamp, proof.nonce, data])
    proof.signature = sign("sha256", text, { key, dsaEncoding: "ieee-p1363" }).toString("hex")
    const response = await fetch(origin + "/api/relay", { method: "POST", redirect: "error",
      headers: { Origin: origin, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action, version: 2, proof, data }), signal: AbortSignal.timeout(15000) })
    // Retry only transient read failures. Every attempt signs a new nonce.
    // A refusal to attest, invalid proof or stale history must still stop us.
    if ((action === "keys:read" || action === "v5:directory") && attempt < 2 && [502,503,504].includes(response.status)) {
      await response.body?.cancel()
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1) ** 2))
      return request(action, data, attempt + 1)
    }
    check(response.ok && response.headers.get("content-type")?.startsWith("application/json"), action + " refused (" + response.status + ")")
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      check((length += chunk.length) <= 600000)
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString())
    check(result.success)
    return result
  }
  const fileName = resolve(dir, "history.sqlite")
  check(statSync(fileName).isFile(), "Missing witness history")
  const db = new DatabaseSync(fileName)
  try {
    db.exec("PRAGMA synchronous=FULL")
    if (pulling) {
      const page = await request("v5:work", { after })
      check(Array.isArray(page.addresses) && page.addresses.length <= 16 && page.addresses.every((a, i) =>
        typeof a === "string" && point.test(a) && a > (i ? page.addresses[i - 1] : after)), "Invalid witness queue")
      addresses = page.addresses
    }
    let failed = 0
    for (const address of new Set(addresses)) {
      try {
        const { bundle } = await request("keys:read", { address })
        const { changes } = await request("v5:directory", { address })
        db.exec("BEGIN IMMEDIATE")
        let claim
        try {
          const pin = db.prepare("SELECT * FROM pins WHERE origin=? AND address=?").get(origin, address)
          claim = validateHistory(address, bundle, changes, pin, pulling)
          db.prepare("INSERT OR REPLACE INTO pins VALUES(?,?,?,?,?)").run(origin, address, claim.revision, claim.head, claim.binding)
          db.exec("COMMIT")
        } catch (error) {
          db.exec("ROLLBACK")
          throw error
        }
        // Persist the observation before issuing the signed statement.
        await request("v5:attest", claim)
      } catch (e) {
        if (!pulling) throw e
        // One divergent address must never prevent checking unrelated ones.
        failed++
      }
    }
    return { after: addresses.length === 16 ? addresses.at(-1) : "", checked: addresses.length, failed }
  } finally {
    db.close()
    key.fill(0)
  }
}
export const observe = (dir, host, addresses) => {
  check(Array.isArray(addresses), "Supply explicit account addresses")
  return processQueue(dir, host, addresses)
}
export const pollWitness = (dir, host, after = "") => processQueue(dir, host, undefined, after)

async function serve(dir, host) {
  let after = ""
  for (;;) {
    try {
      const page = await pollWitness(dir, host, after)
      after = page.after
      if (page.failed) process.stderr.write(`Refused or failed ${page.failed} of ${page.checked} directory checks. Inspect the witness host.\n`)
    } catch (error) {
      process.stderr.write(`Witness unavailable. ${error.message}\n`)
      await new Promise(resolve => setTimeout(resolve, 5000))
    }
    await new Promise(resolve => setTimeout(resolve, after ? 1000 : 2500))
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, dir, origin, ...addresses] = process.argv.slice(2)
  if (mode === "init" && dir && !origin) process.stdout.write(initWitness(dir) + "\n")
  else if (mode === "serve" && dir && origin && !addresses.length) await serve(dir, origin)
  else if (mode === "observe" && dir && origin) await observe(dir, origin, addresses)
  else throw new Error("Usage: v5-witness.mjs init NEW_DIR | serve DIR ORIGIN | observe DIR ORIGIN ADDRESS [ADDRESS...]")
}
