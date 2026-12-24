import type {
  ChannelHealthReader,
  ChannelHealthReading,
} from "@chatbotx.io/business"
import type { InboxModel } from "@chatbotx.io/database/types"
import { ChannelError } from "@chatbotx.io/sdk"
import { INTEGRATION_AUTH_MISSING_CODE } from "../errors"
import { logger } from "../logger"
import {
  type IntegrationRow,
  integrationService,
  isInstagramViaFacebook,
} from "../registry"
import {
  invalidTokenItem,
  mergeAccount,
  mergeItems,
  redactItemDetails,
  toHealthError,
  unreadApiItems,
  validTokenItem,
} from "./items"
import { messagingReaders } from "./messaging-readers"
import { metaReaders } from "./meta-readers"
import { readStored } from "./stored"
import type { ChannelHealthContext, LiveReader } from "./types"

/**
 * Channels whose API can be read with the stored credential. Every other
 * channel (webchat, API, SMTP, SMS, voice, the personal QR-login accounts)
 * shows its stored data only.
 */
const LIVE_READERS: Partial<Record<string, LiveReader>> = {
  ...metaReaders,
  ...messagingReaders,
}

const liveReaderFor = (
  channel: string,
  row: IntegrationRow,
): LiveReader | undefined =>
  channel === "instagram" && isInstagramViaFacebook(row)
    ? LIVE_READERS.instagramFacebook
    : LIVE_READERS[channel]

const NO_INTEGRATION_CODES = new Set<string | number>([
  INTEGRATION_AUTH_MISSING_CODE,
  "unsupported_channel",
])

const findIntegrationRow = async (
  inbox: InboxModel,
): Promise<IntegrationRow | null> => {
  try {
    return await integrationService.getIntegrationFromContactInbox({
      channel: inbox.channel,
      inboxId: inbox.id,
    })
  } catch (error) {
    // No integration row (an omnichannel inbox, a half-deleted one): the
    // inbox's own columns are all there is to show. Anything else (the
    // database is down) propagates, so it is retried and never cached as
    // "stored data only".
    if (error instanceof ChannelError && NO_INTEGRATION_CODES.has(error.code)) {
      return null
    }
    throw error
  }
}

const readHealth = async (
  inbox: InboxModel,
  context: ChannelHealthContext,
): Promise<ChannelHealthReading> => {
  const row = await findIntegrationRow(inbox)
  const stored = readStored(inbox, row)
  const reader = row ? liveReaderFor(inbox.channel, row) : undefined
  if (!(row && reader)) {
    return stored
  }
  try {
    const live = await reader.read(row, context)
    // An authenticated read went through, so the token works — unless the
    // channel's own token check (Meta's debug_token) says otherwise.
    const items = mergeItems(stored.items, [validTokenItem()], live.items)
    return {
      source: "live",
      account: mergeAccount(stored.account, live.account),
      items: [...items, ...unreadApiItems(reader.apiItems, items)],
      error: null,
      syncName: live.syncName,
    }
  } catch (error) {
    const mapped = reader.mapError(error)
    const healthError = toHealthError(mapped)
    // The raw error can quote a credential-bearing URL: log the redacted form.
    logger.warn(
      {
        errorType: healthError.type,
        errorMessage: healthError.message,
        category: mapped.category,
        httpStatusCode: mapped.httpStatusCode,
        inboxId: inbox.id,
        channel: inbox.channel,
      },
      "Channel health live read failed",
    )
    const items =
      healthError.type === "authorization"
        ? mergeItems(stored.items, [invalidTokenItem(healthError.message)])
        : stored.items
    return {
      ...stored,
      source: "live",
      items: [...items, ...unreadApiItems(reader.apiItems, items)],
      error: healthError,
    }
  }
}

/**
 * Reads one inbox's channel health: its stored state, plus what the channel's
 * API reports when it can be read. A failed live read keeps the stored rows
 * and says why (`authorization`: reconnect; `api`: retry later).
 */
export const createChannelHealthReader =
  (context: ChannelHealthContext): ChannelHealthReader =>
  async (inbox) => {
    const health = await readHealth(inbox, context)
    return { ...health, items: redactItemDetails(health.items) }
  }

export type { ChannelHealthContext } from "./types"
