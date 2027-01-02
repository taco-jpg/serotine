// Never embed a witness private key or accept a key list from the relay.
import { ECDH } from "node:crypto"
import { readFileSync } from "node:fs"
import { onCloudflare } from "./rust-tools.mjs"

function validateKeys(keys) {
  if (keys.length < 2 || keys.length > 8 || new Set(keys).size !== keys.length
    || keys.some(key => typeof key !== "string" || !/^04[0-9a-f]{128}$/.test(key))) {
    throw new Error("Supply two to eight distinct P-256 witness public keys.")
  }
  for (const key of keys) ECDH.convertKey(key, "prime256v1", "hex", "hex", "uncompressed")
}

export function resolveV5Build(env, release) {
  // Check the file even in PR builds, but only use its pins on production main.
  if (typeof release?.migration !== "boolean" || !Array.isArray(release.witnessPublicKeys)
    || Object.keys(release).length !== 2 || (!release.migration && release.witnessPublicKeys.length)) {
    throw new Error("Invalid config/v5-release.json. Set migration and witnessPublicKeys together.")
  }
  if (release.migration) validateKeys(release.witnessPublicKeys)
  const keys = env.SEROTINE_V5_WITNESS_KEYS?.split(",").map(key => key.trim()) ?? []
  if (onCloudflare(env)) {
    if (release.migration && !env.WORKERS_CI_BRANCH) throw new Error("Cannot select the v5 release without WORKERS_CI_BRANCH.")
    if (release.migration && env.WORKERS_CI_BRANCH === "main") {
      if ((env.SEROTINE_V5_MIGRATION !== undefined && env.SEROTINE_V5_MIGRATION !== "1")
        || env.SEROTINE_V5_PREVIEW === "1"
        || (env.SEROTINE_V5_WITNESS_KEYS !== undefined && keys.join(",") !== release.witnessPublicKeys.join(","))) {
        throw new Error("Cloudflare build settings conflict with config/v5-release.json.")
      }
      return { migration: true, preview: true, witnesses: release.witnessPublicKeys }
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
  return { migration, preview, witnesses }
}

const release = JSON.parse(readFileSync(new URL("../config/v5-release.json", import.meta.url), "utf8"))
export const { migration, preview, witnesses } = resolveV5Build(process.env, release)
export const previewDefines = {
  __SEROTINE_V5_WITNESS_KEYS__: JSON.stringify(witnesses),
  __SEROTINE_V5_PREVIEW__: JSON.stringify(preview),
  __SEROTINE_V5_MIGRATION__: JSON.stringify(migration),
}
