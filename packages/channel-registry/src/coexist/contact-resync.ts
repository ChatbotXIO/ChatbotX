import {
  type ChannelContactImportLink,
  coexistService,
  contactInboxService,
  contactService,
  conversationService,
  messageService,
  queueMessageCreatedEvent,
  workspaceService,
} from "@chatbotx.io/business"
import {
  applyCoexistActivityUpdates,
  type CoexistActivityUpdate,
  createHistoricalIdFactory,
} from "@chatbotx.io/business/coexist/historical-message-import"
import { initialDiscoveryState } from "@chatbotx.io/business/contact-info-discovery"
import {
  ChatbotXException,
  conflictException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import type { CoexistIntegrationRow } from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  IntegrationInstagramModel,
} from "@chatbotx.io/database/types"
import { listConversations as listMessengerConversations } from "@chatbotx.io/integration-messenger/apis/sync"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { ChannelError, SdkException } from "@chatbotx.io/sdk"
import {
  isMessageResyncChannel,
  type MessageResyncChannel,
} from "@chatbotx.io/utils/channel"
import { INTEGRATION_AUTH_MISSING_CODE } from "../errors"
import { isRetryable } from "../http-retry"
import { logger } from "../logger"
import { integrationService } from "../registry"
import {
  buildInstagramCoexistContext,
  instagramCoexistAdapter,
} from "./instagram-adapter"
import {
  buildInstagramFacebookCoexistContext,
  instagramFacebookCoexistAdapter,
} from "./instagram-facebook-adapter"
import { importInstagramMessagePage } from "./instagram-message-import"
import {
  emptyTally,
  importMessengerConversation,
} from "./messenger-conversation-import"
import { messengerAuthSchema } from "./messenger-helpers"
import type { PullCoexistAdapter } from "./pull-adapter"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How deep one sync reads a contact's thread. `history` (the inbox button and
 * the public API) is the coexist window, and an inbox synced less than
 * `cooldownSeconds` ago is answered at once with nothing imported. `recent`
 * (the automatic read-back of an ad's own replies) reads the newest page only:
 * those replies are seconds old, and it runs after every customer message.
 */
const RESYNC_DEPTH = {
  history: {
    windowMs: 90 * DAY_MS,
    maxPages: Number.POSITIVE_INFINITY,
    cooldownSeconds: 60,
  },
  recent: { windowMs: DAY_MS, maxPages: 1, cooldownSeconds: 0 },
} satisfies Record<
  string,
  { windowMs: number; maxPages: number; cooldownSeconds: number }
>

export type ResyncDepth = keyof typeof RESYNC_DEPTH

/** Messages announced to open inboxes after a sync, up to its newest stored one. */
const ANNOUNCED_MESSAGES = 20

/**
 * The coexist importers keep the newest messages of a thread even past the
 * window; a later page with nothing kept means the window is behind us.
 */
const ALWAYS_KEPT_NEWEST_MESSAGES = 100

/** Upper bound of one inline sync; the lock is released when it ends. */
const RESYNC_LOCK_SECONDS = 120

/** The refusal a sync gets while another sync of the inbox is running. */
export const MESSAGE_SYNC_IN_PROGRESS_CODE = "messageSyncInProgress"

/** Names both the import run and the per-inbox lock of one sync. */
const resyncKey = (contactInboxId: string): string =>
  `inbox-resync:${contactInboxId}`

const resyncCooldownKey = (contactInboxId: string): string =>
  `inbox-resync:cooldown:${contactInboxId}`

/** Best-effort: a Redis error counts as "not cooling down". */
const isResyncCoolingDown = async (
  contactInboxId: string,
): Promise<boolean> => {
  try {
    return await distributedStore.exists(resyncCooldownKey(contactInboxId))
  } catch (err) {
    logger.warn({ err, contactInboxId }, "[inboxResync] Cooldown check failed")
    return false
  }
}

/** Best-effort: the sync is done whether or not the marker is written. */
const startResyncCooldown = async (
  contactInboxId: string,
  seconds: number,
): Promise<void> => {
  try {
    await distributedStore.setNumber(
      resyncCooldownKey(contactInboxId),
      Date.now(),
      seconds,
    )
  } catch (err) {
    logger.warn({ err, contactInboxId }, "[inboxResync] Cooldown write failed")
  }
}

export type ConversationMessageResyncResult = {
  /** Messages that were missing and are now stored. */
  importedMessages: number
}

/**
 * What one contact inbox's sync has written so far. Filled page by page, so a
 * failure on a later page still settles the activity of the pages before it.
 */
type ResyncProgress = {
  importedMessages: number
  activities: CoexistActivityUpdate[]
}

/** The newest time among the messages a sync stored, if any. */
const newestStoredAt = (activities: CoexistActivityUpdate[]): Date | null =>
  activities.reduce<Date | null>(
    (newest, { newestMessageAt }) =>
      newestMessageAt && (!newest || newestMessageAt > newest)
        ? newestMessageAt
        : newest,
    null,
  )

type ResyncInput = {
  workspaceId: string
  runId: string
  link: ChannelContactImportLink
  /** The contact's channel id (PSID / IGSID). */
  sourceId: string
  cutoff: Date
  /** Most Graph pages of the thread read. */
  maxPages: number
  defaultCountry: string | null
  progress: ResyncProgress
}

type ResyncHandler = (
  integration: CoexistIntegrationRow,
  input: ResyncInput,
) => Promise<void>

// Inline, user-triggered: one contact's thread under a per-inbox lock, so
// there is no shared Graph budget to pace.
const noThrottle = (): void => undefined
const noPause = (): Promise<void> => Promise.resolve()

const resyncMessenger: ResyncHandler = async (integration, input) => {
  if (integration.channel !== "messenger") {
    return
  }
  const parsedAuth = messengerAuthSchema.safeParse(integration.auth)
  if (!parsedAuth.success) {
    throw new ChatbotXException("Messenger auth invalid: reconnect the page")
  }
  const accessToken = parsedAuth.data.tokens.accessToken
  const version = parsedAuth.data.metadata?.version
  const { pageId } = integration
  const threads = await listMessengerConversations({
    pageId,
    accessToken,
    version,
    userId: input.sourceId,
  })
  const conversationId = threads.data[0]?.id
  if (!conversationId) {
    return
  }
  // The importer adds every written page to the tally it was handed.
  const tally = emptyTally()
  try {
    await importMessengerConversation({
      workspaceId: input.workspaceId,
      runId: input.runId,
      inboxId: integration.inboxId,
      conversationId,
      link: input.link,
      cutoff: input.cutoff,
      ceiling: null,
      pageId,
      accessToken,
      version,
      defaultCountry: input.defaultCountry,
      // Recovered messages are real conversation: the AI keeps reading them.
      aiReadsSyncedHistory: true,
      maxPages: input.maxPages,
      applyBucThrottle: noThrottle,
      respectPause: noPause,
      idFactory: createHistoricalIdFactory(),
      tally,
    })
  } finally {
    input.progress.importedMessages += tally.importedMessages
    if (tally.activity) {
      input.progress.activities.push(tally.activity)
    }
  }
}

/** EPOCH as the cutoff: only an empty message (no text, no media) is dropped. */
const EPOCH = new Date(0)

/** Whether the page holds a message with content, whatever its age. */
const hasStorableMessage = <Ctx, Conv, Msg>(
  adapter: PullCoexistAdapter<Ctx, Conv, Msg>,
  context: Ctx,
  messages: Msg[],
): boolean =>
  messages.some(
    (message) =>
      adapter.toHistoricalMessage({
        context,
        message,
        cutoff: EPOCH,
        totalMessagesSeen: 0,
      }) !== null,
  )

type InstagramIntegration = Extract<
  CoexistIntegrationRow,
  { channel: "instagram" }
>

/** Finds the contact's Instagram thread and writes it page by page, until the window is behind us. */
const resyncInstagramThread = async <Ctx, Msg>(
  buildContext: (props: {
    workspaceId: string
    integration: InstagramIntegration
  }) => Promise<Ctx>,
  adapter: PullCoexistAdapter<Ctx, { id: string }, Msg>,
  integration: InstagramIntegration,
  input: ResyncInput,
): Promise<void> => {
  const context = await buildContext({
    workspaceId: input.workspaceId,
    integration,
  })
  const threads = await adapter.listConversations({
    context,
    userId: input.sourceId,
  })
  const conversationId = threads.conversations[0]?.id
  if (!conversationId) {
    return
  }
  const idFactory = createHistoricalIdFactory()
  let cursor: string | undefined
  let totalSeen = 0
  let pagesRead = 0
  let discovery = initialDiscoveryState()
  do {
    const page = await adapter.fetchConversationMessages({
      context,
      conversationId,
      cursor,
    })
    const written = await importInstagramMessagePage({
      adapter,
      context,
      aiReadsSyncedHistory: true,
      workspaceId: input.workspaceId,
      runId: input.runId,
      link: input.link,
      pages: [page.messages],
      peerId: input.sourceId,
      discovery,
      defaultCountry: input.defaultCountry,
      cutoff: input.cutoff,
      totalSeen,
      idFactory,
    })
    discovery = written.discovery
    totalSeen += written.messagesRead
    input.progress.importedMessages += written.importedMessages
    if (written.activity) {
      input.progress.activities.push(written.activity)
    }
    if (
      totalSeen > ALWAYS_KEPT_NEWEST_MESSAGES &&
      written.importedMessages + written.skippedMessages === 0 &&
      hasStorableMessage(adapter, context, page.messages)
    ) {
      // A real message was dropped for its age: the window is behind us.
      return
    }
    cursor = page.after
    pagesRead += 1
  } while (cursor && pagesRead < input.maxPages)
}

// Same provider split as the coexist pull (`instagramCoexistProvidersByType`):
// only the context builder and the adapter differ.
const instagramResyncByType = {
  instagram: (integration: InstagramIntegration, input: ResyncInput) =>
    resyncInstagramThread(
      buildInstagramCoexistContext,
      instagramCoexistAdapter,
      integration,
      input,
    ),
  facebook: (integration: InstagramIntegration, input: ResyncInput) =>
    resyncInstagramThread(
      buildInstagramFacebookCoexistContext,
      instagramFacebookCoexistAdapter,
      integration,
      input,
    ),
} satisfies Record<
  IntegrationInstagramModel["type"],
  (integration: InstagramIntegration, input: ResyncInput) => Promise<void>
>

const resyncInstagram: ResyncHandler = async (integration, input) => {
  if (integration.channel !== "instagram") {
    return
  }
  await instagramResyncByType[integration.type](integration, input)
}

/** How each channel's history is read back. */
const resyncByChannel = {
  messenger: resyncMessenger,
  instagram: resyncInstagram,
} satisfies Record<MessageResyncChannel, ResyncHandler>

type ResyncContactInbox = ContactInboxModel & { channel: MessageResyncChannel }

/**
 * A Graph refusal (expired token, missing permission) as a 400 with Meta's
 * message. A rate limit, 5xx or transport failure stays itself: it is worth a
 * retry, not a refusal.
 */
const toResyncError = (error: unknown, contactInboxId: string): unknown => {
  if (!(error instanceof SdkException) || isRetryable(error)) {
    return error
  }
  logger.warn(
    { err: error, contactInboxId },
    "[inboxResync] Graph refused the history read",
  )
  return new ChatbotXException(
    error.message || "Could not read the messages from the channel",
  )
}

/**
 * The contact inbox's channel integration, or null when its channel is no
 * longer connected (the page was disconnected or moved to another inbox).
 */
const findResyncIntegration = async (
  workspaceId: string,
  contactInbox: ResyncContactInbox,
): Promise<CoexistIntegrationRow | null> => {
  try {
    const integrationRow =
      await integrationService.getIntegrationFromContactInbox(contactInbox)
    return await coexistService.findIntegrationForCoexist({
      workspaceId,
      integrationId: integrationRow.id,
      channel: contactInbox.channel,
    })
  } catch (error) {
    if (
      error instanceof ChannelError &&
      error.code === INTEGRATION_AUTH_MISSING_CODE
    ) {
      return null
    }
    throw error
  }
}

const resyncContactInbox = async (props: {
  workspaceId: string
  conversationId: string
  contactInbox: ResyncContactInbox
  integration: CoexistIntegrationRow
  depth: ResyncDepth
  defaultCountry: string | null
  /** Filled as pages are written, so the caller sees them after a failure. */
  progress: ResyncProgress
}): Promise<void> => {
  const { workspaceId, contactInbox, integration, progress } = props
  if (!contactInbox.sourceId) {
    return
  }
  const depth = RESYNC_DEPTH[props.depth]
  try {
    await resyncByChannel[contactInbox.channel](integration, {
      workspaceId,
      runId: resyncKey(contactInbox.id),
      link: {
        contactInboxId: contactInbox.id,
        contactId: contactInbox.contactId,
        conversationId: props.conversationId,
      },
      sourceId: contactInbox.sourceId,
      cutoff: new Date(Date.now() - depth.windowMs),
      maxPages: depth.maxPages,
      defaultCountry: props.defaultCountry,
      progress,
    })
  } catch (error) {
    throw toResyncError(error, contactInbox.id)
  } finally {
    await applyCoexistActivityUpdates(progress.activities, { workspaceId })
  }
}

/** One sync of a contact inbox at a time: a second caller is refused, not queued. */
const withResyncLock = async <T>(
  contactInboxId: string,
  fn: () => Promise<T>,
): Promise<T> => {
  const key = resyncKey(contactInboxId)
  try {
    return await distributedLock.runExclusive({
      key,
      timeoutInSeconds: RESYNC_LOCK_SECONDS,
      retryTimeoutInSeconds: 0,
      fn,
    })
  } catch (error) {
    if (isLockAcquisitionError(error, key)) {
      throw conflictException(
        "The messages of this conversation are already syncing",
        MESSAGE_SYNC_IN_PROGRESS_CODE,
      )
    }
    throw error
  }
}

/**
 * The inbox "sync messages" operation: reads a conversation's Messenger and
 * Instagram threads back from Graph and stores what the server missed, inline,
 * with the coexist importers (`importMessengerConversation`,
 * `importInstagramMessagePage`). Like coexist, a phone number or email found
 * in the messages is saved only when the contact has none yet, and the import
 * runs no automation. Idempotent: an already stored message is skipped.
 *
 * `contactInboxId` limits the sync to one of the contact's inboxes; omitted,
 * every Messenger/Instagram inbox of the contact is synced. Callers resolve and
 * authorize the conversation themselves.
 */
export async function resyncConversationMessages(props: {
  workspaceId: string
  conversation: { id: string; contactId: string }
  contactInboxId?: string
  depth: ResyncDepth
}): Promise<ConversationMessageResyncResult> {
  const { workspaceId, conversation, contactInboxId, depth } = props
  const contactInboxes = await contactInboxService.listByContactId({
    workspaceId,
    contactId: conversation.contactId,
  })
  const requested = contactInboxId
    ? contactInboxes.filter(
        (contactInbox) => contactInbox.id === contactInboxId,
      )
    : contactInboxes
  if (requested.length === 0) {
    throw notFoundException("Contact inbox not found for this conversation")
  }
  const targets = requested.filter(
    (contactInbox): contactInbox is ResyncContactInbox =>
      isMessageResyncChannel(contactInbox.channel),
  )
  if (targets.length === 0) {
    throw new ChatbotXException(
      "Only Messenger and Instagram conversations can sync their messages",
    )
  }

  const { cooldownSeconds } = RESYNC_DEPTH[depth]
  const coolingDown = cooldownSeconds
    ? await Promise.all(
        targets.map((contactInbox) => isResyncCoolingDown(contactInbox.id)),
      )
    : []
  const due = targets.filter((_, index) => !coolingDown[index])
  if (due.length === 0) {
    return { importedMessages: 0 }
  }

  const workspace = await workspaceService.find({ where: { id: workspaceId } })
  const runs: ResyncProgress[] = []
  const importedSoFar = (): number =>
    runs.reduce((total, run) => total + run.importedMessages, 0)
  try {
    for (const contactInbox of due) {
      const integration = await findResyncIntegration(workspaceId, contactInbox)
      if (!integration) {
        continue
      }
      const progress: ResyncProgress = { importedMessages: 0, activities: [] }
      runs.push(progress)
      await withResyncLock(contactInbox.id, () =>
        resyncContactInbox({
          workspaceId,
          conversationId: conversation.id,
          contactInbox,
          integration,
          depth,
          defaultCountry: workspace?.targetCountry ?? null,
          progress,
        }),
      )
      if (cooldownSeconds) {
        await startResyncCooldown(contactInbox.id, cooldownSeconds)
      }
    }
    if (runs.length === 0) {
      throw notFoundException(
        "The channel of this conversation is no longer connected",
      )
    }
  } finally {
    // The importers fill phone/email straight in the repository.
    await contactService.invalidateCachedContact(conversation.contactId)
    // A later page or inbox may fail: what was stored before it still shows.
    const newestAt = newestStoredAt(runs.flatMap((run) => run.activities))
    if (importedSoFar() > 0 && newestAt) {
      await announceStoredMessages({
        workspaceId,
        conversationId: conversation.id,
        newestAt,
      })
    }
  }
  return { importedMessages: importedSoFar() }
}

/**
 * The importer writes rows without the live path's realtime events, so an open
 * conversation would not show them. Announces the messages up to the newest
 * stored one: one the client already has is ignored there (by id), a new one
 * lands in time order. Best-effort: the messages are stored whatever happens.
 */
const announceStoredMessages = async (props: {
  workspaceId: string
  conversationId: string
  newestAt: Date
}): Promise<void> => {
  try {
    const conversation = await conversationService.findBy({
      where: { id: props.conversationId, workspaceId: props.workspaceId },
    })
    if (!conversation) {
      return
    }
    const list = (cursor?: { createdAt: Date; id: string }) =>
      messageService.listForConversation({
        workspaceId: props.workspaceId,
        conversationId: props.conversationId,
        cursor,
        limit: ANNOUNCED_MESSAGES,
      })
    const [stored, latest] = await Promise.all([
      // Strictly before the cursor: one millisecond past the newest stored.
      list({ createdAt: new Date(props.newestAt.getTime() + 1), id: "" }),
      list(),
    ])
    // Announced once each, oldest first: the client's preview takes the last
    // one announced, so a gap filled days back must still end on the latest.
    const announced = [
      ...new Map(
        [...stored.data, ...latest.data].map((message) => [
          message.id,
          message,
        ]),
      ).values(),
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    for (const message of announced) {
      await queueMessageCreatedEvent(props.workspaceId, message, conversation)
    }
  } catch (err) {
    logger.warn(
      { err, conversationId: props.conversationId },
      "[inboxResync] Could not announce the synced messages",
    )
  }
}
