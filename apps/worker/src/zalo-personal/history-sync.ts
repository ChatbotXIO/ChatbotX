import {
  buildContext,
  coexistService,
  inboxService,
} from "@chatbotx.io/business"
import type { CoexistSyncRunModel } from "@chatbotx.io/database/types"
import {
  fetchZaloPersonalContacts,
  toZaloPersonalIncomingMessage,
  type ZaloPersonalAuthValue,
  type ZaloPersonalMessagePayload,
} from "@chatbotx.io/integration-zalo-personal"
import type { ZaloHistoryPage } from "@chatbotx.io/integration-zalo-personal/runtime"
import { zaloPersonalAuthSchema } from "@chatbotx.io/integration-zalo-personal/schema"
import type { IncomingContact } from "@chatbotx.io/sdk"
import { channelTypes } from "@chatbotx.io/utils/channel"
import pLimit from "p-limit"
import {
  applyCoexistActivityUpdates,
  bulkImportContacts,
  bulkImportMessages,
  type CoexistActivityUpdate,
  createHistoricalIdFactory,
  type HistoricalIdFactory,
  type HistoricalMessage,
} from "../integration/handlers/coexist/bulk-historical-import"
import { logger } from "../lib/logger"

/**
 * Old message sync for a personal Zalo account (docs/zalo-personal.md, "Old
 * message sync"). Zalo hands old messages out only on the account's socket,
 * so the process that holds the listener drives the run: it asks for a page
 * (every chat mixed, newest first), writes it like the other coexist imports
 * (no flows, keywords, AI or notifications), and asks for the page before it,
 * until the page is empty, older than the window, or the page budget is spent.
 */

/** How far back a sync goes. */
export const ZALO_HISTORY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000
/** Pages one run asks for, at most: a ceiling on time and on Zalo's patience. */
export const ZALO_HISTORY_MAX_PAGES = 200
/** Pause between two requests, so the account does not look like a scraper. */
export const ZALO_HISTORY_PAGE_PAUSE_MS = 2000
/** Media copies at once while a page is written. */
const MEDIA_CONCURRENCY = 4

const CHANNEL = channelTypes.enum.zaloPersonal

export type ZaloHistoryTarget = {
  id: string
  workspaceId: string
}

export type ZaloHistorySource = {
  requestHistory: (lastId: string | null) => Promise<ZaloHistoryPage>
}

type PageResult = {
  importedContacts: number
  importedMessages: number
  skipped: number
  failed: number
  error?: string
}

type ImportScope = {
  workspaceId: string
  runId: string
  auth: ZaloPersonalAuthValue
  aiReadsSyncedHistory: boolean
  inbox: NonNullable<Awaited<ReturnType<typeof inboxService.find>>>
  ctx: Awaited<ReturnType<typeof buildContext<ZaloPersonalAuthValue>>>
  idFactory: HistoricalIdFactory
  cutoff: number
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown Zalo history error"

const groupByThread = (
  messages: ZaloPersonalMessagePayload[],
): Map<string, ZaloPersonalMessagePayload[]> => {
  const groups = new Map<string, ZaloPersonalMessagePayload[]>()
  for (const message of messages) {
    const group = groups.get(message.threadId) ?? []
    group.push(message)
    groups.set(message.threadId, group)
  }
  return groups
}

/**
 * The contact of each chat on the page. The profile read is best effort: a
 * failure falls back to the name the contact's own messages carry.
 */
const resolveContacts = async (
  scope: ImportScope,
  threads: Map<string, ZaloPersonalMessagePayload[]>,
): Promise<IncomingContact[]> => {
  let profiles = new Map<string, IncomingContact>()
  try {
    profiles = await fetchZaloPersonalContacts(scope.auth, [...threads.keys()])
  } catch (error) {
    logger.warn(
      { err: error, runId: scope.runId },
      "Reading Zalo profiles for the history sync failed; using message names",
    )
  }
  return [...threads.entries()].map(([threadId, messages]) => {
    const profile = profiles.get(threadId)
    if (profile?.firstName) {
      return profile
    }
    const senderName = messages.find(
      (message) => !message.fromSelf && message.senderName,
    )?.senderName
    return {
      ...profile,
      sourceId: threadId,
      ...(senderName ? { firstName: senderName } : {}),
    }
  })
}

const toHistoricalMessages = async (
  scope: ImportScope,
  messages: ZaloPersonalMessagePayload[],
): Promise<HistoricalMessage[]> => {
  const limit = pLimit(MEDIA_CONCURRENCY)
  return await Promise.all(
    messages.map((payload) =>
      limit(async () => ({
        ...(await toZaloPersonalIncomingMessage(scope.ctx, payload)),
        createdAt: new Date(payload.ts as number),
      })),
    ),
  )
}

/** Writes one page: its contacts, then each chat's messages. */
export const importZaloHistoryPage = async (
  scope: ImportScope,
  page: ZaloHistoryPage,
): Promise<PageResult> => {
  // A message with no time cannot be placed in the conversation.
  const dated = page.messages.filter(
    (message) => message.ts != null && message.ts >= scope.cutoff,
  )
  const result: PageResult = {
    importedContacts: 0,
    importedMessages: 0,
    skipped: page.messages.length - dated.length,
    failed: 0,
  }
  const threads = groupByThread(dated)
  if (threads.size === 0) {
    return result
  }

  const contacts = await bulkImportContacts({
    inbox: scope.inbox,
    workspaceId: scope.workspaceId,
    contacts: await resolveContacts(scope, threads),
  })
  result.importedContacts = contacts.importedContacts
  result.skipped += contacts.skippedContacts
  if (contacts.failureReason) {
    result.error = contacts.failureReason
  }

  const activity: CoexistActivityUpdate[] = []
  for (const [threadId, messages] of threads) {
    const link = contacts.contactInboxIds.get(threadId)
    if (!link) {
      result.skipped += messages.length
      continue
    }
    try {
      const imported = await bulkImportMessages({
        workspaceId: scope.workspaceId,
        runId: scope.runId,
        contactInboxId: link.contactInboxId,
        contactId: link.contactId,
        conversationId: link.conversationId,
        messages: await toHistoricalMessages(scope, messages),
        idFactory: scope.idFactory,
      })
      result.importedMessages += imported.importedMessages
      result.skipped += imported.skippedMessages
      const aiMarkerMessageId = scope.aiReadsSyncedHistory
        ? null
        : imported.newestMessageId
      if (imported.newestMessageAt !== null || aiMarkerMessageId !== null) {
        activity.push({
          contactInboxId: link.contactInboxId,
          contactId: link.contactId,
          conversationId: link.conversationId,
          newestMessageAt: imported.newestMessageAt,
          oldestMessageAt: imported.oldestMessageAt,
          newestIncomingMessageAt: imported.newestIncomingMessageAt,
          aiMarkerMessageId,
        })
      }
    } catch (error) {
      result.failed += 1
      result.error = errorText(error)
      logger.error(
        { err: error, runId: scope.runId, threadId },
        "Writing a Zalo chat's old messages failed",
      )
    }
  }
  await applyCoexistActivityUpdates(activity, {
    workspaceId: scope.workspaceId,
  })
  return result
}

const loadScope = async (
  target: ZaloHistoryTarget,
  run: CoexistSyncRunModel,
  now: number,
): Promise<ImportScope | null> => {
  const integration = await coexistService.findIntegrationForCoexist({
    workspaceId: target.workspaceId,
    integrationId: target.id,
    channel: CHANNEL,
  })
  if (integration?.channel !== CHANNEL || !integration.coexistEnabled) {
    return null
  }
  const inbox = await inboxService.find({ where: { id: integration.inboxId } })
  if (!inbox) {
    return null
  }
  const auth = zaloPersonalAuthSchema.parse(integration.auth)
  return {
    workspaceId: target.workspaceId,
    runId: run.id,
    auth,
    aiReadsSyncedHistory: integration.coexistAiReadsSyncedHistory,
    inbox,
    ctx: await buildContext<ZaloPersonalAuthValue>({
      workspaceId: target.workspaceId,
      integrationType: CHANNEL,
      integration: { ...integration, auth },
    }),
    idFactory: createHistoricalIdFactory(),
    cutoff: now - ZALO_HISTORY_WINDOW_MS,
  }
}

type RunTotals = {
  pageNumber: number
  importedContacts: number
  importedMessages: number
  skipped: number
  failed: number
}

/** Ends the run from its totals: some failures make it `partial`, only failures `failed`. */
const finishRun = async (
  runId: string,
  totals: RunTotals,
  expect: { status: "running"; claimToken: string | null },
  error: string | undefined,
): Promise<void> => {
  if (totals.failed > 0 && totals.importedMessages + totals.skipped > 0) {
    await coexistService.markPartial({ runId, currentError: error, expect })
    return
  }
  if (totals.failed > 0) {
    await coexistService.markFailed({
      runId,
      currentError: error ?? "Zalo history sync failed",
      expect,
    })
    return
  }
  await coexistService.markSucceeded({ runId, expect })
}

/**
 * Claims and drives one run to its end. Returns early (the run goes back to
 * `init`, its cursor kept) when the listener stops or Zalo stops answering:
 * the next process to hold the account resumes it.
 */
export const runZaloPersonalHistorySync = async (input: {
  runId: string
  target: ZaloHistoryTarget
  source: ZaloHistorySource
  /** False once this process no longer holds the account. */
  isHeld: () => boolean
  now?: () => number
  pause?: (ms: number) => Promise<void>
}): Promise<void> => {
  const now = input.now ?? Date.now
  const pause = input.pause ?? sleep
  const run = await coexistService.claimRunWithNewToken({ runId: input.runId })
  if (!run) {
    return
  }
  const expect = { status: "running" as const, claimToken: run.claimToken }
  const scope = await loadScope(input.target, run, now())
  if (!scope) {
    await coexistService.markFailed({
      runId: run.id,
      currentError: "Zalo personal account not found or old message sync off",
      expect,
    })
    return
  }

  const totals: RunTotals = {
    pageNumber: run.currentPageNumber ?? 0,
    importedContacts: run.importedContactCount ?? 0,
    importedMessages: run.importedMessageCount ?? 0,
    skipped: run.skippedCount ?? 0,
    failed: run.failedCount ?? 0,
  }
  let cursor = run.resumeCursor ?? null
  let lastError: string | undefined

  while (totals.pageNumber < ZALO_HISTORY_MAX_PAGES) {
    if (!input.isHeld()) {
      await coexistService.resetForRetry({
        runId: run.id,
        currentError: "The Zalo listener moved; resuming",
        expect,
      })
      return
    }
    let page: ZaloHistoryPage
    try {
      page = await input.source.requestHistory(cursor)
    } catch (error) {
      await coexistService.resetForRetry({
        runId: run.id,
        currentError: errorText(error),
        expect,
      })
      return
    }
    if (page.rawCount === 0 || !page.oldest) {
      break
    }

    const written = await importZaloHistoryPage(scope, page)
    totals.pageNumber += 1
    totals.importedContacts += written.importedContacts
    totals.importedMessages += written.importedMessages
    totals.skipped += written.skipped
    totals.failed += written.failed
    lastError = written.error ?? lastError

    const reachedEnd =
      page.oldest.msgId === cursor ||
      (page.oldest.ts !== null && page.oldest.ts < scope.cutoff)
    cursor = page.oldest.msgId
    const kept = await coexistService.updateProgress({
      runId: run.id,
      fields: {
        importedContactCount: totals.importedContacts,
        importedMessageCount: totals.importedMessages,
        skippedCount: totals.skipped,
        failedCount: totals.failed,
        currentPageNumber: totals.pageNumber,
        resumeCursor: cursor,
        ...(page.oldest.ts === null
          ? {}
          : { lastSyncedAt: new Date(page.oldest.ts) }),
        currentStep: `zalo page ${totals.pageNumber} processed`,
        currentError: lastError ?? null,
        lastHeartbeatAt: new Date(),
      },
      expect,
    })
    if (kept === 0) {
      // Turned off, or claimed by another process: its writes win.
      return
    }
    if (reachedEnd) {
      break
    }
    await pause(ZALO_HISTORY_PAGE_PAUSE_MS)
  }

  await finishRun(run.id, totals, expect, lastError)
}
