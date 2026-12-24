import type { InboxContactCount } from "@chatbotx.io/business"

/** Contact total per inbox id; an inbox missing from it has none. */
export type InboxContactCounts = Readonly<Record<string, number>>

export function toInboxContactCounts(
  rows: readonly InboxContactCount[],
): InboxContactCounts {
  return Object.fromEntries(rows.map((row) => [row.inboxId, row.totalContacts]))
}
