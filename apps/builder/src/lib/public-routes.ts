/**
 * Paths the proxy middleware lets through without a session.
 *
 * Kept in its own module so the list can be tested without importing the
 * middleware's server-only auth dependencies.
 */
export const PUBLIC_ROUTES = [
  "/integrations",
  // Durable connect links: the link token is the credential; no builder session.
  "/connect-link",
  "/r",
  "/l",
  "/dynamic-images",
  "/go",
  "/media/attachment",
  "/media/avatar",
  "/media/destination-avatar",
  "/media/post-author-avatar",
  "/minigames",
  // Public leaderboard page; the personal bar is attributed only via a signed token.
  "/leaderboards",
  // Short personal tool links (`/lb/`, `/mg/`, `/ma/`, `/ap/`, `/sp/<code>`):
  // each redirects to the tool's public page with a token minted from the code.
  "/lb",
  "/mg",
  "/ma",
  "/ap",
  "/sp",
  // Public Mini App runner; submissions are attributed only via a signed token.
  "/mini-apps",
  // Invitation codes are enrollment capabilities; accepting still requires a session.
  "/invitations",
  "/auth",
  "/api",
  "/.well-known",
  // Like "/api": the RPC handler runs the full router, where every procedure
  // carries its own auth middleware and answers an unauthenticated call with
  // a 401. Redirecting here instead would hand the typed client the sign-in
  // page's HTML, which it cannot tell from a failed call.
  "/rpc",
  "/ws",
  "/mcp",
  "/storage",
  "/checkout",
  "/unsubscribe",
  "/email-topic",
  "/extensions",
  "/booking",
  // Web shop; the cart and orders are attributed only via a signed shop token.
  "/shop",
  "/portal/redeem",
  // Self-host license APIs, called server-to-server by deployments. Refresh,
  // top-up and redeem authenticate with the signed license token; activate has
  // no license yet and is authorized by its redemption codes.
  "/portal/api/licenses",
  "/webchat",
  // Bot simulator preview: frames a website with the webchat widget for demos.
  "/bs",
  "/t/",
  // The tenant's public template store; templates open on /t/template.
  "/store",
  // The neutral `ConnectSession` completion page — the person finishing an
  // API/MCP-started OAuth connect is never necessarily a builder user or a
  // member of the workspace that started it. `sessionId` itself is the
  // capability token (see `app/connect/[sessionId]/page.tsx`'s doc comment).
  "/connect",
  "/account/delete",
  // Static info page for app-store data-deletion disclosures; no session data.
  "/delete-account",
  // Hosted legal pages of a white-label agency, read by anyone who signs up on its domain.
  "/legal",
]

/**
 * Whether the middleware lets a request through without a session.
 *
 * Matching is by path SEGMENT, never by bare `startsWith`: a plain prefix test
 * opens far more than the entry names — "/t" would also match "/templates",
 * and "/rpc" would match a future "/rpcadmin". A trailing slash on an entry is
 * therefore cosmetic here, and an entry still opens everything nested under it,
 * so the list is pinned by a test.
 */
export function isPublicRoute(pathname: string) {
  for (const route of PUBLIC_ROUTES) {
    const base = route.endsWith("/") ? route.slice(0, -1) : route
    if (pathname === base || pathname.startsWith(`${base}/`)) {
      return true
    }
  }
  return false
}
