import {
  inboxRepository,
  isRenamableChannel,
} from "@chatbotx.io/database/repositories"
import type { InboxModel } from "@chatbotx.io/database/types"
import { distributedLock } from "@chatbotx.io/redis"
import { inboxService } from "../inbox/service"
import { getOrRevalidate } from "../swr-cache"
import {
  type ChannelHealth,
  type ChannelHealthReading,
  type ChannelHealthRequest,
  channelHealthItemKeys,
} from "./schema"

/** Reads one inbox's channel. Implemented per channel in `@chatbotx.io/channel-registry/channel-health`. */
export type ChannelHealthReader = (
  inbox: InboxModel,
) => Promise<ChannelHealthReading>

// A health panel is opened rarely and the channel APIs are rate limited:
// serve a read for 10 minutes, keep it an hour as the fallback while a
// background read refreshes it.
const STALE_AFTER_SECONDS = 10 * 60
const TTL_SECONDS = 60 * 60

// Covers one channel read (several provider calls) plus the rename.
const REFRESH_LOCK_SECONDS = 60

const cacheKey = (inboxId: string) => `channel-health:v2:${inboxId}`

const DISPLAY_ORDER = new Map(
  channelHealthItemKeys.options.map((key, index) => [key, index]),
)

/**
 * The response as callers see it: the contact total added (read on every
 * call, outside the cache — one primary-key lookup of a trigger-maintained
 * counter, so never 10 minutes stale) and every row in display order.
 */
const present = async (health: ChannelHealth): Promise<ChannelHealth> => {
  const totalContacts = await inboxRepository.findContactCount(health.inboxId)
  const items = [
    {
      key: "totalContacts" as const,
      status: null,
      value: String(totalContacts),
      detail: null,
    },
    ...health.items,
  ]
  return {
    ...health,
    items: items.toSorted(
      (a, b) =>
        (DISPLAY_ORDER.get(a.key) ?? 0) - (DISPLAY_ORDER.get(b.key) ?? 0),
    ),
  }
}

const toResource = (
  inbox: Pick<InboxModel, "id" | "channel">,
  { syncName: _syncName, ...reading }: ChannelHealthReading,
): ChannelHealth => ({
  inboxId: inbox.id,
  channel: inbox.channel,
  checkedAt: new Date().toISOString(),
  ...reading,
})

export class ChannelHealthService {
  /** The inbox's health, from cache when read in the last 10 minutes. */
  async get(
    input: ChannelHealthRequest & { read: ChannelHealthReader },
  ): Promise<ChannelHealth> {
    const inbox = await inboxService.findByIdOrFail({
      workspaceId: input.workspaceId,
      id: input.inboxId,
    })
    const health = await getOrRevalidate({
      key: cacheKey(inbox.id),
      ttlSeconds: TTL_SECONDS,
      staleAfterSeconds: STALE_AFTER_SECONDS,
      fetch: async () => toResource(inbox, await input.read(inbox)),
    })
    return await present(health)
  }

  /**
   * Reads the channel now (no cache), stores the account name it reports on
   * the inbox and its integration row, and caches the fresh read. Never
   * touches the stored token. One refresh per inbox at a time, so a slower
   * older read can never land over a newer name.
   */
  async refreshInfo(
    input: ChannelHealthRequest & { read: ChannelHealthReader },
  ): Promise<ChannelHealth> {
    return await distributedLock.runExclusive({
      key: `lock:channel-health-refresh:${input.inboxId}`,
      timeoutInSeconds: REFRESH_LOCK_SECONDS,
      fn: async () => {
        // Read under the lock, so the name compared below is the current one.
        const inbox = await inboxService.findByIdOrFail({
          workspaceId: input.workspaceId,
          id: input.inboxId,
        })
        const reading = await input.read(inbox)
        await this.storeSyncedName(inbox, reading.syncName)
        const health = toResource(inbox, reading)
        await getOrRevalidate({
          key: cacheKey(inbox.id),
          ttlSeconds: TTL_SECONDS,
          staleAfterSeconds: STALE_AFTER_SECONDS,
          forceRefresh: true,
          fetch: () => Promise.resolve(health),
        })
        return await present(health)
      },
    })
  }

  private async storeSyncedName(
    inbox: InboxModel,
    name: string | null,
  ): Promise<void> {
    if (!name || name === inbox.name || !isRenamableChannel(inbox.channel)) {
      return
    }
    await inboxRepository.renameWithIntegration({
      workspaceId: inbox.workspaceId,
      inboxId: inbox.id,
      channel: inbox.channel,
      name,
    })
  }
}

export const channelHealthService = new ChannelHealthService()
