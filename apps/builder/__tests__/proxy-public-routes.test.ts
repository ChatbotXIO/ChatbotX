import { describe, expect, test } from "vitest"
import { isPublicRoute } from "@/lib/public-routes"

describe("isPublicRoute", () => {
  test("/rpc is public so the RPC handler can answer 401 itself", () => {
    // The handler runs the full router and every procedure carries its own
    // auth middleware. Redirecting instead would return the sign-in page's
    // HTML to the typed client, which reads as a malformed response rather
    // than an expired session.
    expect(isPublicRoute("/rpc")).toBe(true)
    expect(isPublicRoute("/rpc/integrationMessengerAPIs")).toBe(true)
  })

  test("/api stays public for the token-authenticated public router", () => {
    expect(isPublicRoute("/api")).toBe(true)
    expect(isPublicRoute("/api/contacts")).toBe(true)
  })

  test("inbound webhook deliveries (/api/hooks/<token>) need no session", () => {
    // The sender is an external system; the token in the path is the credential.
    expect(isPublicRoute("/api/hooks/iwh_abc")).toBe(true)
  })
  test("external-agent calls (/api/external-agent/v1/*) need no session", () => {
    // Meta's agent authenticates with the issued bearer token, not a cookie.
    expect(isPublicRoute("/api/external-agent/v1/store")).toBe(true)
    expect(isPublicRoute("/api/external-agent/v1/products/1")).toBe(true)
  })

  test("/.well-known exposes OAuth discovery without opening /well-known", () => {
    expect(isPublicRoute("/.well-known/oauth-authorization-server")).toBe(true)
    expect(isPublicRoute("/well-known")).toBe(false)
  })

  test("/mcp is public so the MCP server can run its OAuth challenge", () => {
    expect(isPublicRoute("/mcp")).toBe(true)
    expect(isPublicRoute("/mcp/messages")).toBe(true)
    expect(isPublicRoute("/mcp-client")).toBe(false)
  })

  test("/go is public so a contact can tap a flow button without a session", () => {
    expect(isPublicRoute("/go/ws-1")).toBe(true)
    expect(isPublicRoute("/goals")).toBe(false)
  })

  test("signed media proxy route families are public", () => {
    expect(isPublicRoute("/media/attachment/signed-token")).toBe(true)
    expect(isPublicRoute("/media/avatar/signed-token")).toBe(true)
    expect(isPublicRoute("/media/destination-avatar/signed-token")).toBe(true)
    expect(isPublicRoute("/media/post-author-avatar/signed-token")).toBe(true)
    expect(isPublicRoute("/mediator")).toBe(false)
  })

  test("/bs is public so a bot simulator link opens without a session", () => {
    expect(isPublicRoute("/bs/ws-1/webchat-1")).toBe(true)
    expect(isPublicRoute("/bsx")).toBe(false)
  })

  test("/mini-apps is public so a Mini App link opens without a session", () => {
    expect(isPublicRoute("/mini-apps")).toBe(true)
    expect(isPublicRoute("/mini-appsx")).toBe(false)
    // The builder pages live under /space and stay private.
    expect(isPublicRoute("/space/1/mini-apps")).toBe(false)
  })

  test("/invitations is public because its code is the enrollment capability", () => {
    expect(isPublicRoute("/invitations/invite-code")).toBe(true)
    expect(isPublicRoute("/invitationsx/invite-code")).toBe(false)
  })

  test("/shop is public so a customer's shop link opens without a session", () => {
    expect(isPublicRoute("/shop/ws-1")).toBe(true)
    expect(isPublicRoute("/shop/ws-1/cart")).toBe(true)
    expect(isPublicRoute("/shopping")).toBe(false)
  })

  test("/legal is public so a visitor can read an agency's hosted pages, and neighbours stay private", () => {
    expect(isPublicRoute("/legal/terms")).toBe(true)
    expect(isPublicRoute("/legal/cookie-policy")).toBe(true)
    expect(isPublicRoute("/legalx/terms")).toBe(false)
    expect(isPublicRoute("/manage/legal")).toBe(false)
  })

  test("/store is public so visitors can browse the template store", () => {
    expect(isPublicRoute("/store")).toBe(true)
    expect(isPublicRoute("/store/")).toBe(true)
    // "/storage" is public on its own entry; "/stores" and "/storefront" are not.
    expect(isPublicRoute("/stores")).toBe(false)
    expect(isPublicRoute("/storefront")).toBe(false)
  })

  test("an authenticated app path is not public", () => {
    expect(isPublicRoute("/space/1/inbox")).toBe(false)
    expect(isPublicRoute("/channels/create")).toBe(false)
  })

  test("matching is by segment, so no entry opens a longer first segment", () => {
    // "/t" vs "/templates" is the case that already bit us; the same bare
    // `startsWith` would have opened "/rpcadmin" or "/storage-exports" the
    // day either route appeared.
    expect(isPublicRoute("/t/abc")).toBe(true)
    expect(isPublicRoute("/templates")).toBe(false)
    expect(isPublicRoute("/rpcadmin")).toBe(false)
    expect(isPublicRoute("/apikeys")).toBe(false)
    expect(isPublicRoute("/authorized-apps")).toBe(false)
  })

  test("/connect is public so an unauthenticated ConnectSession completion works (T8)", () => {
    expect(isPublicRoute("/connect")).toBe(true)
    expect(isPublicRoute("/connect/sess-abc123")).toBe(true)
  })

  test("only the account deletion page is public", () => {
    expect(isPublicRoute("/account/delete")).toBe(true)
    expect(isPublicRoute("/account")).toBe(false)
    expect(isPublicRoute("/account/settings")).toBe(false)
    expect(isPublicRoute("/account/deletex")).toBe(false)
  })

  test("/delete-account info page is public, siblings are not", () => {
    expect(isPublicRoute("/delete-account")).toBe(true)
    expect(isPublicRoute("/delete-accounts")).toBe(false)
  })
})
