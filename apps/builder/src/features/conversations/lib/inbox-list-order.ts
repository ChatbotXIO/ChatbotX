import type { InboxListOrder } from "@chatbotx.io/database/partials"

/** The two sort keys of a listed row; `id` breaks ties exactly as the list query does. */
export type InboxSortableRow = {
  id: string
  lastActivityAt: Date | string | null
  contactRepliedAt: Date | string | null
}

const toMillis = (value: Date | string | null): number | null =>
  value === null ? null : new Date(value).getTime()

/** Ids are bigints as strings: a longer one is larger, equal lengths compare as text. */
const compareIds = (left: string, right: string): number => {
  if (left.length !== right.length) {
    return left.length - right.length
  }
  if (left === right) {
    return 0
  }
  return left < right ? -1 : 1
}

/**
 * One comparator per list order, matching `inboxListOrderStrategies` on the
 * server: `recentActivity` = newest activity first, rows without activity
 * last; `waitingLongest` = the customer whose latest message has waited
 * longest first. Both end on `id`, so equal keys sort the same everywhere.
 */
const comparators: Record<
  InboxListOrder,
  (left: InboxSortableRow, right: InboxSortableRow) => number
> = {
  recentActivity: (left, right) => {
    const leftAt = toMillis(left.lastActivityAt)
    const rightAt = toMillis(right.lastActivityAt)
    if (leftAt === rightAt) {
      return compareIds(right.id, left.id)
    }
    if (leftAt === null) {
      return 1
    }
    if (rightAt === null) {
      return -1
    }
    return rightAt - leftAt
  },
  waitingLongest: (left, right) => {
    const leftAt = toMillis(left.contactRepliedAt) ?? Number.MAX_SAFE_INTEGER
    const rightAt = toMillis(right.contactRepliedAt) ?? Number.MAX_SAFE_INTEGER
    return leftAt === rightAt ? compareIds(left.id, right.id) : leftAt - rightAt
  },
}

export const compareInboxRows = (
  order: InboxListOrder,
): ((left: InboxSortableRow, right: InboxSortableRow) => number) =>
  comparators[order]
