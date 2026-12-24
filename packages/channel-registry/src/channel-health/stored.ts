import type {
  ChannelHealthItem,
  ChannelHealthReading,
} from "@chatbotx.io/business"
import { inboxStatuses } from "@chatbotx.io/database/partials"
import type { InboxModel } from "@chatbotx.io/database/types"
import type { IntegrationRow } from "../registry"
import {
  errorIfPresent,
  factIfPresent,
  invalidTokenItem,
  item,
  str,
} from "./items"

const toIso = (value: unknown): string | null => {
  if (value instanceof Date) {
    return value.toISOString()
  }
  const text = str(value)
  return text && !Number.isNaN(Date.parse(text))
    ? new Date(text).toISOString()
    : null
}

/** Rows every channel has: the inbox's connection and the last token error. */
const commonItems = (
  inbox: InboxModel,
  row: IntegrationRow | null,
): ChannelHealthItem[] => {
  const connected = inbox.status === inboxStatuses.enum.connected
  const tokenError = str(row?.tokenRefreshError)
  return [
    item(
      "connection",
      inbox.status,
      connected ? "ok" : "error",
      inbox.disconnectReason ?? null,
    ),
    ...(tokenError ? [invalidTokenItem(tokenError)] : []),
    item("connectedAt", inbox.createdAt.toISOString()),
  ]
}

/** Channel-specific columns worth showing when nothing else can be read. */
const storedChannelItems = (row: IntegrationRow): ChannelHealthItem[] => [
  ...factIfPresent("phoneNumber", str(row.phoneNumber)),
  ...factIfPresent("provider", str(row.provider)),
  // Why a personal-account listener (Zalo, TikTok QR login) last stopped.
  ...errorIfPresent("accountStatus", str(row.lastError)),
  ...factIfPresent("lastPolledAt", toIso(row.lastPolledAt)),
  ...errorIfPresent("lastPollError", str(row.lastPollError)),
]

/** What the database alone says about an inbox. */
export const readStored = (
  inbox: InboxModel,
  row: IntegrationRow | null,
): ChannelHealthReading => ({
  source: "database",
  account: {
    name: inbox.name,
    externalId: inbox.sourceId || null,
    username: str(row?.username),
    avatarUrl: str(row?.avatar),
    profileUrl: null,
  },
  items: [...commonItems(inbox, row), ...(row ? storedChannelItems(row) : [])],
  error: null,
  syncName: null,
})
