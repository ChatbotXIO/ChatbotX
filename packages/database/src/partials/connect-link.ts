import { z } from "zod"

export const connectLinkStatuses = z.enum([
  "pending",
  "in_progress",
  "connected",
  "expired",
  "revoked",
])
export type ConnectLinkStatus = z.infer<typeof connectLinkStatuses>

export const connectLinkPurposes = z.enum(["connect", "reconnect"])
export type ConnectLinkPurpose = z.infer<typeof connectLinkPurposes>

/** Default and maximum lifetime of a durable connect link. */
export const CONNECT_LINK_DEFAULT_TTL_DAYS = 7
export const CONNECT_LINK_MAX_TTL_DAYS = 30

/**
 * Standing, multi-channel link (`ConnectLinkBundle`). Derived, never stored:
 * `turned_off` is irreversible, `expired` follows `expiresAt` (null = until
 * turned off).
 */
export const connectLinkBundleStatuses = z.enum([
  "active",
  "expired",
  "turned_off",
])
export type ConnectLinkBundleStatus = z.infer<typeof connectLinkBundleStatuses>

/** Longest accepted bundle name, after trimming. */
export const CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH = 80
/** Active (not turned off, not expired) standing links one workspace may have; finished ones do not count. */
export const CONNECT_LINK_BUNDLE_MAX_ACTIVE_PER_WORKSPACE = 100
/** Slots a bundle's visitors may occupy at once: children with a live session (or just created). */
export const CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS = 10
/**
 * A child with no session yet still holds a slot for this long: the time the
 * server needs to start its session. Past it, the child cannot be bound either.
 */
export const CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS = 2 * 60 * 1000
/** A child link only needs to outlive one OAuth round trip. */
export const CONNECT_LINK_BUNDLE_CHILD_TTL_MS = 60 * 60 * 1000
/** Max-age of the browser cookie that binds an OAuth round trip to the browser (set again on each start). */
export const CONNECT_LINK_COOKIE_MAX_AGE_SECONDS = 60 * 60
/** Margin for clock skew and request latency between the app's and the database's clocks. */
const CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SLACK_SECONDS = 10 * 60
/**
 * How long after an attempt is created its browser cookie can still match: a
 * released-but-claimable attempt may be bound again up to its expiry (child
 * TTL), and that start sets a fresh cookie (max-age). Bounds the nonce sweep of
 * "New link" and turn-off.
 */
export const CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS =
  CONNECT_LINK_BUNDLE_CHILD_TTL_MS / 1000 +
  CONNECT_LINK_COOKIE_MAX_AGE_SECONDS +
  CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SLACK_SECONDS
/** "Last opened" is written at most this often per bundle. */
export const CONNECT_LINK_BUNDLE_OPENED_THROTTLE_SECONDS = 60

/** AAD of `ConnectLinkBundle.tokenEncrypted`; shared by the service and the key-rotation script. */
export const connectLinkBundleTokenAad = (
  workspaceId: string,
  bundleId: string,
): string => `connect-link-bundle:${workspaceId}:${bundleId}`
