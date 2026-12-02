/**
 * Read-only probe of what Zalo answers to "old messages" requests, to set the
 * old message sync's limits (docs/zalo-personal.md, "Old message sync").
 *
 * Usage (a TEST account, on staging):
 *   pnpm --filter worker probe:zalo-history <zaloUserId> [maxPages]
 *
 * Zalo allows one socket per account, so stop the account's listener first
 * (`ZALO_PERSONAL_LISTENER_ENABLED=false` on the workers, or disconnect the
 * channel): this script opens its own and would kick the worker's out, and
 * the worker would then kick this one.
 *
 * Writes nothing. Per page it prints how many messages Zalo returned, how many
 * are 1:1, the time span, the message types, and the cursor for the next page;
 * then whether paging moved back at all. Exit code 1 on failure.
 */
import { pathToFileURL } from "node:url"
import { integrationZaloPersonalService } from "@chatbotx.io/business"
import type { ZaloPersonalAuthValue } from "@chatbotx.io/integration-zalo-personal"
import { startZaloListener } from "@chatbotx.io/integration-zalo-personal/runtime"
import { logger } from "../src/lib/logger"

const LOG_PREFIX = "[zaloHistoryProbe]"
const CONNECT_TIMEOUT_MS = 30_000
const PAGE_PAUSE_MS = 2000

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

const iso = (ts: number | null | undefined) =>
  ts ? new Date(ts).toISOString() : null

export async function probeZaloHistory(
  zaloUserId: string,
  maxPages: number,
): Promise<void> {
  const row = await integrationZaloPersonalService.findByZaloUserId(zaloUserId)
  if (!row) {
    throw new Error(`No Zalo personal account with Zalo user id ${zaloUserId}`)
  }

  let onConnected: () => void = () => undefined
  const connected = new Promise<void>((resolve) => {
    onConnected = resolve
  })
  const handle = await startZaloListener(row.auth as ZaloPersonalAuthValue, {
    onMessage: () => undefined,
    onConnected: () => onConnected(),
    onEnd: (reason, code) =>
      logger.warn({ reason, code }, `${LOG_PREFIX} socket ended`),
  })
  try {
    await Promise.race([
      connected,
      sleep(CONNECT_TIMEOUT_MS).then(() => {
        throw new Error("The Zalo socket did not connect")
      }),
    ])

    let cursor: string | null = null
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      const page = await handle.requestHistory(cursor)
      const times = page.messages
        .map((message) => message.ts)
        .filter((ts): ts is number => typeof ts === "number")
      const types: Record<string, number> = {}
      for (const message of page.messages) {
        types[message.msgType] = (types[message.msgType] ?? 0) + 1
      }
      logger.info(
        {
          pageNumber,
          requestedWith: cursor,
          returned: page.rawCount,
          kept1to1: page.messages.length,
          chats: new Set(page.messages.map((message) => message.threadId)).size,
          newest: iso(times.length > 0 ? Math.max(...times) : null),
          oldest: iso(page.oldest?.ts),
          nextCursor: page.oldest?.msgId ?? null,
          types,
        },
        `${LOG_PREFIX} page`,
      )
      if (page.rawCount === 0 || !page.oldest) {
        logger.info(`${LOG_PREFIX} Zalo returned an empty page: the end`)
        return
      }
      if (page.oldest.msgId === cursor) {
        logger.info(`${LOG_PREFIX} the same page again: paging does not move`)
        return
      }
      cursor = page.oldest.msgId
      await sleep(PAGE_PAUSE_MS)
    }
    logger.info(`${LOG_PREFIX} stopped at ${maxPages} pages`)
  } finally {
    handle.stop()
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isEntrypoint) {
  const [zaloUserId, maxPagesArg] = process.argv.slice(2)
  if (!zaloUserId) {
    logger.error(`${LOG_PREFIX} usage: <zaloUserId> [maxPages]`)
    process.exit(1)
  }
  probeZaloHistory(zaloUserId, Number(maxPagesArg ?? 20) || 20)
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      logger.error({ err: error }, `${LOG_PREFIX} failed`)
      process.exit(1)
    })
}
