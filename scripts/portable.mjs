import { readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { readFileSync } from "node:fs"

// The released file contains no server, credentials, sample account or user data.
export async function writePortable({ root, destination, html, javascript, css }) {
  function asset(url) {
    if (url.startsWith("data:")) return url
    const file = path.resolve(destination, "assets", url.startsWith("/") ? ".." + url : url)
    if (!file.startsWith(destination + path.sep)) throw new Error("Asset outside output.")
    const type = { ".svg": "image/svg+xml", ".png": "image/png", ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2" }[path.extname(file)]
    if (!type) throw new Error("Unknown portable asset " + url)
    return "data:" + type + ";base64," + readFileSync(file).toString("base64")
  }
  const script = await readFile(path.join(destination, javascript), "utf8")
  const styles = (await readFile(path.join(destination, css), "utf8"))
    .replace(/url\((["']?)((?:\.\/|\/)[^"')]+)\1\)/g, (_, _quote, url) => 'url("' + asset(url) + '")')
  const fonts = path.join(root, "public/fonts")
  const licenses = await Promise.all((await readdir(fonts)).filter(name => name.endsWith(".txt"))
    .map(file => readFile(path.join(fonts, file), "utf8")))
  const standalone = html.replace('href="/serotine-icon.svg"', 'href="' + asset("/serotine-icon.svg") + '"')
    .replace('href="/apple-touch-icon.png"', 'href="' + asset("/apple-touch-icon.png") + '"')
    .replace('<link rel="stylesheet" href="' + css + '">', () => '<style>' + styles.replace(/<\/style/gi, '<\\/style') + '</style>')
    .replace('<script type="module" src="' + javascript + '"></script>', () => '<script type="module">' + script.replace(/<\/script/gi, '<\\/script') + '</script>')
    .replace("</body>", () => "<!--\n" + licenses.join("\n").replaceAll("--", "—") + "\n-->\n</body>")
  if (standalone.includes('src="' + javascript + '"') || standalone.includes('href="' + css + '"')) throw new Error("Inlining failed.")
  await writeFile(path.join(root, "dist/Serotine.html"), standalone)
}
