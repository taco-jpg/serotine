/** Browser routing for the static client. The messaging provider stays mounted
 * while chat routes change; navigating never clears device-local state. */
import { useMemo, useSyncExternalStore } from "react"

type NavigationOptions = { scroll?: boolean }
const listeners = new Set<() => void>()
const notify = () => { for (const listener of listeners) listener() }

if (typeof window !== "undefined") {
  window.addEventListener("popstate", notify)
  window.addEventListener("hashchange", notify)
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const currentLocation = () => window.location.pathname + window.location.search + window.location.hash
const currentPathname = () => window.location.pathname
const currentSearch = () => window.location.search

function navigate(href: string, replace: boolean, options: NavigationOptions = {}) {
  const destination = new URL(href, window.location.href)
  if (!/^https?:$/.test(destination.protocol)) throw new Error("Unsupported navigation URL.")
  if (destination.origin !== window.location.origin) {
    if (replace) window.location.replace(destination.href)
    else window.location.assign(destination.href)
    return
  }
  const oldURL = window.location.href
  const oldHash = window.location.hash
  const state = window.history.state
  const nextState = state && typeof state === "object" ? { ...state } : {}
  if (replace) window.history.replaceState(nextState, "", destination.href)
  else window.history.pushState(nextState, "", destination.href)
  notify()
  // Community invitations and message deep links already listen for native
  // hash changes. pushState itself does not emit that event.
  if (destination.hash !== oldHash) {
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: destination.href }))
  }
  if (options.scroll !== false) {
    requestAnimationFrame(() => {
      if (destination.href !== window.location.href) return
      if (destination.hash) {
        let id: string
        try { id = decodeURIComponent(destination.hash.slice(1)) } catch { return }
        document.getElementById(id)?.scrollIntoView()
      } else {
        window.scrollTo({ top: 0, left: 0, behavior: "instant" })
      }
    })
  }
}

// This object must retain identity between renders. Existing effects include
// useRouter() in their dependency lists, as they did under the App Router.
export const router = Object.freeze({
  push: (href: string, options?: NavigationOptions) => navigate(href, false, options),
  replace: (href: string, options?: NavigationOptions) => navigate(href, true, options),
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  refresh: () => window.location.reload(),
  prefetch: (_href: string) => Promise.resolve(),
})

export function useRouter() { return router }
export function usePathname() { return useSyncExternalStore(subscribe, currentPathname, () => "/") }
export function useLocation() { return useSyncExternalStore(subscribe, currentLocation, () => "/") }
export function useSearchParams() {
  const search = useSyncExternalStore(subscribe, currentSearch, () => "")
  return useMemo(() => new URLSearchParams(search), [search])
}

export class RouteNotFound extends Error {
  constructor() { super("This address isn’t here.") }
}
export function notFound(): never { throw new RouteNotFound() }
