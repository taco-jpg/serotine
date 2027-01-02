const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const ts = require("typescript")
const root = path.resolve(__dirname, "..")
const read = file => fs.readFileSync(path.join(root, file), "utf8")
const css = read("app/landing.module.css")
const code = Object.fromEntries(["page.tsx", "landing-client.tsx", "landing-stage.tsx", "landing-door.tsx", "landing-hinge.ts", "landing-examples.tsx", "landing-light.ts", "landing-seal.ts"].map(name => [name, read(`app/${name}`)]))
const classes = Object.fromEntries([...css.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(m => [m[1], m[1]]))
const compile = (text, name) => ts.transpileModule(text, { fileName: name, compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true })

// Pure document contract, not a React renderer or a hydration test. Components
// are traversed as JSX records with their server-side hook values; typing, light,
// replies and theme switching are exercised in the browser by scripts/landing-smoke.cjs.
let ids = 0
const Fragment = Symbol("fragment")
const React = { Fragment, createElement: (type, props, ...children) => ({ type, props: children.length ? { ...props, children } : { ...props } }) }
const hooks = {
  Fragment, useId: () => `id-${++ids}`, useState: value => [typeof value === "function" ? value() : value, () => {}], useRef: current => ({ current }),
  useEffect() {}, useLayoutEffect() {}, useMemo: make => make(), useCallback: call => call, useSyncExternalStore: (_subscribe, _client, server) => server(),
  createContext(value) { const context = { value }; context.Provider = props => { context.value = props.value; return props.children }; return context },
  useContext: context => context.value,
}
const modules = {
  react: hooks,
  "@astryxdesign/core/Button": { Button: ({ label, icon, isDisabled, isIconOnly, variant: _variant, ...props }) => React.createElement("button", { ...props, type: "button", disabled: isDisabled, "aria-label": isIconOnly ? label : undefined }, icon, isIconOnly ? null : label) },
  "react-dom": { flushSync: run => run() },
  "next-themes": { useTheme: () => ({ resolvedTheme: undefined, setTheme: () => {} }) },
  "next/navigation": { useRouter: () => ({ push() {} }) },
  "next/link": { default: props => React.createElement("a", props) },
  "./landing.module.css": { default: classes },
  "@/components/theme-provider": { usePalette: () => ({ palette: { id: "default" }, selectPalette: () => true }) },
  "@/components/ui/app-logo": { AppLogo: () => React.createElement("span", {}, "serotine") },
  "@/components/ui/button": { Button: ({ asChild, ...props }) => asChild ? props.children : React.createElement("button", props) },
  "@/components/ui/icons": new Proxy({}, { get: (_, name) => name === "__esModule" ? true : () => React.createElement("svg", { "aria-hidden": true }) }),
  // The landing page's Astryx parts, rendered as the elements they produce.
  "./landing-astryx": {
    LandingTheme: props => props.children,
    Heading: ({ level, ...props }) => React.createElement(`h${level}`, props),
    Text: ({ as = "span", ...props }) => React.createElement(as, props),
    Link: ({ hasUnderline: _hasUnderline, type: _type, ...props }) => React.createElement("a", props),
  },
}
const files = { "@/lib/peer-mode": "lib/peer-mode.ts", "./landing-client": "app/landing-client.tsx", "./landing-stage": "app/landing-stage.tsx", "./landing-door": "app/landing-door.tsx", "./landing-hinge": "app/landing-hinge.ts", "@/lib/saved-identity": "lib/saved-identity.ts", "./landing-light": "app/landing-light.ts", "./landing-examples": "app/landing-examples.tsx", "./landing-seal": "app/landing-seal.ts", "@/lib/themes": "lib/themes.ts", "@/components/ui/figure": "components/ui/figure.tsx", "@/components/ui/file-tile": "components/ui/file-tile.tsx" }
function load(name) {
  if (modules[name]) return modules[name]
  const file = files[name] || (name === "page" ? "app/page.tsx" : undefined)
  if (!file) throw new Error(`Unexpected dependency: ${name}`)
  const exports = modules[name] = {}
  vm.runInNewContext(compile(read(file), path.basename(file)).outputText, { exports, React, TextEncoder, TextDecoder, Uint8Array, crypto, require: load })
  return exports
}
const pageExports = load("page"), sealModule = load("./landing-seal")
const elements = []
function visit(node) {
  if (node == null || typeof node === "boolean") return ""
  if (Array.isArray(node)) return node.map(visit).join("")
  if (typeof node !== "object") return String(node)
  if (node.type === Fragment) return visit(node.props.children)
  if (typeof node.type === "function") return visit(node.type(node.props))
  const item = { tag: node.type, props: node.props, text: "" }
  elements.push(item); item.text = visit(node.props.children); return item.text
}
const text = visit(React.createElement(pageExports.default))
const find = tag => elements.filter(e => e.tag === tag)
const withAttribute = name => elements.filter(e => name in e.props)

test("all landing TypeScript transpiles and every CSS module reference exists", () => {
  for (const [name, text] of Object.entries(code)) {
    assert.deepEqual(compile(text, name).diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), [])
    const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    function inspect(node) { if (ts.isPropertyAccessExpression(node) && node.expression.getText(ast) === "styles") assert.ok(classes[node.name.text], `${name}: ${node.name.text}`); ts.forEachChild(node, inspect) }
    inspect(ast)
  }
  assert.match(pageExports.metadata.title, /Serotine/)
  assert.match(pageExports.metadata.description, /Private messaging/)
})

test("one heading, one main, and a hero that says what it is in one line", () => {
  assert.equal(find("h1").length, 1); assert.equal(find("main").length, 1)
  assert.equal(find("h1")[0].text, "The server only gets the shadow.")
  assert.ok(find("h1")[0].text.split(/\s+/).length <= 7)
  assert.match(text, /a messenger that only the people in a chat can read\./)
  assert.ok(find("h2").length >= 4)
  for (const h2 of find("h2")) assert.ok(h2.props.id, `${h2.text} is a labelled section heading`)
})

test("headings speak in the size of the text, so the reader's own message stays the largest thing", () => {
  const spoken = elements.filter(e => e.props.className === "site-say")
  for (const heading of [...find("h1"), ...find("h2")]) {
    assert.ok(spoken.some(block => block.text.startsWith(heading.text)), `${heading.text} opens a paragraph`)
    assert.ok(!heading.props.className, `${heading.text} brings no size of its own`)
  }
  assert.match(css, /\.grow \{[^}]*font-size: calc\(clamp\(1\.75rem, [^}]*4\.5rem\)/)
  assert.equal(spoken.length, find("h1").length + find("h2").length)
})

test("unique targets, keyboard skip link and real non-prefetching app routes", () => {
  const ids = elements.filter(e => e.props.id).map(e => e.props.id)
  assert.equal(new Set(ids).size, ids.length)
  const links = find("a")
  for (const link of links) {
    assert.notEqual(link.props.href, "#")
    if (link.props.href.startsWith("#")) assert.ok(ids.includes(link.props.href.slice(1)), link.props.href)
    if (link.props.href.startsWith("/")) assert.ok(["/", "/login", "/chat"].includes(link.props.href), link.props.href)
    if (["/login", "/chat"].includes(link.props.href)) assert.equal(link.props.prefetch, false)
    if (link.props.target === "_blank") { assert.match(link.props.rel, /noopener/); assert.match(link.props.rel, /noreferrer/) }
  }
  assert.equal(links[0].props.href, "#main"); assert.match(links[0].text, /Skip to content/)
  // "Open app" goes straight to /chat, which sends anyone without an identity
  // to /login; both "Create your identity" entries start at /login.
  assert.deepEqual(links.filter(l => l.text === "Open app").map(l => l.props.href), ["/chat"])
  assert.deepEqual(links.filter(l => l.text === "Create your identity").map(l => l.props.href), ["/login", "/login"])
  assert.ok(find("nav").every(nav => nav.props["aria-label"]))
  // The door's knob is a link as well, so it works without the door turning.
  const [knob] = withAttribute("data-knob")
  assert.equal(knob.tag, "a"); assert.equal(knob.props.href, "/login"); assert.equal(knob.props["aria-label"], "Go through the door to join")
})

test("somebody who already has an identity here is sent to their messages, and only they are", () => {
  const ask = (saved, blocked) => {
    const exports = {}
    const localStorage = { getItem: key => { if (blocked) throw new Error("blocked"); return saved[key] ?? null } }
    vm.runInNewContext(compile(read("lib/saved-identity.ts"), "saved-identity.ts").outputText, { exports, localStorage })
    return exports.hasSavedIdentity()
  }
  assert.equal(ask({}), false)
  assert.equal(ask({ serotine_identity_v2: "{}" }), true)
  assert.equal(ask({ serotine_identity_public_enc: "04", serotine_identity_private_enc: "{}" }), true)
  assert.equal(ask({ serotine_identity_public_enc: "04" }), false, "half an identity is repaired at /login")
  assert.equal(ask({ serotine_identity_v2: "{}" }, true), false, "blocked storage is explained at /login")

  // The same page again, as a browser with a saved identity shows it.
  const { useSyncExternalStore } = hooks, { hasSavedIdentity } = modules["@/lib/saved-identity"], start = elements.length
  hooks.useSyncExternalStore = (_subscribe, client) => client(); modules["@/lib/saved-identity"].hasSavedIdentity = () => true
  try { visit(React.createElement(pageExports.default)) } finally { hooks.useSyncExternalStore = useSyncExternalStore; modules["@/lib/saved-identity"].hasSavedIdentity = hasSavedIdentity }
  const links = elements.splice(start).filter(e => e.tag === "a")
  assert.deepEqual(links.filter(l => l.text === "Open your messages").map(l => l.props.href), ["/chat", "/chat"])
  assert.ok(!links.some(l => l.props.href === "/login"))
  assert.equal(links.find(l => "data-knob" in l.props).props["aria-label"], "Go through the door to your messages")
})

test("the message in the opening is a labelled, bounded field and its shadow is never the text", () => {
  assert.equal(withAttribute("data-seal").length, 1)
  const [input] = withAttribute("data-seal-input")
  assert.equal(input.tag, "textarea")
  assert.equal(input.props.maxLength, sealModule.MAX_SEAL_INPUT)
  assert.equal(input.props.value, sealModule.DEFAULT_SEAL_TEXT)
  assert.ok(input.props.readOnly, "the field waits for hydration")
  assert.equal(find("label").find(l => l.props.htmlFor === input.props.id)?.text, "Your message to Mara")
  const [output] = withAttribute("data-seal-output")
  assert.equal(output.text, sealModule.toHex(sealModule.placeholderPacket(sealModule.DEFAULT_SEAL_TEXT)))
  const theme = find("button").find(b => b.props.className === "themeToggle")
  assert.ok(theme && theme.props.disabled, "theme toggle waits for hydration")
  assert.equal(theme.props["aria-label"], "Change color theme")
})

test("the page says where its examples run and that the address is not kept", () => {
  assert.match(text, /really encrypted, here in this tab/)
  assert.match(text, /This one is only for show\./)
})

test("messages on the page are really encrypted and a changed byte is refused", async () => {
  const { createChannel, placeholderPacket, toHex, DEFAULT_SEAL_TEXT, MAX_SEAL_INPUT } = sealModule
  const channel = await createChannel(globalThis.crypto)
  for (const sample of ["a", DEFAULT_SEAL_TEXT, "¿Mañana? 🎂", "x".repeat(MAX_SEAL_INPUT)]) {
    const packet = await channel.seal(sample)
    assert.equal(packet.length, 12 + Buffer.byteLength(sample) + 16, "nonce, text and tag")
    assert.equal(await channel.open(packet), sample)
    assert.equal(placeholderPacket(sample).length, packet.length, "the stand-in is as long as the real thing")
    assert.notEqual(toHex(packet), toHex(await channel.seal(sample)), "the same words never look the same twice")
    for (const index of [0, 11, 12, packet.length - 17, packet.length - 1]) {
      const changed = packet.slice(); changed[index] ^= 1
      assert.equal(await channel.open(changed), null, `byte ${index}`)
    }
  }
  const other = await createChannel(globalThis.crypto)
  assert.equal(await other.open(await channel.seal("hello")), null, "another pair of keys opens nothing")
  assert.match(toHex(Uint8Array.of(0, 10, 255)), /^00 0a ff$/)
})

test("an address made on the page has the form of a real one", async () => {
  const [first, second] = await Promise.all([sealModule.createAddress(globalThis.crypto), sealModule.createAddress(globalThis.crypto)])
  for (const address of [first, second]) assert.match(address, /^04[0-9a-f]{128}$/)
  assert.notEqual(first, second)
  const channel = await sealModule.createChannel(globalThis.crypto)
  for (const address of channel.addresses) assert.match(address, /^04[0-9a-f]{128}$/)
  assert.notEqual(...channel.addresses)
})

test("every byte has a pin, and the page names the parts as the packet is really laid out", () => {
  const pins = find("button").filter(button => /^Byte \d+$/.test(button.props["aria-label"] ?? ""))
  const parts = pins.map(pin => pin.props["data-part"]), words = new TextEncoder().encode(sealModule.DEFAULT_SEAL_TEXT).length
  assert.deepEqual(parts, [...Array(12).fill("nonce"), ...Array(words).fill("words"), ...Array(16).fill("seal")])
  assert.ok(pins.every(pin => pin.props.disabled && pin.props["data-lit"]), "before the keys are made the light is through and nothing moves")
  assert.match(text, new RegExp(`12 bytes of chance.*${words} bytes that are your words.*16 bytes that give it away`))
})

test("the relay's record lists what its own table holds, and only that", () => {
  const [record] = withAttribute("data-relay-record"), table = read("migrations/0002_authenticated_transport.sql")
  for (const column of ["senderPubKey", "recipientPubKey", "encryptedData", "createdAt", "expiresAt"]) assert.ok(table.includes(column), column)
  assert.deepEqual(elements.filter(e => e.tag === "dt").map(e => e.text), ["From", "To", "Arrived", "Size", "Contents", "Deleted"])
  assert.ok(!record.text.includes(sealModule.DEFAULT_SEAL_TEXT))
})

test("the limits stay on the page in plain words", () => {
  for (const phrase of [
    "It hasn’t been audited.", "has not undergone an independent security audit",
    "No forward secrecy yet.", "does not provide forward secrecy",
    "The relay sees metadata.", "routing addresses and timing", "up to seven days",
    "Deleting is local.", "does not erase a recipient’s copy",
  ]) assert.ok(text.includes(phrase), phrase)
  assert.ok(find("ol").some(list => list.props.className === "limitList"))
})

test("the landing page sends, stores and injects nothing", () => {
  for (const [name, text] of Object.entries(code)) {
    assert.doesNotMatch(text, /\bfetch\(|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|innerHTML|dangerouslySetInnerHTML|\beval\(/, name)
    // Only one file touches keys, and its private keys can't be read out again.
    if (name !== "landing-seal.ts") assert.doesNotMatch(text, /\bcrypto\./, name)
  }
  assert.doesNotMatch(code["landing-seal.ts"], /(generateKey|deriveKey)\([^\n]*, true, \[/)
  assert.doesNotMatch(code["landing-seal.ts"], /"(jwk|pkcs8)"/)
})

test("styles come from the app's tokens and respect motion and contrast settings", () => {
  assert.match(css, /--paper: var\(--background\)/)
  assert.match(css, /--ink: var\(--foreground\)/)
  assert.match(css, /--accent: var\(--primary\)/)
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "")
  assert.doesNotMatch(rules, /@import|@font-face|url\(|https?:|backdrop-filter/)
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(css, /@media \(forced-colors: active\)/)
  assert.match(css, /:focus-visible/)
  assert.match(css, /:global\(html\):has\(\.landing\)/)
})
