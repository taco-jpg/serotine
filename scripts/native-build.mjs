import { runRustBuild } from './rust-tools.mjs'
import { build } from 'esbuild'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'native/web/dist')
if (process.argv[2] === '--bundle') {
  await bundle()
} else {
  await runRustBuild(process.argv.includes('--release') ? 'native-release' : 'native')
}

// Keep the esbuild, IDB resolution and PostCSS plugin callbacks in Node.
async function bundle() {
  const previewDefines = JSON.parse(process.env.SEROTINE_CLIENT_DEFINES)
  const preview = previewDefines.__SEROTINE_V5_PREVIEW__ === "true"
  const originalIdb = path.join(root, 'node_modules/idb/build/index.js')
  const inject = [path.join(root, 'client-core/pkg/web/engine.mjs')]
  let recovery = null
  if (preview) {
    const worker = await build({
      absWorkingDir: root, entryPoints: { recovery: 'browser/v5-recovery.ts' },
      outdir: output, entryNames: 'assets/[name]-[hash]', bundle: true, minify: true, metafile: true,
      platform: 'browser', format: 'esm', target: ['chrome120', 'safari16.4'], inject,
      loader: { '.wasm': 'binary' },
    })
    recovery = Object.keys(worker.metafile.outputs).find(file => /recovery-[A-Z0-9]+\.js$/.test(file)) ?? null
  }
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['native/web/bootstrap.tsx'],
    outfile: path.join(output, 'app.js'),
    bundle: true, minify: true, sourcemap: false, metafile: true,
    platform: 'browser', format: 'esm', target: ['chrome120', 'safari16.4'], jsx: 'automatic',
    inject, define: { ...previewDefines, __SEROTINE_V5_INSTALLED__: JSON.stringify(preview), 'process.env.NODE_ENV': '"production"' },
    loader: { '.wasm': 'binary', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
    alias: { 'next/link': path.join(root, 'native/web/router.tsx'), 'next/navigation': path.join(root, 'native/web/router.tsx'), 'next-themes': path.join(root, 'native/web/themes.tsx') },
    plugins: [{ name: 'native-persistence', setup(builder) {
      builder.onResolve({ filter: /^idb$/ }, args => ({ path: args.importer.endsWith('persistence-idb.ts') ? originalIdb : path.join(root, 'native/shared/persistence-idb.ts') }))
    } }],
  })
  const css = await postcss([tailwind({ base: root })]).process(await readFile(path.join(root, 'app/globals.css'), 'utf8'), { from: path.join(root, 'app/globals.css'), to: path.join(output, 'theme.css') })
  await writeFile(path.join(output, 'theme.css'), css.css + '\n' + await readFile(path.join(root, 'native/web/native.css'), 'utf8'))
  process.stdout.write(JSON.stringify({ inputs: Object.keys(result.metafile.inputs), recovery }))
}
