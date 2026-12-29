import type { AdsLeadSignalReason } from "@chatbotx.io/database/partials"

/**
 * What a failure of a signal means for its retries, by network and category.
 * - `temporary`: nothing is wrong with the signal itself (a limit, an outage, our own store);
 *   it is asked again with a growing wait until its time runs out, then it is `expired`, never
 *   `failed`. A rate limit is always temporary.
 * - `permanent`: a person has to fix something (reconnect, pick another action) and press Retry;
 *   it is never retried by itself.
 * - `skip`: nothing is to be sent for this signal at all.
 */
export type SignalFailureClass = "temporary" | "permanent" | "skip"

const GOOGLE: Readonly<Record<AdsLeadSignalReason, SignalFailureClass>> = {
  noClickId: "skip",
  tooOld: "skip",
  needsReconnect: "permanent",
  accountChanged: "permanent",
  actionUnavailable: "permanent",
  consentInvalid: "permanent",
  invalidValue: "permanent",
  rejected: "permanent",
  erased: "skip",
  testLead: "skip",
  paused: "temporary",
  waitingForBudget: "temporary",
  temporaryError: "temporary",
}

/**
 * Meta and TikTok send nothing yet, so their tables are empty on purpose: a failure there is a
 * bug, and the sender treats a category it has no row for as temporary (it never invents a
 * permanent failure from something it does not recognise).
 */
const NOT_BUILT: Readonly<
  Partial<Record<AdsLeadSignalReason, SignalFailureClass>>
> = {}

const FAILURE_CLASS_BY_NETWORK: Readonly<
  Record<string, Partial<Record<AdsLeadSignalReason, SignalFailureClass>>>
> = { google: GOOGLE, meta: NOT_BUILT, tiktok: NOT_BUILT }

export const classifySignalFailure = (
  network: string,
  reason: AdsLeadSignalReason,
): SignalFailureClass =>
  FAILURE_CLASS_BY_NETWORK[network]?.[reason] ?? "temporary"
