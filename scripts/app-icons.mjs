/** Draws every app icon and launch image from native/icon/app.svg. Run it after changing that file: npm run icons */
import { readFile, writeFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = (...parts) => path.join(root, ...parts)
const scene = (await readFile(at('native/icon/app.svg'), 'utf8')).replace(/<!--[\s\S]*?-->/g, '').match(/<svg[^>]*>([\s\S]*)<\/svg>/)?.[1].replace(/>\s+</g, '><').trim()
const wall = scene?.match(/fill="(#[0-9a-f]{6})"/i)?.[1]
if (!wall) throw new Error('native/icon/app.svg needs its background first, with a six-digit colour.')

/** Shown while the native app starts: dark in both modes, so nothing flashes at night. */
const launchColor = '#0a2a36'

const svg = body => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${body}</svg>`)
/** The tile cut to a rounded square or a circle, optionally with the margin and shadow macOS expects. */
const tile = ({ radius, margin = 0, shadow = false }) => {
  const scale = (1024 - margin * 2) / 1024
  return svg(`${shadow ? '<filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="12" stdDeviation="12" flood-color="#000" flood-opacity=".28"/></filter>' : ''}<clipPath id="c"><rect width="1024" height="1024" rx="${radius}"/></clipPath><g transform="translate(${margin} ${margin}) scale(${scale})"${shadow ? ' filter="url(#s)"' : ''}><g clip-path="url(#c)">${scene}</g></g>`)
}
const full = svg(scene), rounded = tile({ radius: 229 }), round = tile({ radius: 512 }), mac = tile({ radius: 229, margin: 100, shadow: true })
/** Android draws 108 units and shows the middle 72, so the tile is two thirds of an adaptive icon. */
const adaptive = svg(`<g transform="translate(512 512) scale(.6667) translate(-512 -512)">${scene}</g>`)
const png = (image, size) => sharp(image, { density: 72 * Math.max(1, size / 1024) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()

/** Windows and browser icon file: a directory followed by one PNG per size. */
async function ico(sizes) {
  const images = await Promise.all(sizes.map(size => png(rounded, size)))
  const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((size, index) => {
    const entry = 6 + 16 * index
    head.writeUInt8(size % 256, entry); head.writeUInt8(size % 256, entry + 1); head.writeUInt16LE(1, entry + 4); head.writeUInt16LE(32, entry + 6)
    head.writeUInt32LE(images[index].length, entry + 8); head.writeUInt32LE(offset, entry + 12); offset += images[index].length
  })
  return Buffer.concat([head, ...images])
}
/** macOS icon file: tagged PNGs, normal and Retina. */
async function icns(image) {
  const chunk = (type, body) => { const head = Buffer.alloc(8); head.write(type, 'latin1'); head.writeUInt32BE(body.length + 8, 4); return Buffer.concat([head, body]) }
  const kinds = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 }
  return chunk('icns', Buffer.concat(await Promise.all(Object.entries(kinds).map(async ([type, size]) => chunk(type, await png(image, size))))))
}

// The browser tab. tab-indicator.ts shows the same drawing with a dot on it, so both are written here.
const tab = `<clipPath id="t"><rect width="32" height="32" rx="7.2"/></clipPath><g clip-path="url(#t)"><g transform="scale(.03125)">${scene}</g></g>`
if (/<circle|'/.test(tab)) throw new Error('The browser tab icon may not contain circles or single quotes: the unread dot is the only circle.')
await writeFile(at('public/serotine-icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${tab}</svg>\n`)
const indicator = await readFile(at('components/chat/tab-indicator.ts'), 'utf8')
if (!/^const MARK = '.*'$/m.test(indicator)) throw new Error('components/chat/tab-indicator.ts has no MARK line to update.')
await writeFile(at('components/chat/tab-indicator.ts'), indicator.replace(/^const MARK = '.*'$/m, () => `const MARK = '${tab}'`))
await writeFile(at('app/favicon.ico'), await ico([16, 32, 48]))
await writeFile(at('public/apple-touch-icon.png'), await sharp(await png(full, 180)).removeAlpha().png().toBuffer())

await writeFile(at('native/desktop/icon.png'), await png(rounded, 1024))
await writeFile(at('native/desktop/icon.ico'), await ico([16, 24, 32, 48, 64, 128, 256]))
await writeFile(at('native/desktop/icon.icns'), await icns(mac))

const ios = at('native/mobile/ios/App/App/Assets.xcassets')
await writeFile(path.join(ios, 'AppIcon.appiconset/AppIcon-512@2x.png'), await sharp(full).removeAlpha().png({ compressionLevel: 9 }).toBuffer())
const launch = await sharp({ create: { width: 2732, height: 2732, channels: 3, background: launchColor } }).png({ compressionLevel: 9 }).toBuffer()
for (const name of await readdir(path.join(ios, 'Splash.imageset'))) if (name.endsWith('.png')) await writeFile(path.join(ios, 'Splash.imageset', name), launch)

const android = at('native/mobile/android/app/src/main/res')
for (const [density, size] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
  const folder = path.join(android, `mipmap-${density}`)
  await writeFile(path.join(folder, 'ic_launcher.png'), await png(rounded, size))
  await writeFile(path.join(folder, 'ic_launcher_round.png'), await png(round, size))
  await writeFile(path.join(folder, 'ic_launcher_foreground.png'), await png(adaptive, size * 2.25))
}
const shape = body => `<shape xmlns:android="http://schemas.android.com/apk/res/android">${body}</shape>\n`
await writeFile(path.join(android, 'drawable/ic_launcher_background.xml'), shape(`<solid android:color="${wall}"/>`))
await writeFile(path.join(android, 'drawable/splash.xml'), shape(`<solid android:color="${launchColor}"/>`))
await rm(path.join(android, 'values/ic_launcher_background.xml'), { force: true })
