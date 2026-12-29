import type { NetworkChange, NetworkChangeKind } from "./schema"

/**
 * Hints, never merges: a network event is linked to our own change rows that
 * MAY be the same change (same network, account, level and object, same kind,
 * made within minutes). Both records stay listed; the event stays
 * `origin: unknown`. A match proves nothing about authorship (another person
 * or API client can change the same object in the same minutes), so it is
 * only offered as `possibleRelatedChangeIds`.
 */
/** What a hint needs of one of our own change rows (a stored row, never a person's name). */
export type OwnChangeForHint = {
  id: string
  createdAt: Date
  network: string
  adAccountKey: string | null
  level: string
  objectKey: string
  field: string
  state: string
  code: string | null
}

const KIND_OF_OWN_FIELD: Readonly<Record<string, NetworkChangeKind>> = {
  status: "status",
  name: "name",
  budget: "budget",
  dailyBudget: "budget",
  lifetimeBudget: "budget",
  spendCap: "budget",
  startTime: "schedule",
  endTime: "schedule",
  bidAmount: "bid",
}

/** A send's own clock and the network's differ by a little; the send itself takes seconds. */
export const RELATED_BEFORE_MS = 60_000
export const RELATED_AFTER_MS = 5 * 60_000

/** We did not send anything for these rows (`alreadyAtTarget`) or cannot say it was our send (`unattributed`). */
const NOT_OUR_SEND_CODES: ReadonlySet<string> = new Set([
  "alreadyAtTarget",
  "unattributed",
])

/** A person in the network's own screen is never an API change; Meta names no way of working. */
const mayBeApiChange = (event: NetworkChange): boolean =>
  event.network === "meta" || event.tool.kind === "api"

const NON_DIGITS = /\D/g

/** `act_101`, `101` and Google's `123-456-7890` compared as the same account only when they are. */
const accountDigitsOf = (account: string | null): string | null =>
  account === null ? null : account.replaceAll(NON_DIGITS, "")

export function relatedChangeIdsOf(
  event: NetworkChange,
  own: readonly OwnChangeForHint[],
): string[] {
  if (!mayBeApiChange(event) || event.objectId === null) {
    return []
  }
  const eventMs = Date.parse(event.occurredAt)
  return own
    .filter((change) => {
      const kind = KIND_OF_OWN_FIELD[change.field]
      const delta = eventMs - change.createdAt.getTime()
      return (
        kind !== undefined &&
        event.kinds.includes(kind) &&
        change.state !== "rejected" &&
        !(change.code && NOT_OUR_SEND_CODES.has(change.code)) &&
        change.network === event.network &&
        accountDigitsOf(change.adAccountKey) ===
          accountDigitsOf(event.adAccountId) &&
        change.level === event.level &&
        change.objectKey === event.objectId &&
        delta >= -RELATED_BEFORE_MS &&
        delta <= RELATED_AFTER_MS
      )
    })
    .map((change) => change.id)
}
