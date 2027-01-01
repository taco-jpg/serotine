import "../app/globals.css"
import { Component, type ReactNode, useDeferredValue, useEffect } from "react"
import { createRoot } from "react-dom/client"
import LandingPage from "../app/page"
import LoginPage from "../app/login/page"
import ChatLayoutClient from "../app/chat/layout-client"
import ChatIndexPage from "../app/chat/page"
import CommunitiesPage from "../app/chat/communities/page"
import ChatClient from "../app/chat/[pubkey]/chat-client"
import ErrorPage from "../app/error"
import NotFound from "../app/not-found"
import { ThemeProvider } from "../components/theme-provider"
import { MobileViewport } from "../components/mobile-viewport"
import { CHAT_TAB_TITLE } from "../components/chat/tab-indicator"
import { parseConversationAddress } from "../lib/conversation-route"
import { RouteNotFound, useLocation, usePathname } from "./navigation"
import { createRouteSelector, resolveRoute, RouteKind } from "./route-selection"

import { rustClient } from "../lib/rust-client"

// Defined by the static browser build. Legacy/native entrypoints
// need neither a Rust compiler nor a change to their security policies.
declare const __SEROTINE_ROUTE_WASM__: string | undefined
const routeSelector = createRouteSelector(typeof __SEROTINE_ROUTE_WASM__ === "string" ? __SEROTINE_ROUTE_WASM__ : undefined)

class PageBoundary extends Component<{ children: ReactNode; location: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidUpdate(previous: Readonly<{ children: ReactNode; location: string }>) {
    if (this.state.error && previous.location !== this.props.location) this.setState({ error: null })
  }
  render() {
    if (this.state.error instanceof RouteNotFound) return <NotFound />
    if (this.state.error) return <ErrorPage error={this.state.error} reset={() => this.setState({ error: null })} />
    return this.props.children
  }
}

function Routes() {
  const pathname = usePathname()
  const { path, kind, address, chatRoute } = resolveRoute(pathname, routeSelector, parseConversationAddress)
  const routeEngine = routeSelector.engine
  useEffect(() => {
    // Local, non-identifying diagnostic; allows tests to distinguish Wasm from fallback.
    document.documentElement.dataset.serotineRouteEngine = routeEngine
    document.documentElement.dataset.serotineClientEngine = rustClient ? "rust-wasm" : "webcrypto"
  }, [routeEngine])
  useEffect(() => {
    // The mounted chat layout owns its generic unread title across chat routes.
    if (chatRoute) return
    document.title = path === "/" ? "Serotine — Private messaging for the people you choose" : CHAT_TAB_TITLE
  }, [path, chatRoute])
  if (kind === RouteKind.Landing) return <LandingPage />
  if (kind === RouteKind.Login) return <LoginPage />
  let page: ReactNode
  if (kind === RouteKind.Inbox) page = <ChatIndexPage />
  else if (kind === RouteKind.Communities) page = <CommunitiesPage />
  else {
    if (!address) return <NotFound />
    page = <ChatClient key={address} params={{ pubkey: address }} />
  }
  // Deliberately no pathname key: switching conversations must not restart
  // the engine, release call state, or drop an in-flight outgoing message.
  return <ChatLayoutClient><Following>{page}</Following></ChatLayoutClient>
}
/** The pressed row lights up at once; the chat it opens, which is much more to draw, comes right behind. */
function Following({ children }: { children: ReactNode }) { return useDeferredValue(children) }

function Application() {
  const location = useLocation()
  return <ThemeProvider attribute="class" defaultTheme="system" enableSystem enableColorScheme disableTransitionOnChange>
    <MobileViewport />
    <PageBoundary location={location}><Routes /></PageBoundary>
  </ThemeProvider>
}

const root = document.getElementById("root")
if (!root) throw new Error("The Serotine application root is missing.")
createRoot(root).render(<Application />)

