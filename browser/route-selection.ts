/** Route-only bridge. No protocol, identity, storage, or network ownership. */
export const RouteKind = {
  NotFound: 0, Landing: 1, Login: 2, Inbox: 3, Communities: 4, Conversation: 5,
} as const
export type RouteKind = typeof RouteKind[keyof typeof RouteKind]
type Engine = "typescript" | "rust-wasm"
const CAPACITY = 4096

export function normalizePathname(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
}

export function typescriptRouteKind(path: string): RouteKind {
  if (path === "/") return RouteKind.Landing
  if (path === "/login") return RouteKind.Login
  if (path === "/chat") return RouteKind.Inbox
  if (path === "/chat/communities") return RouteKind.Communities
  return /^\/chat\/([^/]+)$/.test(path) ? RouteKind.Conversation : RouteKind.NotFound
}

/** A missing, blocked, invalid or trapped module must not break navigation.
 * Only pathname bytes cross this bounded ABI; no query, fragment, or keys. */
export function createRouteSelector(base64?: string) {
  let classifyWasm: ((path: Uint8Array) => RouteKind) | undefined
  let engine: Engine = "typescript"
  if (base64) {
    try {
      const module = new WebAssembly.Module(Uint8Array.from(atob(base64), character => character.charCodeAt(0)))
      if (WebAssembly.Module.imports(module).length !== 0) throw new Error("Unexpected route module imports")
      const { memory, route_version, route_capacity, route_buffer, route_classify } =
        new WebAssembly.Instance(module).exports
      if (!(memory instanceof WebAssembly.Memory) ||
          typeof route_version !== "function" || route_version() !== 1 ||
          typeof route_capacity !== "function" || route_capacity() !== CAPACITY ||
          typeof route_buffer !== "function" || typeof route_classify !== "function") {
        throw new Error("Unexpected route module ABI")
      }
      classifyWasm = (bytes: Uint8Array) => {
        const pointer = route_buffer() >>> 0
        const buffer = memory.buffer
        if (pointer + CAPACITY > buffer.byteLength) throw new Error("Invalid route buffer")
        new Uint8Array(buffer, pointer, bytes.length).set(bytes)
        const kind: unknown = route_classify(bytes.length)
        if (typeof kind !== "number" || !Number.isInteger(kind) || kind < 0 || kind > 5) {
          throw new Error("Invalid route classification")
        }
        return kind as RouteKind
      }
    } catch {
      // Do not weaken CSP or rely on Wasm availability. No remote telemetry.
    }
  }
  return {
    get engine(): Engine { return engine },
    classify(path: string): RouteKind {
      engine = "typescript"
      if (classifyWasm && path.length <= CAPACITY) {
        try {
          const bytes = new TextEncoder().encode(path)
          if (bytes.length <= CAPACITY) {
            const kind = classifyWasm(bytes)
            engine = "rust-wasm"
            return kind
          }
        } catch {
          classifyWasm = undefined
        }
      }
      return typescriptRouteKind(path)
    },
  }
}

export function resolveRoute(
  pathname: string,
  selector: ReturnType<typeof createRouteSelector>,
  parseAddress: (value: string) => string | null,
) {
  const path = normalizePathname(pathname)
  let kind = selector.classify(path)
  const address = kind === RouteKind.Conversation ? parseAddress(path.slice("/chat/".length)) : null
  if (kind === RouteKind.Conversation && !address) kind = RouteKind.NotFound
  const chatRoute = kind === RouteKind.Inbox || kind === RouteKind.Communities || kind === RouteKind.Conversation
  return { path, kind, address, chatRoute }
}
