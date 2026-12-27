/**
 * The intent ledger of multi-step ad creation (Stage 5 PR 1a). A request owns
 * an ordered list of steps, one per vendor object to make; each step row exists
 * BEFORE its send and carries the marker the vendor object is named with.
 */

/**
 * `queued` and `running` are worked by the `ads-create` worker; `needsAttention`
 * waits for a person; `done` is complete; `stopped` was cleaned up by a person
 * and is never worked again.
 */
export const adsCreateRequestStates = [
  "queued",
  "running",
  "needsAttention",
  "done",
  "stopped",
] as const
export type AdsCreateRequestState = (typeof adsCreateRequestStates)[number]

/**
 * Where one vendor object stands. Forward only except `refused` -> `intent`
 * (a new attempt) and `failed` -> `intent` (a person resumed it).
 * - `intent`: the row exists, nothing was sent.
 * - `sent`: the send is about to happen or is in flight: the object MAY exist.
 * - `created`: the vendor answered with an id.
 * - `adopted`: no answer was saved; the object was found by its marker.
 * - `refused`: the vendor definitely refused (nothing was created) and a retry is allowed.
 * - `failed`: refused for good; a person must resume it.
 * - `unknown`: no proof either way (timeout, lost answer, empty read). NEVER re-sent.
 * - `ambiguous`: several objects carry the marker. NEVER re-sent; shown to a person.
 * - `removed`: cleaned up.
 */
export const adsCreateStepStates = [
  "intent",
  "sent",
  "created",
  "adopted",
  "refused",
  "failed",
  "unknown",
  "ambiguous",
  "removed",
] as const
export type AdsCreateStepState = (typeof adsCreateStepStates)[number]

/** A step in one of these holds a vendor object. */
export const adsCreateStepHoldsObject = (state: AdsCreateStepState): boolean =>
  state === "created" || state === "adopted"

/** `reused`: the vendor returned an object that already existed; cleanup never deletes it. */
export const adsCreateOwnerships = ["createdHere", "reused"] as const
export type AdsCreateOwnership = (typeof adsCreateOwnerships)[number]

/** One resource a step made or reused (a one-step atomic create makes several). */
export type AdsCreateResource = {
  kind: string
  vendorId: string
  parentVendorId: string | null
  ownership: AdsCreateOwnership
}

/** Which resource of a step holds the money: the campaign, the ad set, or a separate budget resource (Google). */
export const adsBudgetKinds = ["campaign", "adSet", "budget"] as const
export type AdsBudgetKind = (typeof adsBudgetKinds)[number]

export const adsSpendCommitmentSources = ["create", "activation"] as const
export type AdsSpendCommitmentSource =
  (typeof adsSpendCommitmentSources)[number]

/** `reserved`: a create declared the budget; `counted`: it was turned on (or an activation took it); `released`: it no longer counts. */
export const adsSpendCommitmentStates = [
  "reserved",
  "counted",
  "released",
] as const
export type AdsSpendCommitmentState = (typeof adsSpendCommitmentStates)[number]

export const adsCreateActorKinds = ["member", "token"] as const
