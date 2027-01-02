// Never embed a witness private key or accept a key list from the relay.
import { createHash, ECDH } from "node:crypto"
import { readFileSync } from "node:fs"
import { onCloudflare } from "./rust-tools.mjs"

function validateKeys(keys) {
  if (keys.length < 2 || keys.length > 8 || new Set(keys).size !== keys.length
    || keys.some(key => typeof key !== "string" || !/^04[0-9a-f]{128}$/.test(key))) {
    throw new Error("Supply two to eight distinct P-256 witness public keys.")
  }
  for (const key of keys) ECDH.convertKey(key, "prime256v1", "hex", "hex", "uncompressed")
}

function canary(hashes) {
  if (hashes === undefined) return {}
  if (!Array.isArray(hashes) || hashes.length !== 2 || new Set(hashes).size !== 2
    || hashes.some(value => typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))) {
    throw new Error("A canary requires exactly two distinct SHA-256 account hashes.")
  }
  return { canaryAccountHashes: hashes }
}

export function resolveV5Build(env, release) {
  // Check the file even in PR builds, but only use its pins on production main.
  if (typeof release?.migration !== "boolean" || !Array.isArray(release.witnessPublicKeys)
    || Object.keys(release).some(k => !["migration", "witnessPublicKeys", "canaryAccountHashes"].includes(k))
    || (!release.migration && (release.witnessPublicKeys.length || "canaryAccountHashes" in release))) {
    throw new Error("Invalid config/v5-release.json. Set migration and witnessPublicKeys together.")
  }
  if (release.migration) validateKeys(release.witnessPublicKeys)
  const reviewed = canary(release.canaryAccountHashes)
  const localHashes = env.SEROTINE_V5_CANARY_HASHES?.split(",")
  const keys = env.SEROTINE_V5_WITNESS_KEYS?.split(",").map(key => key.trim()) ?? []
  if (onCloudflare(env)) {
    if (release.migration && !env.WORKERS_CI_BRANCH) throw new Error("Cannot select the v5 release without WORKERS_CI_BRANCH.")
    if (localHashes) throw new Error("Cloudflare canary settings conflict with the reviewed file.")
    if (release.migration && env.WORKERS_CI_BRANCH === "main") {
      if ((env.SEROTINE_V5_MIGRATION !== undefined && env.SEROTINE_V5_MIGRATION !== "1")
        || env.SEROTINE_V5_PREVIEW === "1"
        || (env.SEROTINE_V5_WITNESS_KEYS !== undefined && keys.join(",") !== release.witnessPublicKeys.join(","))) {
        throw new Error("Cloudflare build settings conflict with config/v5-release.json.")
      }
      return { migration: true, preview: true, witnesses: release.witnessPublicKeys, ...reviewed }
    }
    // Stale dashboard variables must never opt an unrelated build into a
    // permanent enrollment. Explicit, isolated rehearsals run outside Workers Builds.
    if (env.SEROTINE_V5_MIGRATION === "1" || env.SEROTINE_V5_PREVIEW === "1" || env.SEROTINE_V5_WITNESS_KEYS) {
      throw new Error("Cloudflare build settings conflict with the disabled v5 release on this branch.")
    }
    return { migration: false, preview: false, witnesses: [] }
  }
  const migration = env.SEROTINE_V5_MIGRATION === "1"
  const preview = migration || env.SEROTINE_V5_PREVIEW === "1"
  const witnesses = preview && env.SEROTINE_V5_WITNESS_KEYS ? keys : []
  if (migration || witnesses.length) validateKeys(witnesses)
  if (localHashes && !migration) throw new Error("Canary accounts require migration mode.")
  return { migration, preview, witnesses, ...canary(localHashes) }
}

export function identifyBuild(revision, { migration, preview, witnesses, canaryAccountHashes = [] }) {
  if (revision !== "local" && !/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid build revision.")
  const phase = migration ? (canaryAccountHashes.length ? "canary" : "migration") : preview ? "preview" : "v4"
  const fingerprint = createHash("sha256").update(JSON.stringify([phase, witnesses, canaryAccountHashes])).digest("hex")
  return [revision, phase, fingerprint].join("/")
}

export const release = JSON.parse(readFileSync(new URL("../config/v5-release.json", import.meta.url), "utf8"))
const selected = resolveV5Build(process.env, release)
export const { migration, preview, witnesses, canaryAccountHashes = [] } = selected
const revision = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.SEROTINE_BUILD_REVISION ?? "local"
if (migration && onCloudflare() && revision === "local") throw new Error("Missing production build revision.")
export const buildId = identifyBuild(revision, selected)
export const previewDefines = {
  __SEROTINE_V5_CANARY_HASHES__: JSON.stringify(canaryAccountHashes),
  __SEROTINE_V5_WITNESS_KEYS__: JSON.stringify(witnesses),
  __SEROTINE_V5_PREVIEW__: JSON.stringify(preview),
  __SEROTINE_V5_MIGRATION__: JSON.stringify(migration),
}
