import {
  buildContext,
  coexistService,
  inboxService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  type ContactInfoDiscoveryState,
  type DiscoveryRow,
  initialDiscoveryState,
  readDiscoveryPage,
} from "@chatbotx.io/business/contact-info-discovery"
import type { CoexistSyncRunModel } from "@chatbotx.io/database/types"
import {
  fetchZaloPersonalContacts,
  toZaloPersonalIncomingMessage,
  type ZaloPersonalAuthValue,
  type ZaloPersonalMessagePayload,
} from "@chatbotx.io/integration-zalo-personal"
import {
  PHONE_SYNC_CONVERSATIONS_PER_REQUEST,
  type PhoneConversation,
  type PhoneSyncClient,
  PhoneSyncError,
  type PhoneSyncStatus,
} from "@chatbotx.io/integration-zalo-personal/runtime"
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
 * message sync"). Zalo keeps 1:1 history on the phone, not on its servers, so
 * the run does what Zalo Web's "Đồng bộ tin nhắn" does: over the account's
 * socket (so the process holding the listener drives it) it asks the phone
 * for its chat list, the user taps "Đồng bộ ngay" on the phone, then it asks
 * for those chats' messages in groups. Every batch is written like the other
 * coexist imports (no flows, keywords, AI or notifications).
 */

/** How far back a sync goes. */
export const ZALO_HISTORY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000
/** Claims of one run before it is given up (each one asks the phone again). */
export const ZALO_HISTORY_MAX_ATTEMPTS = 3
/** How often a running sync checks it still holds the account. */
const HOLD_CHECK_MS = 5000

/** `currentStep` values the builder turns into a status line. */
export const ZALO_HISTORY_STEPS = {
  requested: "phone_requested",
  waitingConfirm: "phone_waiting_confirm",
  receiving: "phone_receiving",
} as const
/** Media copies at once while a page is written. */
const MEDIA_CONCURRENCY = 4

const CHANNEL = channelTypes.enum.zaloPersonal

export type ZaloHistoryTarget = {
  id: string
  workspaceId: string
}

export type ZaloHistorySource = { phoneSync: PhoneSyncClient }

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
  /** The workspace's target country: reads a local phone number. */
  defaultCountry: string | null
  /** Discovery state per chat, kept across the batches one chat arrives in. */
  discovery: Map<string, ContactInfoDiscoveryState>
}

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
      ...(senderName ? { firstName: senderName, displayName: senderName } : {}),
    }
  })
}

/** Newest first, a stable order for messages that share a time: the larger id is newer. */
const compareNewestFirst = (
  left: ZaloPersonalMessagePayload,
  right: ZaloPersonalMessagePayload,
): number => {
  const byTime = (right.ts ?? 0) - (left.ts ?? 0)
  if (byTime !== 0) {
    return byTime
  }
  if (left.msgId.length !== right.msgId.length) {
    return right.msgId.length - left.msgId.length
  }
  return right.msgId < left.msgId ? -1 : Number(right.msgId > left.msgId)
}

/**
 * A chat's batch as the discovery policy reads it: newest first, plain text
 * only, and only what the contact wrote (`!fromSelf`; the threads are 1:1).
 */
const toDiscoveryRows = (
  messages: ZaloPersonalMessagePayload[],
): DiscoveryRow[] =>
  [...messages].sort(compareNewestFirst).map((message) => ({
    createdAt: message.ts == null ? null : new Date(message.ts),
    text: typeof message.content === "string" ? message.content : null,
    fromCustomer: !message.fromSelf,
    hasContent: message.content != null,
  }))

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

/** Writes one batch: its contacts, then each chat's messages. */
export const importZaloHistoryMessages = async (
  scope: ImportScope,
  messages: ZaloPersonalMessagePayload[],
): Promise<PageResult> => {
  // A message with no time cannot be placed in the conversation.
  const dated = messages.filter(
    (message) => message.ts != null && message.ts >= scope.cutoff,
  )
  const result: PageResult = {
    importedContacts: 0,
    importedMessages: 0,
    skipped: messages.length - dated.length,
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
      const read = readDiscoveryPage({
        state: scope.discovery.get(threadId) ?? initialDiscoveryState(),
        rows: toDiscoveryRows(messages),
        cutoff: new Date(scope.cutoff),
        gaps: { phoneNumber: true, email: true },
        defaultCountry: scope.defaultCountry,
      })
      const imported = await bulkImportMessages({
        workspaceId: scope.workspaceId,
        runId: scope.runId,
        contactInboxId: link.contactInboxId,
        contactId: link.contactId,
        conversationId: link.conversationId,
        messages: await toHistoricalMessages(scope, messages),
        contactEnrichment: read.newlyFound,
        idFactory: scope.idFactory,
      })
      // The state moves on only once the batch was written.
      scope.discovery.set(threadId, read.state)
      result.importedMessages += imported.importedMessages
      result.skipped += imported.skippedMessages
      const aiMarkerMessageId = scope.aiReadsSyncedHistory
        ? null
        : imported.newestMessageId
      if (
        imported.newestMessageAt !== null ||
        aiMarkerMessageId !== null ||
        imported.firstCustomerMessageAt !== null
      ) {
        activity.push({
          contactInboxId: link.contactInboxId,
          contactId: link.contactId,
          conversationId: link.conversationId,
          newestMessageAt: imported.newestMessageAt,
          oldestMessageAt: imported.oldestMessageAt,
          newestIncomingMessageAt: imported.newestIncomingMessageAt,
          aiMarkerMessageId,
          firstCustomerMessageAt: imported.firstCustomerMessageAt,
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
  const workspace = await workspaceService.find({
    where: { id: target.workspaceId },
  })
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
    defaultCountry: workspace?.targetCountry ?? null,
    discovery: new Map(),
  }
}

type RunTotals = {
  conversations: number
  conversationsDone: number
  importedContacts: number
  importedMessages: number
  skipped: number
  failed: number
}

type RunExpect = { status: "running"; claimToken: string | null }

/** Ends the run from its totals: some failures make it `partial`, only failures `failed`. */
const finishRun = async (
  runId: string,
  totals: RunTotals,
  expect: RunExpect,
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

const STEP_BY_STATUS: Record<PhoneSyncStatus, string> = {
  requested: ZALO_HISTORY_STEPS.requested,
  waiting_confirm: ZALO_HISTORY_STEPS.waitingConfirm,
  confirmed: ZALO_HISTORY_STEPS.receiving,
  receiving: ZALO_HISTORY_STEPS.receiving,
}

/** A phone answer that asking again will not change. */
const isFinalPhoneFailure = (error: unknown): error is PhoneSyncError =>
  error instanceof PhoneSyncError &&
  error.reason !== "aborted" &&
  error.reason !== "request_failed" &&
  error.reason !== "local_error"

/** Writes progress; `false` when the run was turned off or taken over. */
type Progress = (
  fields: Parameters<typeof coexistService.updateProgress>[0]["fields"],
) => Promise<boolean>

const syncConversations = async (input: {
  scope: ImportScope
  phoneSync: PhoneSyncClient
  conversations: PhoneConversation[]
  totals: RunTotals
  progress: Progress
  onStatus: (status: PhoneSyncStatus) => void
  signal: AbortSignal
  now: number
}): Promise<string | undefined> => {
  let lastError: string | undefined
  const { totals } = input
  for (
    let index = 0;
    index < input.conversations.length;
    index += PHONE_SYNC_CONVERSATIONS_PER_REQUEST
  ) {
    const group = input.conversations.slice(
      index,
      index + PHONE_SYNC_CONVERSATIONS_PER_REQUEST,
    )
    await input.phoneSync.fetchMessages({
      conversations: group,
      fromTs: input.scope.cutoff,
      toTs: input.now,
      onStatus: input.onStatus,
      signal: input.signal,
      onMessages: async (messages) => {
        const written = await importZaloHistoryMessages(input.scope, messages)
        totals.importedContacts += written.importedContacts
        totals.importedMessages += written.importedMessages
        totals.skipped += written.skipped
        totals.failed += written.failed
        lastError = written.error ?? lastError
        await input.progress({
          importedContactCount: totals.importedContacts,
          importedMessageCount: totals.importedMessages,
          skippedCount: totals.skipped,
          failedCount: totals.failed,
          currentError: lastError ?? null,
        })
      },
    })
    totals.conversationsDone += group.length
    const kept = await input.progress({ currentScan: totals.conversationsDone })
    if (!kept) {
      return lastError
    }
  }
  return lastError
}

/**
 * Claims and drives one run to its end. Goes back to `init` (resumed by the
 * next process holding the account) when the listener moves; ends `failed`
 * when the phone refuses, never answers, or the attempts are spent.
 */
export const runZaloPersonalHistorySync = async (input: {
  runId: string
  target: ZaloHistoryTarget
  source: ZaloHistorySource
  /** False once this process no longer holds the account. */
  isHeld: () => boolean
  now?: () => number
}): Promise<void> => {
  const now = input.now ?? Date.now
  const run = await coexistService.claimRunWithNewToken({ runId: input.runId })
  if (!run) {
    return
  }
  const expect: RunExpect = { status: "running", claimToken: run.claimToken }
  const attempts = (run.attempts ?? 0) + 1
  if (attempts > ZALO_HISTORY_MAX_ATTEMPTS) {
    await coexistService.markFailed({
      runId: run.id,
      currentError: "Zalo history sync gave up after several attempts",
      expect,
    })
    return
  }
  const startedAt = now()
  const scope = await loadScope(input.target, run, startedAt)
  if (!scope) {
    await coexistService.markFailed({
      runId: run.id,
      currentError: "Zalo personal account not found or old message sync off",
      expect,
    })
    return
  }

  const abort = new AbortController()
  let turnedOff = false
  const progress: Progress = async (fields) => {
    const kept = await coexistService.updateProgress({
      runId: run.id,
      fields: { ...fields, lastHeartbeatAt: new Date() },
      expect,
    })
    if (kept === 0) {
      turnedOff = true
      abort.abort()
    }
    return kept > 0
  }
  // A listener move (deploy, restart, lost lease) is not a failed attempt.
  let lostHold = false
  const holdCheck = setInterval(() => {
    if (!input.isHeld()) {
      lostHold = true
      abort.abort()
    }
  }, HOLD_CHECK_MS)
  let lastStep: string | null = null
  const onStatus = (status: PhoneSyncStatus) => {
    const step = STEP_BY_STATUS[status]
    if (step === lastStep) {
      return
    }
    lastStep = step
    progress({ currentStep: step }).catch((error: unknown) => {
      logger.warn({ err: error, runId: run.id }, "Saving Zalo sync step failed")
    })
  }

  const totals: RunTotals = {
    conversations: 0,
    conversationsDone: 0,
    importedContacts: run.importedContactCount ?? 0,
    importedMessages: run.importedMessageCount ?? 0,
    skipped: run.skippedCount ?? 0,
    failed: run.failedCount ?? 0,
  }
  try {
    await progress({ attempts, currentError: null })
    const listed = await input.source.phoneSync.listConversations({
      fromTs: scope.cutoff,
      toTs: startedAt,
      onStatus,
      signal: abort.signal,
    })
    totals.conversations = listed.conversations.length
    totals.skipped += listed.unresolved
    if (
      !(await progress({
        totalScan: totals.conversations,
        currentScan: 0,
        skippedCount: totals.skipped,
      }))
    ) {
      return
    }
    const lastError = await syncConversations({
      scope,
      phoneSync: input.source.phoneSync,
      conversations: listed.conversations,
      totals,
      progress,
      onStatus,
      signal: abort.signal,
      now: startedAt,
    })
    if (!turnedOff) {
      await finishRun(run.id, totals, expect, lastError)
    }
  } catch (error) {
    if (turnedOff) {
      return
    }
    if (isFinalPhoneFailure(error)) {
      await coexistService.markFailed({
        runId: run.id,
        currentError: `phone:${error.reason}`,
        expect,
      })
      return
    }
    logger.warn(
      { err: error, runId: run.id },
      "Zalo history sync stopped; it will be resumed",
    )
    await coexistService.resetForRetry({
      runId: run.id,
      currentError: errorText(error),
      ...(lostHold ? { fields: { attempts: run.attempts ?? 0 } } : {}),
      expect,
    })
  } finally {
    clearInterval(holdCheck)
  }
}
