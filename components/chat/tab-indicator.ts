// SIP-4: fixed, local-only artwork. No identity, message count or message data
// reaches the browser chrome, and no unread-dependent asset request is made.
export const CHAT_TAB_TITLE = "Serotine | Secure Communication"
const UNREAD_TAB_TITLE = "• " + CHAT_TAB_TITLE
const MARK = '<clipPath id="t"><rect width="32" height="32" rx="7.2"/></clipPath><g clip-path="url(#t)"><g transform="scale(.03125)"><path fill="#02546d" d="M-1024-1024H2048V577H-1024Z"/><path fill="#ffdcc4" d="M-1024 576H2048V2048H-1024Z"/><path fill="#02546d" d="M448 576H768L-73.143 2048H-1024Z"/><path fill="#ffb385" d="M768 576 700.811 418.557A182 182 0 1 0 515.189 418.557L448 576Z"/></g></g>'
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
