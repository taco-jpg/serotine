import { resolve } from 'node:path'
import { runRustBuild } from './rust-tools.mjs'

export async function buildClientCore(root) {
  await runRustBuild('client')
  return resolve(root, 'client-core/pkg/web/engine.mjs')
}
