/**
 * What clone and resend return when the audience filter uses fields the member
 * may not view. A stable discriminator, so the dialog shows its own translated
 * message instead of the server's English text.
 */
export type BroadcastRestrictedFilterOutcome = { outcome: "restrictedFilter" }

export const isBroadcastRestrictedFilterOutcome = (
  value: unknown,
): value is BroadcastRestrictedFilterOutcome =>
  typeof value === "object" &&
  value !== null &&
  (value as Partial<BroadcastRestrictedFilterOutcome>).outcome ===
    "restrictedFilter"
