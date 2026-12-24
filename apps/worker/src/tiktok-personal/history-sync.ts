import {
  buildContext,
  coexistService,
  conversationService,
  inboxService,
} from "@chatbotx.io/business"
import type { CoexistSyncRunModel } from "@chatbotx.io/database/types"
import {
  encodeConversationRef,
  isTiktokPersonalSessionError,
  type TiktokPersonalAuthValue,
  type TiktokPersonalMessagePayload,
  toTiktokPersonalIncomingMessage,
} from "@chatbotx.io/integration-tiktok-personal"
import {
  fetchTiktokConversationHistory,
  fetchTiktokHistoryContacts,
  listTiktokHistoryConversations,
  type TiktokHistoryApi,
  type TiktokHistoryConversation,
} from "@chatbotx.io/integration-tiktok-personal/runtime"
import { tiktokPersonalAuthSchema } from "@chatbotx.io/integration-tiktok-personal/schema"
import { channelTypes } from "@chatbotx.io/utils/channel"
import pLimit from "p-limit"
import {
  applyCoexistActivityUpdates,
  bulkImportContacts,
  bulkImportMessages,
  createHistoricalIdFactory,
  type HistoricalIdFactory,
  type HistoricalMessage,
} from "../integration/handlers/coexist/bulk-historical-import"
import { logger } from "../lib/logger"

/**
 * Old message sync for a personal TikTok account (docs/tiktok-personal.md,
 * "Old message sync"). TikTok keeps DM history on its servers, so the run
 * pages TikTok Web's inbox calls through the account's own proxy: the 1:1
 * conversations of the window (at most {@link TIKTOK_HISTORY_MAX_CONVERSATIONS}),
 * then each one's messages back to the cutoff. Every page is written like the
 * other coexist imports (no flows, keywords, AI or notifications). The
 * account's listener drives it, one run per account at a time.
 */

/** How far back a sync goes. */
export const TIKTOK_HISTORY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000
/** Conversations one run imports, newest first. */
export const TIKTOK_HISTORY_MAX_CONVERSATIONS = 500
/** Claims of one run before it is given up. */
export const TIKTOK_HISTORY_MAX_ATTEMPTS = 3
/** Pause before every TikTok call, so the account never calls back to back. */
export const TIKTOK_HISTORY_PAUSE_MS = 1000
/** Conversations whose profiles are read (and contacts written) together. */
const CONVERSATIONS_PER_GROUP = 20
/** How often a running sync checks it still holds the account. */
const HOLD_CHECK_MS = 5000
/** Media copies at once while a page is written. */
const MEDIA_CONCURRENCY = 4

/** `currentStep` values the builder turns into a status line. */
export const TIKTOK_HISTORY_STEPS = {
  listing: "listing_conversations",
  receiving: "receiving_messages",
} as const

const CHANNEL = channelTypes.enum.tiktokPersonal

export type TiktokHistoryTarget = {
  id: string
  workspaceId: string
}

export type TiktokHistorySource = {
  /** A logged-in client of the account (`getTiktokApi` in production). */
  api: (auth: TiktokPersonalAuthValue) => Promise<TiktokHistoryApi>
  pauseMs?: number
}

type ImportScope = {
  workspaceId: string
  runId: string
  auth: TiktokPersonalAuthValue
  aiReadsSyncedHistory: boolean
  inbox: NonNullable<Awaited<ReturnType<typeof inboxService.find>>>
  ctx: Awaited<ReturnType<typeof buildContext<TiktokPersonalAuthValue>>>
  idFactory: HistoricalIdFactory
  cutoff: number
}

type ContactLink = {
  contactInboxId: string
  contactId: string
  conversationId: string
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

/** Writes progress; `false` when the run was turned off or taken over. */
type Progress = (
  fields: Parameters<typeof coexistService.updateProgress>[0]["fields"],
) => Promise<boolean>

type SyncState = {
  scope: ImportScope
  api: TiktokHistoryApi
  totals: RunTotals
  progress: Progress
  signal: AbortSignal
  pauseMs: number
  lastError?: string
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown TikTok history error"

const toHistoricalMessages = async (
  scope: ImportScope,
  payloads: TiktokPersonalMessagePayload[],
): Promise<HistoricalMessage[]> => {
  const limit = pLimit(MEDIA_CONCURRENCY)
  return await Promise.all(
    payloads.map((payload) =>
      limit(async () => ({
        ...(await toTiktokPersonalIncomingMessage(scope.ctx, payload)),
        createdAt: new Date(payload.createdAt as number),
      })),
    ),
  )
}

/** Writes one page of one conversation and adds it to the run's totals. */
export const importTiktokHistoryPage = async (
  state: SyncState,
  link: ContactLink,
  payloads: TiktokPersonalMessagePayload[],
): Promise<void> => {
  const { scope, totals } = state
  // A message with no time cannot be placed in the conversation.
  const dated = payloads.filter(
    (payload) => payload.createdAt != null && payload.createdAt >= scope.cutoff,
  )
  totals.skipped += payloads.length - dated.length
  if (dated.length === 0) {
    return
  }
  const imported = await bulkImportMessages({
    workspaceId: scope.workspaceId,
    runId: scope.runId,
    contactInboxId: link.contactInboxId,
    contactId: link.contactId,
    conversationId: link.conversationId,
    messages: await toHistoricalMessages(scope, dated),
    idFactory: scope.idFactory,
  })
  totals.importedMessages += imported.importedMessages
  totals.skipped += imported.skippedMessages
  const aiMarkerMessageId = scope.aiReadsSyncedHistory
    ? null
    : imported.newestMessageId
  if (
    imported.newestMessageAt !== null ||
    aiMarkerMessageId !== null ||
    imported.firstCustomerMessageAt !== null
  ) {
    await applyCoexistActivityUpdates(
      [
        {
          ...link,
          newestMessageAt: imported.newestMessageAt,
          oldestMessageAt: imported.oldestMessageAt,
          newestIncomingMessageAt: imported.newestIncomingMessageAt,
          aiMarkerMessageId,
          firstCustomerMessageAt: imported.firstCustomerMessageAt,
        },
      ],
      { workspaceId: scope.workspaceId },
    )
  }
}

/**
 * Creates (or finds) the contact of each conversation of the group, and
 * stores the conversation's TikTok ids on its DM so a reply can be sent.
 */
const linkContacts = async (
  state: SyncState,
  group: TiktokHistoryConversation[],
): Promise<Map<string, ContactLink>> => {
  const { scope, totals } = state
  const profiles = await fetchTiktokHistoryContacts({
    api: state.api,
    pauseMs: state.pauseMs,
    signal: state.signal,
    uids: group.map((conversation) => conversation.peerId),
  })
  if (profiles.failed > 0) {
    logger.warn(
      { runId: scope.runId, failed: profiles.failed },
      "Reading TikTok profiles for the history sync failed; using uids",
    )
  }
  const contacts = await bulkImportContacts({
    inbox: scope.inbox,
    workspaceId: scope.workspaceId,
    contacts: [...profiles.contacts.values()],
  })
  totals.importedContacts += contacts.importedContacts
  totals.skipped += contacts.skippedContacts
  if (contacts.failureReason) {
    state.lastError = contacts.failureReason
  }
  const links = new Map<string, ContactLink>()
  for (const conversation of group) {
    const link = contacts.contactInboxIds.get(conversation.peerId)
    if (!link) {
      continue
    }
    await conversationService.findOrCreate({
      workspaceId: scope.workspaceId,
      contactId: link.contactId,
      sourceId: null,
      channelConversationId: encodeConversationRef(conversation.ref),
    })
    links.set(conversation.peerId, link)
  }
  return links
}

/** Pages one conversation's messages and writes each page. */
const syncConversation = async (
  state: SyncState,
  conversation: TiktokHistoryConversation,
  link: ContactLink | undefined,
): Promise<void> => {
  if (!link) {
    state.totals.skipped += 1
    return
  }
  try {
    await fetchTiktokConversationHistory({
      api: state.api,
      pauseMs: state.pauseMs,
      signal: state.signal,
      ref: conversation.ref,
      ownUserId: state.scope.auth.tiktokUserId,
      cutoff: state.scope.cutoff,
      onPage: async (payloads) => {
        // One cheap guarded heartbeat before every write: a run turned off
        // or taken over (claim token changed) imports nothing more.
        if (!(await state.progress({}))) {
          throw new Error("TikTok history sync was turned off or taken over")
        }
        await importTiktokHistoryPage(state, link, payloads)
      },
    })
  } catch (error) {
    // Aborts and a dead session end the whole run; anything else costs this
    // one conversation only.
    if (state.signal.aborted || isTiktokPersonalSessionError(error)) {
      throw error
    }
    state.totals.failed += 1
    state.lastError = errorText(error)
    logger.error(
      {
        err: error,
        runId: state.scope.runId,
        conversationId: conversation.ref.conversationId,
      },
      "Writing a TikTok chat's old messages failed",
    )
  }
}

const saveCounters = (state: SyncState): Promise<boolean> =>
  state.progress({
    currentScan: state.totals.conversationsDone,
    importedContactCount: state.totals.importedContacts,
    importedMessageCount: state.totals.importedMessages,
    skippedCount: state.totals.skipped,
    failedCount: state.totals.failed,
    currentError: state.lastError ?? null,
  })

/** Every conversation, a group at a time; `false` once the run was turned off. */
const syncConversations = async (
  state: SyncState,
  conversations: TiktokHistoryConversation[],
): Promise<boolean> => {
  for (
    let index = 0;
    index < conversations.length;
    index += CONVERSATIONS_PER_GROUP
  ) {
    const group = conversations.slice(index, index + CONVERSATIONS_PER_GROUP)
    const links = await linkContacts(state, group)
    for (const conversation of group) {
      await syncConversation(
        state,
        conversation,
        links.get(conversation.peerId),
      )
      state.totals.conversationsDone += 1
      if (!(await saveCounters(state))) {
        return false
      }
    }
  }
  return true
}

const loadScope = async (
  target: TiktokHistoryTarget,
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
  const auth = tiktokPersonalAuthSchema.parse(integration.auth)
  return {
    workspaceId: target.workspaceId,
    runId: run.id,
    auth,
    aiReadsSyncedHistory: integration.coexistAiReadsSyncedHistory,
    inbox,
    ctx: await buildContext<TiktokPersonalAuthValue>({
      workspaceId: target.workspaceId,
      integrationType: CHANNEL,
      integration: { ...integration, auth },
    }),
    idFactory: createHistoricalIdFactory(),
    cutoff: now - TIKTOK_HISTORY_WINDOW_MS,
  }
}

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
      currentError: error ?? "TikTok history sync failed",
      expect,
    })
    return
  }
  await coexistService.markSucceeded({ runId, expect })
}

/**
 * Claims and drives one run to its end. Goes back to `init` (resumed by the
 * next process holding the account) when the listener moves or a call fails
 * on the way (proxy, network); ends `failed` when TikTok refuses the session
 * (a new QR scan is due) or the attempts are spent.
 */
export const runTiktokPersonalHistorySync = async (input: {
  runId: string
  target: TiktokHistoryTarget
  source: TiktokHistorySource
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
  if (attempts > TIKTOK_HISTORY_MAX_ATTEMPTS) {
    await coexistService.markFailed({
      runId: run.id,
      currentError: "TikTok history sync gave up after several attempts",
      expect,
    })
    return
  }
  const startedAt = now()
  const scope = await loadScope(input.target, run, startedAt)
  if (!scope) {
    await coexistService.markFailed({
      runId: run.id,
      currentError: "TikTok personal account not found or old message sync off",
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

  const totals: RunTotals = {
    conversations: 0,
    conversationsDone: 0,
    importedContacts: run.importedContactCount ?? 0,
    importedMessages: run.importedMessageCount ?? 0,
    skipped: run.skippedCount ?? 0,
    failed: run.failedCount ?? 0,
  }
  const pauseMs = input.source.pauseMs ?? TIKTOK_HISTORY_PAUSE_MS
  try {
    await progress({
      attempts,
      currentError: null,
      currentStep: TIKTOK_HISTORY_STEPS.listing,
    })
    const state: SyncState = {
      scope,
      api: await input.source.api(scope.auth),
      totals,
      progress,
      signal: abort.signal,
      pauseMs,
    }
    const listed = await listTiktokHistoryConversations({
      api: state.api,
      pauseMs,
      signal: abort.signal,
      ownUserId: scope.auth.tiktokUserId,
      cutoff: scope.cutoff,
      max: TIKTOK_HISTORY_MAX_CONVERSATIONS,
    })
    state.totals.conversations = listed.conversations.length
    state.totals.skipped += listed.skipped
    if (
      !(await progress({
        totalScan: state.totals.conversations,
        currentScan: 0,
        skippedCount: state.totals.skipped,
        currentStep: TIKTOK_HISTORY_STEPS.receiving,
      }))
    ) {
      return
    }
    const finished = await syncConversations(state, listed.conversations)
    if (finished && !turnedOff) {
      await finishRun(run.id, state.totals, expect, state.lastError)
    }
  } catch (error) {
    if (turnedOff) {
      return
    }
    if (!lostHold && isTiktokPersonalSessionError(error)) {
      await coexistService.markFailed({
        runId: run.id,
        currentError: "session_expired",
        expect,
      })
      return
    }
    logger.warn(
      { err: error, runId: run.id },
      "TikTok history sync stopped; it will be resumed",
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
