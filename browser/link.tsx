import { forwardRef, type AnchorHTMLAttributes, type MouseEvent } from "react"
import { portable, router } from "./navigation"

type UrlObject = { pathname?: string; query?: Record<string, string | string[] | number | boolean | undefined>; hash?: string }
type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | UrlObject
  replace?: boolean
  scroll?: boolean
  prefetch?: boolean | null
  shallow?: boolean
  locale?: string | false
  onNavigate?: (event: { preventDefault(): void }) => void
}
function formatHref(href: string | UrlObject): string {
  if (typeof href === "string") return href
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(href.query || {})) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, String(item))
  }
  const hash = href.hash ? (href.hash.startsWith("#") ? href.hash : `#${href.hash}`) : ""
  return `${href.pathname || ""}${query.size ? `?${query}` : ""}${hash}`
}

/** Real anchors retain copying, downloads, external URLs, modifier-clicks,
 * new tabs, and native same-page anchors. Only plain same-origin clicks route. */
const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({
  href, replace, scroll, prefetch: _prefetch, shallow: _shallow, locale: _locale,
  onClick, onNavigate, target, download, children, ...props
}, ref) {
  const address = formatHref(href)
  const localFileRoute = portable && address.startsWith("/") && !address.startsWith("//")
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
      || (target && target.toLowerCase() !== "_self") || download !== undefined || event.currentTarget.rel.split(/\s+/).includes("external")) return
    if (localFileRoute) {
      event.preventDefault()
      if (replace) router.replace(address, { scroll })
      else router.push(address, { scroll })
      return
    }
    const destination = new URL(event.currentTarget.href, window.location.href)
    if (!/^https?:$/.test(destination.protocol) || destination.origin !== window.location.origin) return
    // Let the browser manage same-page anchors, including keyboard focus.
    if (destination.pathname === window.location.pathname && destination.search === window.location.search && destination.hash) return
    let cancelled = false
    onNavigate?.({ preventDefault: () => { cancelled = true } })
    if (cancelled) { event.preventDefault(); return }
    event.preventDefault()
    if (replace) router.replace(destination.href, { scroll })
    else router.push(destination.href, { scroll })
  }
  return <a {...props} ref={ref} href={localFileRoute ? "#" : address} target={target} download={download} onClick={click}>{children}</a>
})
export default Link
