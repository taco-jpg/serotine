// Compare Lean openPacket with the two actual v4 host paths. All identities,
// packet bytes and storage are disposable. No network or saved accounts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const wasm = require(resolve(process.env.SEROTINE_WASM_DIR, "serotine_client_compat.js"));
const vectors = readFileSync(process.env.LEAN_VECTORS, "utf8").trim().split("\n");
const compiled = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: 'export * from "./lib/crypto"; export * from "./lib/pq-peer";',
  },
  bundle: true, platform: "browser", format: "cjs", target: "es2022", write: false,
}).outputFiles[0].text;

for (const rust of [true, false]) {
  let fault = "ok";
  let storage = new Map();
  const local = {
    getItem: k => storage.get(k) ?? null,
    setItem(k, v) {
      if (fault === "storage") throw new Error("synthetic pin storage refusal");
      storage.set(k, v);
    },
  };
  const engine = rust ? {
    ...wasm,
    inspectClassicalPacket(...args) {
      if (fault === "inspector") throw new Error("synthetic Rust refusal");
      return wasm.inspectClassicalPacket(...args);
    },
  } : undefined;
  const mod = { exports: {} };
  const offline = () => { throw new Error("unexpected network request"); };
  new Function("module", "exports", "localStorage", "window", "fetch", "__SEROTINE_CLIENT__",
    compiled)(mod, mod.exports, local, new EventTarget(), offline, engine);
  const api = mod.exports;
  const keys = {}, addresses = {}, packets = {};
  for (const name of ["a", "b", "c"]) {
    const pair = await api.generateEncryptionKeyPair();
    keys[name] = pair.privateKey;
    addresses[name] = await api.exportPublicKeyToHex(pair.publicKey);
  }
  for (const dest of ["a", "b"]) {
    packets[dest] = JSON.parse(await api.encryptForPeer("message", keys.a, addresses[dest]));
  }
  let count = 0, opened = 0;
  for (const row of vectors.filter(s => s.startsWith(`v4 ${rust} `))) {
    const [, , dest, owner, peer, direction, change, expected] = row.split(" ");
    fault = change;
    storage = new Map();
    if (fault === "pin") {
      storage.set(`serotine_pq_pin:${addresses[owner]}:${addresses[peer]}`, "x");
    }
    const p = structuredClone(packets[dest]);
    if (["signature", "pqSignature", "ciphertext"].includes(fault)) {
      p[fault] = (p[fault][0] === "A" ? "B" : "A") + p[fault].slice(1);
    }
    if (fault === "version") p.version = 3;
    if (fault === "suite") p.suite = "other";
    let result;
    try {
      result = await api.decryptFromPeer(JSON.stringify(p), keys[owner], addresses[peer],
        direction === "auto" ? undefined : direction);
    } catch (err) {
      if (expected === "true") throw new Error(row, { cause: err });
    }
    assert.equal(result, expected === "true" ? "message" : undefined, row);
    if (result !== undefined) opened++;
    count++;
  }
  assert.ok(opened > 0 && opened < count);
  console.log(`v4 ${rust ? "WASM" : "legacy"}: ${count} matched, ${opened} released`);
}

// Count signed witness receipts under a fixed test clock. The only private
// keys here are disposable P-256 test pairs, generated afresh for this run.
const receipts = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: 'export * from "./lib/v5/witness"; export * from "./lib/request-auth";',
  },
  bundle: true, platform: "browser", format: "cjs", target: "es2022", write: false,
}).outputFiles[0].text;
const now = 1800000000000;
const mod = { exports: {} };
new Function("module", "exports", "Date", receipts)(mod, mod.exports,
  class extends Date { static now() { return now; } });
const { createRequestProof, verifyWitnesses } = mod.exports;
const data = { address: "owner", revision: 1, head: "a".repeat(64), binding: "b".repeat(128) };
const keys = [], good = [], stale = [], changed = [];
for (let i = 0; i < 10; i++) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" },
    true, ["sign", "verify"]);
  const key = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const addr = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("hex");
  const sign = async (d, t) => JSON.stringify(await createRequestProof("v5:attest", d, key, addr, t));
  keys.push(addr);
  good.push(await sign(data, now));
  stale.push(await sign(data, now - 60001));
  changed.push(await sign({ ...data, head: "c".repeat(64) }, now));
}
let count = 0, passed = 0;
for (const row of vectors.filter(s => s.startsWith("witness "))) {
  const [, n, votes, extra, expected] = row.split(" ");
  const xs = good.slice(0, Number(votes));
  if (extra === "duplicate" && xs.length) xs.push(xs[0]);
  if (extra === "stale") xs.push(stale[Number(votes)]);
  if (extra === "anotherHead") xs.push(changed[Number(votes)]);
  const ok = await verifyWitnesses(data, xs, keys.slice(0, Number(n)));
  assert.equal(ok, expected === "true", row);
  count++;
  if (ok) passed++;
}
assert.ok(passed > 0 && passed < count);
console.log(`v5 witness: ${count} matched, ${passed} approved`);
