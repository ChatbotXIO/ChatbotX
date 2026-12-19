/**
 * What counts as a "delete" for the MCP connector delete setting (D7).
 *
 * One definition shared by the API middleware (which refuses a delete made
 * with a Claude-profile OAuth token while the workspace setting is off) and
 * the public spec (`x-mcp.deleteOperation`, read by the MCP server catalog),
 * so the two cannot disagree. Pure and Edge-safe: no Node-only imports.
 */

/**
 * POST routes that delete data. HTTP method alone misses these, and
 * `inferHitlPolicy`'s `confirm_destructive` is too wide (it also covers
 * stop/cancel/archive/unsubscribe). Guarded by `public-spec-mcp.test.ts`,
 * which fails when a new POST path ending `delete`/`remove`/`purge`/`uninstall` is in
 * neither this list nor `POST_PATHS_THAT_ARE_NOT_DELETES`.
 */
export const POST_DELETE_PATHS: ReadonlySet<string> = new Set([
  "/v1/contacts/bulk/delete",
  "/v1/post-feeds/bulk-delete",
  "/v1/fb-comments/bulk-delete",
  "/v1/ig-comments/bulk-delete",
  "/v1/threads-comments/bulk-delete",
  "/v1/tiktok-comments/bulk-delete",
  "/v1/ig-stories/bulk-delete",
  "/v1/inbound-webhooks/bulk-delete",
  "/v1/mini-apps/bulk-delete",
  "/v1/minigames/bulk-delete",
  "/v1/polls/bulk-delete",
  "/v1/products/bulk-delete",
  "/v1/webhooks/bulk-delete",
  "/v1/posts/{id}/targets/{targetId}/remove",
  "/v1/template-installations/{id}/uninstall",
  "/v1/templates/{id}/installers/{installerId}/uninstall",
])

/**
 * POST routes whose path looks like a delete but only clear values or stop
 * work and keep the rows, so they are writes. Pinned so the guard test can
 * tell "reviewed, not a delete" from "forgotten".
 */
export const POST_PATHS_THAT_ARE_NOT_DELETES: ReadonlySet<string> = new Set([
  // Unlink a tag or a sequence subscription from contacts; no row is deleted.
  "/v1/contacts/bulk/tags/remove",
  "/v1/contacts/bulk/sequences/remove",
])

const TRAILING_SLASHES = /\/+$/u

export const isDeleteOperation = (
  method: string | undefined,
  path: string | undefined,
): boolean => {
  const upper = method?.toUpperCase()
  if (upper === "DELETE") {
    return true
  }
  return upper === "POST" && POST_DELETE_PATHS.has(path ?? "")
}

/**
 * True when an OAuth access-token audience is the Claude connector profile.
 * A white-label origin has its own `<origin>/mcp` resource (A5), so match the
 * path ending `/mcp/claude`, not one origin.
 */
export const isClaudeConnectorAudience = (
  audience: string | undefined,
): boolean => {
  if (!audience) {
    return false
  }
  let pathname: string
  try {
    pathname = new URL(audience).pathname
  } catch {
    return false
  }
  return pathname.replace(TRAILING_SLASHES, "").endsWith("/mcp/claude")
}
