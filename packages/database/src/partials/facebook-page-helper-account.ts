/**
 * A Facebook helper account ("nick phụ"): another Facebook user with a role on
 * a connected page, whose page token answers comments instead of the page
 * admin's token. See `docs/comment-automation.md` → "Helper accounts".
 *
 * - `active`  — picked for sends.
 * - `cooling` — Facebook rate-limited or temporarily blocked it; skipped until
 *   `cooldownUntil`, then picked again.
 * - `revoked` — the token was refused (expired, password changed, checkpoint);
 *   it is never picked again until reconnected.
 * - `error`   — the user lost its role or permissions on the page; reconnect
 *   after fixing the role.
 */
export const facebookPageHelperAccountStatuses = [
  "active",
  "cooling",
  "revoked",
  "error",
] as const
export type FacebookPageHelperAccountStatus =
  (typeof facebookPageHelperAccountStatuses)[number]

/** Most helper accounts one page may hold. */
export const FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT = 50

/** How long a rate-limited helper account rests before it is picked again. */
export const FACEBOOK_PAGE_HELPER_COOLDOWN_MS = 30 * 60 * 1000

/** How long a helper invite link can be used: one day. */
export const FACEBOOK_PAGE_HELPER_INVITE_TTL_MS = 24 * 60 * 60 * 1000
