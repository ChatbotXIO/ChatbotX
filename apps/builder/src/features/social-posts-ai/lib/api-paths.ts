/**
 * Cancelling an AI media job only stops work (and deletes what it made), so it
 * stays possible in a trial-expired workspace (invariant 14). The gate keys on
 * the path, so both routes are listed in `authorize-workspace-access.ts`.
 */
export const AI_MEDIA_CANCEL_TOKEN_PATH = "/v1/posts/ai/media/{id}/cancel"
export const AI_MEDIA_CANCEL_POST_PATH =
  "/workspaces/{workspaceId}/social-posts/ai/media/{id}/cancel"

/**
 * Checking a draft reads rules and the workspace's own destinations (no model
 * call, nothing saved): a read that takes a body, so it stays possible in a
 * trial-expired workspace and for a `read_only` token. The gate keys on the
 * path, so both routes are listed in `authorize-workspace-access.ts`.
 */
export const AI_REVIEW_TOKEN_PATH = "/v1/posts/ai/review"
export const AI_REVIEW_POST_PATH =
  "/workspaces/{workspaceId}/social-posts/ai/review"
