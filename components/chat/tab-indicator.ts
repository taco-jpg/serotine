// SIP-4: fixed, local-only artwork. No identity, message count or message data
// reaches the browser chrome, and no unread-dependent asset request is made.
export const CHAT_TAB_TITLE = "Serotine | Secure Communication"
const UNREAD_TAB_TITLE = "• " + CHAT_TAB_TITLE
const MARK = '<clipPath id="t"><rect width="32" height="32" rx="7.2"/></clipPath><g clip-path="url(#t)"><g transform="scale(.03125)"><g><path fill="#ffb385" d="M0 0h1024v1024H0z"/></g><g transform="translate(512 512) scale(1.22) translate(-512 -512)"><g><path fill="#0a2a36" d="M241.24 697.53A344.4 344.4 0 1 1 571.8 823.86L289.56 873.63A16.4 16.4 0 0 1 270.98 852.82A172.2 172.2 0 0 0 241.24 697.53Z"/><path fill="#f9fbfb" d="M682.23 295.9A254.2 254.2 0 1 1 263.39 537.72A16.4 16.4 0 0 1 291.42 523.11A215.77 215.77 0 0 0 655.56 312.88A16.4 16.4 0 0 1 682.23 295.9Z"/></g></g></g></g>'
const DOT = '<circle cx="25" cy="7" r="5" fill="#dc2626" stroke="#ffffff" stroke-width="1.5"/>'
const icon = (unread: boolean) => "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' + MARK + (unread ? DOT : "") + "</svg>")
const NORMAL_ICON = icon(false)
const UNREAD_ICON = icon(true)

function setIcon(unread: boolean) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"][data-serotine-tab-icon], link[rel="icon"][href="/serotine-icon.svg"]')
  if (!link) return
  if (!link.hasAttribute("data-serotine-tab-icon")) link.setAttribute("data-serotine-tab-icon", "")
  const href = unread ? UNREAD_ICON : NORMAL_ICON
  if (link.getAttribute("href") !== href) link.setAttribute("href", href)
}

export function setTabUnread(unread: boolean) {
  setIcon(unread)
  const title = unread ? UNREAD_TAB_TITLE : CHAT_TAB_TITLE
  if (document.title !== title) document.title = title
}

// Never overwrite a different route's title during cleanup.
export function clearTabUnread() {
  setIcon(false)
  if (document.title === UNREAD_TAB_TITLE) document.title = CHAT_TAB_TITLE
}
