import { z } from "zod"

/** Where a write request stands: sent (or about to be), picked up by the recovery job, or answered. */
export const adsChangeRequestStates = ["sending", "recovering", "done"] as const
export type AdsChangeRequestState = (typeof adsChangeRequestStates)[number]

/** Who made a write request: a signed-in member, or an API token (public API, CLI, MCP). */
export const adsChangeActorKinds = ["member", "token"] as const
export type AdsChangeActorKind = (typeof adsChangeActorKinds)[number]

/**
 * What one object's change came to. `rejected`: nothing changed. `accepted`:
 * the network took it and applies it later (`effectiveAt`, `vendorTaskId`).
 * `applied`: a read-back equals the target. `unknown`: no proof either way (a
 * timeout, or a read that still shows the old value): never retried by us,
 * never called failed.
 */
export const adsChangeStates = [
  "rejected",
  "accepted",
  "applied",
  "unknown",
] as const
export const adsChangeStateSchema = z.enum(adsChangeStates)
export type AdsChangeState = z.infer<typeof adsChangeStateSchema>

/** Our history keeps the rows of a request this long (plan rule 14: 25 months). */
export const ADS_CHANGE_RETENTION_MONTHS = 25

/** The `code` of the row written just before a send: the change may or may not have been made until a later row replaces it. */
export const SEND_ATTEMPTED_CODE = "sendAttempted"
