// SIP-4: fixed, local-only artwork. No identity, message count or message data
// reaches the browser chrome, and no unread-dependent asset request is made.
export const CHAT_TAB_TITLE = "Serotine | Secure Communication"
const UNREAD_TAB_TITLE = "• " + CHAT_TAB_TITLE
const MARK = '<clipPath id="t"><rect width="32" height="32" rx="7.2"/></clipPath><g clip-path="url(#t)"><g transform="scale(.03125)"><defs><radialGradient id="wall" gradientUnits="userSpaceOnUse" cx="750" cy="251" r="880"><stop stop-color="#ffb257"/><stop offset=".42" stop-color="#ff8a3a"/><stop offset="1" stop-color="#ef6526"/></radialGradient><radialGradient id="floor" gradientUnits="userSpaceOnUse" cx="750" cy="700" r="900"><stop stop-color="#ffd69a"/><stop offset=".5" stop-color="#ffc178"/><stop offset="1" stop-color="#f5a455"/></radialGradient><linearGradient id="shadow" gradientUnits="userSpaceOnUse" x1="560" y1="700" x2="330" y2="1050"><stop stop-color="#012a38"/><stop offset=".5" stop-color="#023c4e"/><stop offset="1" stop-color="#02546d"/></linearGradient><linearGradient id="person" gradientUnits="userSpaceOnUse" x1="710" y1="85" x2="470" y2="700"><stop stop-color="#025068"/><stop offset=".5" stop-color="#023d50"/><stop offset="1" stop-color="#012a38"/></linearGradient></defs><path fill="url(#wall)" d="M-1024-1024H2048V760H-1024Z"/><path fill="url(#floor)" d="M-1024 700H2048V2048H-1024Z"/><path fill="url(#shadow)" d="M384 664H736L758.4 700-77.4 2048H-986.4L361.6 700Z"/><path fill="url(#person)" d="M758.4 700 675.085 504.771A225.68 225.68 0 1 0 444.915 504.771L361.6 700Z"/></g></g>'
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
