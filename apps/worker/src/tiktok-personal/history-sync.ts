import {
  buildContext,
  coexistService,
  contactService,
  conversationService,
  inboxService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  CONTACT_INFO_DISCOVERY,
  type ContactInfoGaps,
  type DiscoveryRow,
  initialDiscoveryState,
  readDiscoveryPage,
} from "@chatbotx.io/business/contact-info-discovery"
import type { ExtractedContactInfo } from "@chatbotx.io/business/extract-contact"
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
  type TiktokHistoryPage,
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
/**
 * Extra `getMessages` calls one run spends reading past the window for a phone
 * or email. The discovery policy limits each chat that still lacks one to
 * {@link CONTACT_INFO_DISCOVERY.pagesPastWindow} pages past the window; this
 * run-wide cap is sized from that limit (listed chats times pages per chat, at
 * most ~83 minutes at the 1 s pause) and is a safety bound, not its exact worst
 * case: a chat can need up to ~2 more pages before its 100 newest rows are seen
 * (a page holds 50 messages), so it can spend a little more than the limit.
 * The cap is spent first-come in chat order (newest first), so when it runs out
 * the oldest chats can be cut short.
 */
export const TIKTOK_HISTORY_MAX_DISCOVERY_CALLS =
  TIKTOK_HISTORY_MAX_CONVERSATIONS * CONTACT_INFO_DISCOVERY.pagesPastWindow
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
  /** The workspace's target country: reads a local phone number. */
  defaultCountry: string | null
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
  /** Past-window `getMessages` calls spent so far, against the run-wide cap. */
  discoveryCalls: number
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

const hasFound = (found: ExtractedContactInfo): boolean =>
  Boolean(found.phoneNumber || found.email)

/** A message as the discovery policy reads it: only the peer's own words count. */
const toDiscoveryRow = (
  payload: TiktokPersonalMessagePayload,
): DiscoveryRow => ({
  createdAt: payload.createdAt == null ? null : new Date(payload.createdAt),
  text: payload.messageKind === "text" ? (payload.text ?? null) : null,
  fromCustomer: !payload.fromSelf,
  hasContent: true,
})

/**
 * Writes one page of one conversation and adds it to the run's totals. A page
 * with nothing to store but a newly found phone or email is still written (no
 * messages, the enrichment only).
 */
export const importTiktokHistoryPage = async (
  state: SyncState,
  link: ContactLink,
  payloads: TiktokPersonalMessagePayload[],
  newlyFound: ExtractedContactInfo = {},
): Promise<void> => {
  const { scope, totals } = state
  // A message with no time cannot be placed in the conversation.
  const dated = payloads.filter(
    (payload) => payload.createdAt != null && payload.createdAt >= scope.cutoff,
  )
  totals.skipped += payloads.length - dated.length
  if (dated.length === 0 && !hasFound(newlyFound)) {
    return
  }
  const imported = await bulkImportMessages({
    workspaceId: scope.workspaceId,
    runId: scope.runId,
    contactInboxId: link.contactInboxId,
    contactId: link.contactId,
    conversationId: link.conversationId,
    messages: await toHistoricalMessages(scope, dated),
    contactEnrichment: newlyFound,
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

/**
 * Pages one conversation's messages and writes each page. A chat still missing
 * a phone or email (`gaps`) is also read past the window, as far as the
 * discovery policy and the run's cap allow; a failed read there ends only that
 * discovery.
 */
const syncConversation = async (
  state: SyncState,
  conversation: TiktokHistoryConversation,
  link: ContactLink | undefined,
  gaps: ContactInfoGaps | undefined,
): Promise<void> => {
  if (!link) {
    state.totals.skipped += 1
    return
  }
  const { scope } = state
  let discovery = initialDiscoveryState()
  let wantsMore = Boolean(gaps)
  let pastCutoffReached = false
  let writeFailed = false
  try {
    await fetchTiktokConversationHistory({
      api: state.api,
      pauseMs: state.pauseMs,
      signal: state.signal,
      ref: conversation.ref,
      ownUserId: scope.auth.tiktokUserId,
      cutoff: scope.cutoff,
      onPage: async (page: TiktokHistoryPage) => {
        pastCutoffReached ||= page.pastCutoff
        const read = gaps
          ? readDiscoveryPage({
              state: discovery,
              rows: [...page.payloads, ...page.older].map(toDiscoveryRow),
              cutoff: new Date(scope.cutoff),
              gaps,
              defaultCountry: scope.defaultCountry,
            })
          : null
        const newlyFound = read?.newlyFound ?? {}
        if (page.payloads.length > 0 || hasFound(newlyFound)) {
          try {
            // One cheap guarded heartbeat before every write: a run turned off
            // or taken over (claim token changed) imports nothing more.
            if (!(await state.progress({}))) {
              throw new Error(
                "TikTok history sync was turned off or taken over",
              )
            }
            await importTiktokHistoryPage(
              state,
              link,
              page.payloads,
              newlyFound,
            )
          } catch (error) {
            writeFailed = true
            throw error
          }
        }
        // The state moves on only once the page was written.
        if (read) {
          discovery = read.state
          wantsMore = read.wantsMore
        }
      },
      continuePastCutoff: () => {
        if (!(gaps && wantsMore)) {
          return false
        }
        if (state.discoveryCalls >= TIKTOK_HISTORY_MAX_DISCOVERY_CALLS) {
          return false
        }
        state.discoveryCalls += 1
        return true
      },
    })
  } catch (error) {
    // Aborts and a dead session end the whole run; anything else costs this
    // one conversation only.
    if (state.signal.aborted || isTiktokPersonalSessionError(error)) {
      throw error
    }
    if (pastCutoffReached && !writeFailed) {
      // Every message since the cutoff is already written: only the extra
      // look for a phone or email failed.
      logger.warn(
        {
          err: error,
          runId: scope.runId,
          conversationId: conversation.ref.conversationId,
        },
        "Reading a TikTok chat past the window failed; its import is complete",
      )
      return
    }
    state.totals.failed += 1
    state.lastError = errorText(error)
    logger.error(
      {
        err: error,
        runId: scope.runId,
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
    // One lookup for the whole group: which chats still lack a phone or email.
    const gapsByContactInbox = await contactService.findEnrichableContactInfo({
      workspaceId: state.scope.workspaceId,
      inboxId: state.scope.inbox.id,
      contactInboxIds: [...links.values()].map((link) => link.contactInboxId),
    })
    for (const conversation of group) {
      const link = links.get(conversation.peerId)
      await syncConversation(
        state,
        conversation,
        link,
        link && gapsByContactInbox.get(link.contactInboxId),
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
  const workspace = await workspaceService.find({
    where: { id: target.workspaceId },
  })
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
    defaultCountry: workspace?.targetCountry ?? null,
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
      discoveryCalls: 0,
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
