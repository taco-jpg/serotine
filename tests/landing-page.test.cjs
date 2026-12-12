const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const ts = require("typescript")
const root = path.resolve(__dirname, "..")
const read = file => fs.readFileSync(path.join(root, file), "utf8")
const source = read("app/page.tsx"), client = read("app/landing-client.tsx")
const seal = read("app/landing-seal-preview.ts"), css = read("app/landing.module.css")
const classes = Object.fromEntries([...css.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(m => [m[1], m[1]]))
const compile = (text, name) => ts.transpileModule(text, { fileName: name, compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true })

// Pure document contract, not a React renderer or a hydration test. Components
// are traversed as JSX records with their server-side hook values; typing and
// theme switching are exercised in the browser by scripts/landing-smoke.cjs.
const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) }
const sealModule = {}
vm.runInNewContext(compile(seal, "landing-seal-preview.ts").outputText, { exports: sealModule })
const clientModule = {}
vm.runInNewContext(compile(client, "landing-client.tsx").outputText, {
  exports: clientModule, React,
  require(name) {
    if (name === "react") return { useId: () => "seal", useState: value => [value, () => {}], useSyncExternalStore: (_subscribe, _client, server) => server() }
    if (name === "next-themes") return { useTheme: () => ({ resolvedTheme: undefined, setTheme: () => {} }) }
    if (name === "@astryxdesign/core/Button") return { Button: ({ label, icon, isDisabled, isIconOnly, variant: _variant, ...props }) => React.createElement("button", { ...props, type: "button", disabled: isDisabled, "aria-label": isIconOnly ? label : undefined }, icon, isIconOnly ? null : label) }
    if (name === "./landing-seal-preview") return sealModule
    if (name === "./landing.module.css") return { default: classes }
    throw new Error(`Unexpected dependency: ${name}`)
  },
})
const pageExports = {}
vm.runInNewContext(compile(source, "page.tsx").outputText, {
  exports: pageExports, React,
  require(name) {
    if (name === "next/link") return { default: props => React.createElement("a", props, props.children) }
    if (name === "./landing.module.css") return { default: classes }
    if (name === "./landing-client") return clientModule
    if (name === "@/components/ui/identity-icon") return { IdentityIcon: () => React.createElement("span", { "aria-hidden": true }) }
    if (name === "@/components/ui/app-logo") return { AppLogo: () => React.createElement("span", {}, "serotine.") }
    if (name === "@/components/ui/button") return { Button: props => props.children }
    // The landing page's Astryx parts, rendered as the elements they produce.
    if (name === "./landing-astryx") return {
      LandingTheme: props => props.children,
      Heading: ({ level, ...props }) => React.createElement(`h${level}`, props, props.children),
      Text: ({ as = "span", ...props }) => React.createElement(as, props, props.children),
      Link: ({ hasUnderline: _hasUnderline, type: _type, ...props }) => React.createElement("a", props, props.children),
      Code: props => React.createElement("code", props, props.children),
    }
    throw new Error(`Unexpected dependency: ${name}`)
  },
})
const elements = []
function visit(node) {
  if (node == null || typeof node === "boolean") return ""
  if (Array.isArray(node)) return node.map(visit).join("")
  if (typeof node !== "object") return String(node)
  if (typeof node.type === "function") return visit(node.type(node.props))
  const item = { tag: node.type, props: node.props, text: "" }
  elements.push(item); item.text = visit(node.props.children); return item.text
}
const text = visit(React.createElement(pageExports.default))
const find = tag => elements.filter(e => e.tag === tag)
const withAttribute = name => elements.filter(e => name in e.props)

test("all landing TypeScript transpiles and every CSS module reference exists", () => {
  for (const [name, code] of [["page.tsx", source], ["landing-client.tsx", client], ["landing-seal-preview.ts", seal]]) {
    assert.deepEqual(compile(code, name).diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), [])
    const ast = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    function inspect(node) { if (ts.isPropertyAccessExpression(node) && node.expression.getText(ast) === "styles") assert.ok(classes[node.name.text], node.name.text); ts.forEachChild(node, inspect) }
    inspect(ast)
  }
  assert.match(pageExports.metadata.title, /Serotine/)
  assert.match(pageExports.metadata.description, /Private messaging/)
})

test("one heading, one main, and a hero that says what it is in one line", () => {
  assert.equal(find("h1").length, 1); assert.equal(find("main").length, 1)
  assert.equal(find("h1")[0].text, "Only they can read it.")
  assert.ok(find("h1")[0].text.split(/\s+/).length <= 7)
  assert.match(text, /Private messaging for the people you choose, with no phone number or email\./)
  assert.ok(find("h2").length >= 4)
  for (const h2 of find("h2")) assert.ok(h2.props.id, `${h2.text} is a labelled section heading`)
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
})

test("the seal demo is labelled, bounded and honest about being an illustration", () => {
  assert.equal(withAttribute("data-seal").length, 1)
  const [input] = withAttribute("data-seal-input")
  assert.equal(input.tag, "textarea")
  assert.equal(input.props.maxLength, sealModule.MAX_SEAL_INPUT)
  assert.equal(input.props.value, sealModule.DEFAULT_SEAL_TEXT)
  const label = find("label").find(l => l.props.htmlFor === input.props.id)
  assert.equal(label?.text, "You write")
  const [output] = withAttribute("data-seal-output")
  assert.equal(output.text, sealModule.sealPreview(sealModule.DEFAULT_SEAL_TEXT))
  assert.match(text, /Illustration only\. Nothing you type leaves this page, and this is not real encryption\./)
  const theme = find("button").find(b => b.props.className === "themeToggle")
  assert.ok(theme && theme.props.disabled, "theme toggle waits for hydration")
  assert.equal(theme.props["aria-label"], "Change color theme")
})

test("the seal preview is deterministic, grouped hex and never echoes the text", () => {
  const { sealPreview, MAX_SEAL_INPUT } = sealModule
  for (const sample of ["", "a", "Tell me when you get there.", "deadbeef", "x".repeat(MAX_SEAL_INPUT * 2)]) {
    const result = sealPreview(sample)
    assert.equal(result, sealPreview(sample))
    assert.match(result, /^[0-9a-f]{1,4}( [0-9a-f]{1,4})*$/)
    assert.ok(result.replace(/ /g, "").length <= 96 * 2)
    if (sample.length > 3) assert.ok(!result.replace(/ /g, "").includes(sample.toLowerCase()))
  }
  assert.notEqual(sealPreview("hello"), sealPreview("hellp"))
  assert.equal(sealPreview("x".repeat(MAX_SEAL_INPUT)), sealPreview("x".repeat(MAX_SEAL_INPUT + 50)))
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
  for (const [name, code] of [["page.tsx", source], ["landing-client.tsx", client], ["landing-seal-preview.ts", seal]]) {
    assert.doesNotMatch(code, /\bfetch\(|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|\bcrypto\.|innerHTML|dangerouslySetInnerHTML|\beval\(/, name)
  }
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
