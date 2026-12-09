import {
  type ChannelType,
  type ConversationBotCategory,
  type ConversationStatus,
  RECENT_PARTICIPANT_LIMIT,
} from "@chatbotx.io/database/partials"
import type { MessageTranslationUpdatedData } from "@chatbotx.io/realtime-protocol"
import { resolveMessagingWindowOpenedAt } from "@chatbotx.io/sdk"
import { createStore } from "zustand/vanilla"
import type { ContactFilterRequest } from "@/features/contact-filter/schema"
import type { GetContactResponse } from "@/features/contacts/schema/query"
import { mergeParticipantReply } from "@/features/conversations/lib/merge-participant-reply"
import {
  type PostDetails,
  supportsPostDetails,
} from "@/features/conversations/schema/query"
import type {
  ConversationContactResource,
  ConversationParticipantResource,
  ConversationResource,
  ListConversationItemResource,
  ListConversationsResponse,
} from "@/features/conversations/schema/resource"
import {
  isStaleThreadControlSnapshot,
  parseThreadControlEvent,
  type ThreadControlSnapshotPatch,
} from "@/features/conversations/utils/thread-control"
import {
  createSendQueue,
  isSendQueueIdle,
  type SendQueue,
  type SendResultSignal,
  settleSend,
} from "@/features/messages/lib/send-queue"
import type { CreateMessageWithRoutingBypassRequest } from "@/features/messages/schema/mutation"
import type {
  MessageResource,
  MessageResourceWithRelations,
} from "@/features/messages/schema/resource"
import {
  readConversationTranslation,
  withConversationTranslation,
} from "@/features/translation/lib/conversation-translation"
import type { MessageTranslationResource } from "@/features/translation/schema/resource"
import { logger } from "@/lib/log"
import { client } from "@/lib/orpc/orpc"
export const INBOX_CONVERSATIONS_PER_PAGE = 20
export const INBOX_MESSAGES_PER_PAGE = 20
const CONVERSATION_HEAD_REFRESH_THROTTLE_MS = 5000

/**
 * The later of two timestamps — tolerates the string a realtime payload
 * delivers in place of a Date.
 */
const latestDate = (current: Date | string | null, next: Date): Date =>
  current && new Date(current) > next ? new Date(current) : next

/** A reply typed by a person in the inbox or sent through the API (never a bot). */
const isAgentReplyMessage = (message: MessageResourceWithRelations): boolean =>
  message.messageType === "outgoing" &&
  ((message.senderType === "user" && message.senderId !== null) ||
    message.senderType === "api")

/**
 * What a newly arrived message changes on its conversation, or null for
 * nothing: a contact's own message marks them as replied, and any message that
 * opened the messaging window moves it forward, a call card included. Never
 * backwards, so an out-of-order older message can't shrink a window a newer one
 * opened.
 */
const conversationPatchForMessage = (
  conversation: ListConversationsResponse["data"][number] | undefined,
  message: MessageResourceWithRelations,
): Partial<ConversationResource> | null => {
  const repliedPatch =
    message.messageType === "incoming"
      ? {
          contactRepliedAt: message.createdAt,
          contactLastReadAt: message.createdAt,
        }
      : {}

  // A human/API reply closes the waiting window on the server, which clears
  // the response-SLA snapshot; mirror it (same rules) so the pill and SLA
  // filters update without a refetch.
  // An older reply arriving late must not clear a newer customer window.
  const repliesToLatestCustomerMessage =
    !conversation?.contactRepliedAt ||
    new Date(message.createdAt) >= new Date(conversation.contactRepliedAt)
  const isHumanReply = isAgentReplyMessage(message)
  // A bot send also closes the window, but only while the bot is enabled.
  // A WhatsApp template is proactive: the server keeps the window open for it.
  const isEnabledBotReply =
    message.messageType === "outgoing" &&
    message.senderType === "bot" &&
    conversation?.botEnabled === true &&
    (message.contentAttributes as { type?: string } | null)?.type !==
      "whatsapp_template"
  const slaClearedPatch =
    repliesToLatestCustomerMessage && (isHumanReply || isEnabledBotReply)
      ? {
          responseDueAt: null,
          responseSlaBreachingAt: null,
          responseSlaTargetSeconds: null,
        }
      : {}

  const windowOpenedAt = resolveMessagingWindowOpenedAt(message)
  const [primaryInbox, ...otherInboxes] = conversation?.contactInboxes ?? []
  const windowPatch =
    windowOpenedAt && primaryInbox
      ? {
          contactInboxes: [
            {
              ...primaryInbox,
              lastIncomingMessageAt: latestDate(
                primaryInbox.lastIncomingMessageAt,
                windowOpenedAt,
              ),
            },
            ...otherInboxes,
          ],
        }
      : {}

  const patch = { ...repliedPatch, ...slaClearedPatch, ...windowPatch }
  return Object.keys(patch).length > 0 ? patch : null
}

const readStatePatchForMessage = (
  conversation: ListConversationsResponse["data"][number],
  message: MessageResourceWithRelations,
): Partial<ConversationResource> => {
  if (!isAgentReplyMessage(message)) {
    return {}
  }
  const readAt = latestDate(
    conversation.agentLastReadAt,
    new Date(message.createdAt),
  )
  return {
    adminRepliedAt: readAt,
    agentLastReadAt: readAt,
  }
}

export type ConversationFilters = {
  botCategory?: ConversationBotCategory
  assignedId?: string
  channel?: ChannelType
  status?: ConversationStatus[]
  keyword?: string
  tags?: ConversationStatus[]
  contactFilter?: ContactFilterRequest["contactFilter"]
}

export type ChatState = {
  // conversation list
  isFirstLoadConversation: boolean
  conversations: ListConversationsResponse["data"]
  nextCursorConversation: string | null
  isLoadingConversation: boolean
  isBootstrappingUrlConversation: boolean
  activeConversationId: string | null
  /**
   * Conversations the agent explicitly marked unread from the row menu. The
   * automatic read paths (opening a row, interacting with or leaving the
   * thread) skip these so the mark sticks until the agent deliberately
   * selects the conversation again, which clears it.
   */
  manuallyUnreadConversationIds: ReadonlySet<string>
  /**
   * Bumped when something opens the conversation that is already active (the
   * call panel navigating to it), so the thread treats it as a fresh open
   * and reads it even though `activeConversationId` did not change.
   */
  openRequestNonce: number
  filters: ConversationFilters

  // message list
  messages: MessageResourceWithRelations[]
  nextCursorMessage: string | null
  isLoadMoreMessage: boolean
  hasNextMessagePage: boolean
  // Exact row count added by the latest accepted older-page response.
  lastPrependedCount: number
  // Bumped with lastPrependedCount so equal-sized prepends remain observable.
  prependSeq: number
  // Which conversation the loaded message page belongs to, so loadInitialMessages can skip a server-seeded page.
  messagesConversationId: string | null
  // The initially active conversation's server-resolved contact, used as initialData to skip a client fetch.
  seededContact: GetContactResponse | null

  // message reply selection
  replyToMessage: MessageResourceWithRelations | null
  // true when replyToMessage should be sent as a private-reply DM instead of
  // a public comment reply
  isPrivateReply: boolean

  // active facebook post (for comment conversations)
  activePost: PostDetails | null

  // Per-conversation composer send queue. Deliberately outside the message
  // thread state: switching conversations must not lose queued messages.
  sendQueues: Record<string, SendQueue<CreateMessageWithRoutingBypassRequest>>
}
// `messages`/`nextCursorMessage`/`hasNextMessagePage`/`messagesConversationId`
// must be seeded together or not at all: a `messages` seed without its
// matching `messagesConversationId` makes `loadInitialMessages` re-fetch and
// prepend a duplicate page on top of the one already in state. Nesting them
// makes a partial seed a compile error.
export type ChatStoreMessagesSeed = Pick<
  ChatState,
  | "messages"
  | "nextCursorMessage"
  | "hasNextMessagePage"
  | "messagesConversationId"
>

export type ChatStoreInitialState = Partial<
  Pick<
    ChatState,
    | "conversations"
    | "nextCursorConversation"
    | "isFirstLoadConversation"
    | "activeConversationId"
    | "seededContact"
  >
> & {
  messagesSeed?: ChatStoreMessagesSeed
}

export type ConversationAssignee = {
  id: string | null
  name: string | null
}

export type ChatActions = {
  // Conversation actions
  prependConversation: (newConversation: ListConversationItemResource) => void
  scheduleConversationHeadRefresh: (workspaceId: string) => void
  resumeConversationHeadRefresh: (workspaceId: string) => void
  dispose: () => void
  initActiveConversationFromUrl: (workspaceId: string) => Promise<void>
  /**
   * Opens a conversation by id, fetching and prepending it if not loaded. If
   * another bootstrap is in flight, waits it out instead of no-oping, so the
   * URL and the actual selection can't disagree.
   * Resolves true once conversationId is genuinely the active selection,
   * false otherwise — lets a caller sync something else only on real success.
   */
  openConversation: (
    workspaceId: string,
    conversationId: string,
  ) => Promise<boolean>
  loadMoreConversations: (workspaceId: string) => Promise<void>
  setActiveConversationId: (activeConversationId: string | null) => void
  /** Records an explicit "mark as unread" so automatic reads leave it alone. */
  markManuallyUnread: (conversationId: string) => void
  clearManuallyUnread: (conversationId: string) => void
  /**
   * Mirrors the server's answer to "mark as unread" into the row — unless the
   * agent reopened the conversation while that write was in flight, in which
   * case the reopen's read is the newer intent and the stale cursor is dropped.
   */
  applyUnreadResult: (
    conversationId: string,
    agentLastReadAt: Date | null,
  ) => void
  updateConversation: (
    conversationId: string,
    data: Partial<ListConversationItemResource>,
  ) => void
  updateConversations: (
    conversationIds: string[],
    data: Partial<ListConversationItemResource>,
  ) => void
  updateConversationViaMessage: (message: MessageResource) => void
  /**
   * Moves a conversation to the top of the loaded list — a visual reorder to
   * surface a ringing VoIP call. Never touches lastActivityAt or
   * nextCursorConversation so it can't corrupt the server's pagination cursor,
   * and doesn't persist across loadMore/resetState/a filter change. Fetches and
   * prepends when not loaded yet; a lookup failure is a silent no-op.
   */
  bubbleConversationToTop: (
    workspaceId: string,
    conversationId: string,
  ) => Promise<void>

  deleteConversation: (conversationId: string) => void
  applyAgentLastReadAt: (
    conversationIds: string[],
    agentLastReadAt: Date,
  ) => void
  /**
   * Applies one member's reply to a loaded conversation's `recentParticipants`
   * preview (the row avatars). Idempotent: a duplicate or older reply changes
   * nothing, so a re-delivered realtime event is harmless.
   */
  applyConversationParticipantReply: (
    conversationId: string,
    reply: ConversationParticipantResource,
  ) => void
  /** A loaded message by id (the open conversation's), or `undefined`. */
  findLoadedMessage: (
    messageId: string,
  ) => MessageResourceWithRelations | undefined
  /**
   * Replaces a loaded conversation's `recentParticipants` preview with the
   * server's answer (after a counted reply failed or was removed).
   */
  replaceConversationRecentParticipants: (
    conversationId: string,
    participants: readonly ConversationParticipantResource[],
  ) => void
  /**
   * Replaces the routing (thread control) fields of one contact inbox of a
   * loaded conversation. Shared by the take/release/pass action result and the
   * `contactInboxThreadControlUpdated` realtime event; a snapshot older than
   * the stored `threadControlUpdatedAt` is ignored, so a late event can never
   * re-lock a composer the action just unlocked (or the reverse).
   */
  patchContactInboxThreadControl: (
    conversationId: string,
    snapshot: ThreadControlSnapshotPatch,
  ) => void

  // Filter actions
  resetState: () => void
  setAssignee: (assignee: ConversationAssignee) => void
  setFilters: (filters: ConversationFilters) => void

  // Message actions
  appendMessage: (message: MessageResourceWithRelations) => void
  markMessagesDeleted: (messageIds: string[]) => void
  // Drops messages the server removed for good (a failed automated or API
  // send) — unlike `markMessagesDeleted`, no "deleted" placeholder is left.
  removeMessages: (messageIds: string[]) => void
  markMessagesRestored: (messageIds: string[]) => void
  markMessageFailed: (
    messageId: string,
    clientId: string | undefined,
    error: string | null,
  ) => void
  // Applies a change to one conversation's composer send queue.
  updateSendQueue: (
    conversationId: string,
    update: (
      queue: SendQueue<CreateMessageWithRoutingBypassRequest>,
    ) => SendQueue<CreateMessageWithRoutingBypassRequest>,
  ) => void
  // Applies a change to every conversation's queue. A private reply is queued
  // under the comment's conversation but stored (and resent) under the DM's, so
  // the queue a resend must unlock is not always the message's own.
  updateAllSendQueues: (
    update: (
      queue: SendQueue<CreateMessageWithRoutingBypassRequest>,
      conversationId: string,
    ) => SendQueue<CreateMessageWithRoutingBypassRequest>,
  ) => void
  // Feeds the channel's answer for a message into every send queue.
  settleSendResult: (signal: SendResultSignal) => void
  assignMessageCommentId: (messageId: string, commentId: string) => void
  updateMessageContentAttributes: (
    messageId: string,
    contentAttributes: Record<string, unknown>,
  ) => void
  updateMessageAttributes: (
    messageId: string,
    attributes: { liked: boolean; hidden: boolean },
  ) => void
  /**
   * Inbox translation results pushed by `messageTranslationUpdated`: sets or
   * (`removed`) drops each loaded message's translation, and records a
   * conversation language that was just set or changed.
   */
  applyMessageTranslations: (
    conversationId: string,
    items: MessageTranslationUpdatedData["items"],
    conversationLanguage?: string,
    /** An agent's choice for the conversation: `false` off, `true` on, `null` cleared. */
    conversationEnabledOverride?: boolean | null,
  ) => void
  /**
   * The translation the server returned for a message this tab just sent. Looked
   * up by `clientId` as well, because the realtime `messageCreated` may already
   * have swapped the optimistic row for the real one (or not yet).
   */
  attachSentTranslation: (props: {
    messageId?: string
    clientId?: string
    translation: MessageTranslationResource
  }) => void
  updateMessageText: (
    messageId: string,
    newText: string,
    attachmentUpdate?: {
      newAttachmentPath: string | null
      newAttachmentPublicUrl?: string | null
      newAttachmentMimeType?: string | null
      newAttachmentWidth?: number
      newAttachmentHeight?: number
      removedAttachment: boolean
    },
  ) => void
  loadMoreMessages: (workspaceId: string, perPage: number) => Promise<void>
  loadInitialMessages: (workspaceId: string, perPage: number) => Promise<void>
  /**
   * Drops the loaded thread and loads its newest page again (after a sync) —
   * only while `conversationId` is still the open conversation.
   */
  reloadMessages: (
    workspaceId: string,
    conversationId: string,
    perPage: number,
  ) => Promise<void>
  handleNewMessages: (messages: MessageResourceWithRelations[]) => void
  setReplyToMessage: (
    message: MessageResourceWithRelations | null,
    isPrivate?: boolean,
  ) => void

  // Post actions
  loadActivePost: (workspaceId: string) => Promise<void>

  // Contact actions
  updateContact: (
    contactId: string,
    data: Partial<ConversationContactResource>,
  ) => void
}

export type ChatStore = ChatState & ChatActions

/**
 * False only once a page has loaded and the server returned no further cursor.
 * After a failed first load, scrolling does not retry; the error toast plus a
 * filter change, which resets this state, is the retry path.
 */
export const selectHasNextConversationPage = (
  state: Pick<ChatState, "isFirstLoadConversation" | "nextCursorConversation">,
) => state.isFirstLoadConversation || state.nextCursorConversation !== null

const appendUniqueConversations = (
  current: ListConversationsResponse["data"],
  incoming: ListConversationsResponse["data"],
): ListConversationsResponse["data"] => {
  const existingIds = new Set(current.map((conversation) => conversation.id))
  return [
    ...current,
    ...incoming.filter((conversation) => !existingIds.has(conversation.id)),
  ]
}

/**
 * Moves `conversation` to index 0 (replacing any stale copy). The active
 * conversation gets no special treatment: it only reaches the top when it
 * has activity of its own or is opened from the URL, so a message on another
 * conversation lands above it exactly as it does on the server.
 */
const moveConversationToTop = (
  list: ListConversationsResponse["data"],
  conversation: ListConversationItemResource,
): ListConversationsResponse["data"] => [
  conversation,
  ...list.filter((item) => item.id !== conversation.id),
]

// Realtime events are unordered; activity only ever moves forward so a
// delayed older event cannot make a conversation look read.
const latestActivityAt = <T extends Date | string>(
  current: T | null | undefined,
  incoming: T,
): T =>
  current !== null &&
  current !== undefined &&
  new Date(current).getTime() > new Date(incoming).getTime()
    ? current
    : incoming

// Returns a `set` patch replacing one message, or `null` when the id is not
// loaded so the caller can hand back the untouched state and skip a render.
const replaceMessageById = (
  messages: MessageResourceWithRelations[],
  messageId: string,
  update: (
    message: MessageResourceWithRelations,
  ) => MessageResourceWithRelations,
): { messages: MessageResourceWithRelations[] } | null => {
  const messageIndex = messages.findIndex((message) => message.id === messageId)
  if (messageIndex === -1) {
    return null
  }
  const nextMessages = [...messages]
  nextMessages[messageIndex] = update(messages[messageIndex])
  return { messages: nextMessages }
}

// The message the conversation list shows as a conversation's latest.
type ConversationPreviewMessage =
  ListConversationsResponse["data"][number]["messages"][number]

// Returns a `set` patch with `patch` applied to every conversation whose list
// preview is one of `messageIds`, or `null` when none is so the caller can hand
// back the untouched state. The open timeline (`state.messages`) is a separate
// copy of the same message, so an edit or an unsend has to reach both.
const patchConversationPreviews = (
  conversations: ListConversationsResponse["data"],
  messageIds: ReadonlySet<string>,
  patch: (preview: ConversationPreviewMessage) => ConversationPreviewMessage,
): { conversations: ListConversationsResponse["data"] } | null => {
  let changed = false
  const nextConversations = conversations.map((conversation) => {
    const [preview] = conversation.messages
    if (!(preview && messageIds.has(preview.id))) {
      return conversation
    }
    changed = true
    return { ...conversation, messages: [patch(preview)] }
  })
  return changed ? { conversations: nextConversations } : null
}

// After messages are removed for good, a conversation whose list preview was
// one of them shows the last message still in the open timeline instead. Only
// the open conversation has its timeline loaded; any other keeps its preview
// until the list is next fetched.
const replaceRemovedConversationPreviews = (props: {
  conversations: ListConversationsResponse["data"]
  activeConversationId: string | null | undefined
  messages: MessageResourceWithRelations[]
  removedIds: ReadonlySet<string>
}): { conversations: ListConversationsResponse["data"] } | null => {
  const { conversations, activeConversationId, messages, removedIds } = props
  let changed = false
  const nextConversations = conversations.map((conversation) => {
    const [preview] = conversation.messages
    if (
      !(
        preview &&
        removedIds.has(preview.id) &&
        conversation.id === activeConversationId
      )
    ) {
      return conversation
    }
    const replacement = messages.findLast(
      (message) => message.conversationId === conversation.id,
    )
    if (!replacement) {
      return conversation
    }
    changed = true
    return { ...conversation, messages: [replacement] }
  })
  return changed ? { conversations: nextConversations } : null
}

const prependOlderMessages = (
  currentMessages: MessageResourceWithRelations[],
  olderPage: MessageResourceWithRelations[],
): {
  messages: MessageResourceWithRelations[]
  prependedCount: number
} => {
  const messageIds = new Set<string>()
  const clientIds = new Set<string>()
  for (const message of currentMessages) {
    messageIds.add(message.id)
    if (message.clientId) {
      clientIds.add(message.clientId)
    }
  }
  const prependedMessages: MessageResourceWithRelations[] = []

  for (const message of olderPage) {
    if (
      messageIds.has(message.id) ||
      (message.clientId !== null &&
        message.clientId !== undefined &&
        clientIds.has(message.clientId))
    ) {
      continue
    }
    prependedMessages.push(message)
    messageIds.add(message.id)
    if (message.clientId) {
      clientIds.add(message.clientId)
    }
  }

  return {
    messages: [...prependedMessages, ...currentMessages],
    prependedCount: prependedMessages.length,
  }
}

/**
 * Shared core of initActiveConversationFromUrl and openConversation: selects
 * conversationId if already loaded, otherwise fetches and prepends it. Callers
 * own their own guard; this only touches conversations/activeConversationId. A
 * fetch failure is logged and swallowed.
 */
const loadAndSelectConversation = async (
  get: () => ChatStore,
  workspaceId: string,
  conversationId: string,
): Promise<void> => {
  const { conversations, prependConversation, setActiveConversationId } = get()
  const loadedConversation = conversations.find(
    (conversation) => conversation.id === conversationId,
  )
  if (loadedConversation) {
    setActiveConversationId(conversationId)
    prependConversation(loadedConversation)
    return
  }

  try {
    const response =
      await client.conversationsAPI.findConversationAuthenticatedAPI({
        workspaceId,
        id: conversationId,
      })
    setActiveConversationId(conversationId)
    prependConversation(response.data)
  } catch (error) {
    logger.warn(
      { err: error, conversationId },
      "loadAndSelectConversation: failed to load conversation",
    )
  }
}

type ConversationListState = Pick<
  ChatState,
  | "isFirstLoadConversation"
  | "conversations"
  | "nextCursorConversation"
  | "isLoadingConversation"
  | "isBootstrappingUrlConversation"
  | "activeConversationId"
  | "manuallyUnreadConversationIds"
  | "openRequestNonce"
>

const conversationListDefaults = (): ConversationListState => ({
  isFirstLoadConversation: true,
  conversations: [],
  nextCursorConversation: null,
  isLoadingConversation: false,
  isBootstrappingUrlConversation: false,
  activeConversationId: null,
  manuallyUnreadConversationIds: new Set(),
  openRequestNonce: 0,
})

const withoutId = (
  ids: ReadonlySet<string>,
  id: string,
): ReadonlySet<string> => {
  if (!ids.has(id)) {
    return ids
  }
  const next = new Set(ids)
  next.delete(id)
  return next
}

type MessageThreadState = Pick<
  ChatState,
  | "messages"
  | "nextCursorMessage"
  | "isLoadMoreMessage"
  | "hasNextMessagePage"
  | "lastPrependedCount"
  | "prependSeq"
  | "messagesConversationId"
  | "seededContact"
  | "replyToMessage"
  | "isPrivateReply"
  | "activePost"
>

// The message-thread fields that must be cleared together whenever the
// active conversation changes (or is unset) — otherwise a stale
// `messagesConversationId`/`seededContact` etc. from the previous
// conversation leaks into the next one.
const messageThreadDefaults = (): MessageThreadState => ({
  messages: [],
  nextCursorMessage: null,
  isLoadMoreMessage: false,
  hasNextMessagePage: true,
  lastPrependedCount: 0,
  prependSeq: 0,
  messagesConversationId: null,
  seededContact: null,
  replyToMessage: null,
  isPrivateReply: false,
  activePost: null,
})

/**
 * `ChatStoreInitialState` is a `Partial` of independently-optional fields, so
 * nothing in the type stops a producer from setting `activeConversationId` to
 * an id absent from `conversations` — an invariant `getInboxInitialState`
 * upholds today only by construction (`shapeInitialState` always prepends
 * `activeConversation` into `conversations` first), not by the type system.
 * Selectors elsewhere assume `conversations.find(c => c.id ===
 * activeConversationId)` resolves, so a mismatch would silently produce
 * `undefined` rather than an error — logged here so a future second seed
 * producer that breaks the pairing is caught instead of debugged blind.
 */
const warnIfActiveConversationUnlisted = (
  initialState: ChatStoreInitialState,
): void => {
  const { activeConversationId, conversations } = initialState
  if (!(activeConversationId && conversations)) {
    return
  }
  const isListed = conversations.some((c) => c.id === activeConversationId)
  if (!isListed) {
    logger.warn(
      { activeConversationId },
      "createChatStore: activeConversationId in the seeded initial state is not present in the seeded conversations list",
    )
  }
}

/** Drops queues with nothing left to do, so the map holds only live conversations. */
const pruneIdleSendQueues = (
  queues: ChatState["sendQueues"],
  now: number,
): ChatState["sendQueues"] =>
  Object.fromEntries(
    Object.entries(queues).filter(([, queue]) => !isSendQueueIdle(queue, now)),
  )

export const createChatStore = (initialState: ChatStoreInitialState = {}) => {
  warnIfActiveConversationUnlisted(initialState)

  // The conversationId of the most recently issued openConversation call — lets
  // a call that just finished waiting tell whether a newer call superseded it.
  // A closure variable rather than store state since it's only read/written
  // inside openConversation and never rendered.
  // A request can outlive a conversation switch. Only the most recently
  // started one may commit its result or release the shared loading guard.
  let latestLoadMoreRequestId = 0
  let pendingOpenConversationId: string | null = null
  let lastConversationHeadRefreshAt = Number.NEGATIVE_INFINITY
  let conversationHeadRefreshInFlight: Promise<void> | null = null
  let conversationHeadRefreshPending = false
  let conversationHeadRefreshTimer: number | null = null
  let pendingConversationHeadRefreshWorkspaceId: string | null = null
  const { messagesSeed, ...restInitialState } = initialState

  return createStore<ChatStore>((set, get, store) => {
    const waitUntilState = (
      predicate: (state: ChatStore) => boolean,
    ): Promise<void> =>
      new Promise<void>((resolve) => {
        const unsubscribe = store.subscribe((state) => {
          if (predicate(state)) {
            unsubscribe()
            resolve()
          }
        })
      })

    return {
      ...conversationListDefaults(),
      filters: {},
      ...messageThreadDefaults(),
      sendQueues: {},

      ...restInitialState,
      ...messagesSeed,

      prependConversation: (newConversation: ListConversationItemResource) =>
        set((state) => ({
          conversations: moveConversationToTop(
            state.conversations,
            newConversation,
          ),
        })),

      resumeConversationHeadRefresh: (workspaceId: string) => {
        if (!conversationHeadRefreshPending) {
          return
        }
        get().scheduleConversationHeadRefresh(workspaceId)
      },

      scheduleConversationHeadRefresh: (workspaceId: string) => {
        conversationHeadRefreshPending = true
        pendingConversationHeadRefreshWorkspaceId = workspaceId
        if (
          typeof document !== "undefined" &&
          document.visibilityState === "hidden"
        ) {
          return
        }

        const now = Date.now()
        if (conversationHeadRefreshInFlight) {
          return
        }
        const throttleDelay = Math.max(
          0,
          CONVERSATION_HEAD_REFRESH_THROTTLE_MS -
            (now - lastConversationHeadRefreshAt),
        )
        if (throttleDelay > 0) {
          if (conversationHeadRefreshTimer) {
            return
          }
          conversationHeadRefreshTimer = window.setTimeout(() => {
            conversationHeadRefreshTimer = null
            get().scheduleConversationHeadRefresh(workspaceId)
          }, throttleDelay)
          return
        }

        if (conversationHeadRefreshTimer) {
          clearTimeout(conversationHeadRefreshTimer)
          conversationHeadRefreshTimer = null
        }
        conversationHeadRefreshPending = false
        pendingConversationHeadRefreshWorkspaceId = null
        lastConversationHeadRefreshAt = now
        const requestedFilters = get().filters
        conversationHeadRefreshInFlight = (async () => {
          try {
            const { data: headConversations } =
              await client.conversationsAPI.listConversationsByPOSTAuthenticatedAPI(
                {
                  workspaceId,
                  perPage: INBOX_CONVERSATIONS_PER_PAGE,
                  cursor: "",
                  ...requestedFilters,
                },
                { signal: AbortSignal.timeout(30_000) },
              )

            if (get().filters !== requestedFilters) {
              return
            }

            set((state) => {
              const existingIds = new Set(
                state.conversations.map((conversation) => conversation.id),
              )
              const newConversations = headConversations.filter(
                (conversation) => {
                  if (existingIds.has(conversation.id)) {
                    return false
                  }
                  existingIds.add(conversation.id)
                  return true
                },
              )
              // Rows already loaded only take the SLA snapshot from the head:
              // a window opened (or cleared) elsewhere never reached them.
              const headById = new Map(
                headConversations.map((conversation) => [
                  conversation.id,
                  conversation,
                ]),
              )
              let refreshedSla = false
              const conversations = state.conversations.map((conversation) => {
                const head = headById.get(conversation.id)
                if (
                  !head ||
                  (head.responseDueAt?.getTime() ?? null) ===
                    (conversation.responseDueAt?.getTime() ?? null)
                ) {
                  return conversation
                }
                refreshedSla = true
                return {
                  ...conversation,
                  responseDueAt: head.responseDueAt,
                  responseSlaBreachingAt: head.responseSlaBreachingAt,
                  responseSlaTargetSeconds: head.responseSlaTargetSeconds,
                }
              })
              if (newConversations.length === 0 && !refreshedSla) {
                return state
              }
              return {
                conversations: [...newConversations, ...conversations],
              }
            })
          } catch (error) {
            logger.warn(
              { err: error, workspaceId },
              "scheduleConversationHeadRefresh: failed to refresh conversation head",
            )
          } finally {
            conversationHeadRefreshInFlight = null
            const pendingWorkspaceId = pendingConversationHeadRefreshWorkspaceId
            if (conversationHeadRefreshPending && pendingWorkspaceId) {
              get().scheduleConversationHeadRefresh(pendingWorkspaceId)
            }
          }
        })()
      },
      dispose: () => {
        if (conversationHeadRefreshTimer) {
          clearTimeout(conversationHeadRefreshTimer)
          conversationHeadRefreshTimer = null
        }
        conversationHeadRefreshPending = false
        pendingConversationHeadRefreshWorkspaceId = null
      },
      initActiveConversationFromUrl: async (workspaceId: string) => {
        const urlParams = new URLSearchParams(
          typeof window === "undefined" ? "" : window.location.search,
        )
        const conversationId = urlParams.get("conversationId")
        if (!conversationId) {
          return
        }

        const { activeConversationId, isBootstrappingUrlConversation } = get()
        if (activeConversationId || isBootstrappingUrlConversation) {
          return
        }

        set({ isBootstrappingUrlConversation: true })

        try {
          if (get().isFirstLoadConversation && get().isLoadingConversation) {
            await waitUntilState(
              (state) =>
                !(state.isFirstLoadConversation && state.isLoadingConversation),
            )
          }

          await loadAndSelectConversation(get, workspaceId, conversationId)
        } finally {
          set({ isBootstrappingUrlConversation: false })
        }
      },

      openConversation: async (workspaceId: string, conversationId: string) => {
        if (get().activeConversationId === conversationId) {
          // Navigating to the thread that is already open (e.g. from the call
          // panel) is still a deliberate open: end any "mark as unread" and
          // tell the thread to read it as if it had just been selected.
          get().clearManuallyUnread(conversationId)
          set((state) => ({ openRequestNonce: state.openRequestNonce + 1 }))
          return true
        }

        // Claims this call as the most recently requested openConversation —
        // rechecked after any wait so a newer call for a different id makes this
        // one step aside instead of both racing to load.
        pendingOpenConversationId = conversationId

        // A concurrent bootstrap is already in flight — wait it out instead of
        // silently no-oping, so a caller that already synced the URL's
        // conversationId isn't left disagreeing with the actual selection. Same
        // wait pattern initActiveConversationFromUrl uses.
        if (get().isBootstrappingUrlConversation) {
          await waitUntilState((state) => !state.isBootstrappingUrlConversation)
          // The bootstrap we waited out may already have selected this exact
          // conversation.
          if (get().activeConversationId === conversationId) {
            return true
          }
          // A newer openConversation call (for a different id) was issued while
          // this one waited — it now owns the load; this one resolves false
          // instead of racing.
          if (pendingOpenConversationId !== conversationId) {
            return false
          }
        }

        set({ isBootstrappingUrlConversation: true })
        try {
          await loadAndSelectConversation(get, workspaceId, conversationId)
        } finally {
          set({ isBootstrappingUrlConversation: false })
        }
        return get().activeConversationId === conversationId
      },

      // Never selects anything: the inbox opens on the empty state until the
      // agent (or a `?conversationId=` deep link) picks a conversation, so a
      // page load cannot mark a thread read on the agent's behalf.
      loadMoreConversations: async (workspaceId: string) => {
        const { isLoadingConversation, nextCursorConversation } = get()
        if (isLoadingConversation || !selectHasNextConversationPage(get())) {
          return
        }

        // fetch next conversation list
        const { filters } = get()
        set({ isLoadingConversation: true })

        try {
          const { data: newConversations, nextCursor } =
            await client.conversationsAPI.listConversationsByPOSTAuthenticatedAPI(
              {
                workspaceId,
                perPage: INBOX_CONVERSATIONS_PER_PAGE,
                cursor: nextCursorConversation ?? "",
                ...filters,
              },
              // This endpoint fans out into per-conversation sharded message
              // lookups, which can legitimately take longer under cold caches
              // or dev-server recompiles, so a longer explicit timeout avoids
              // spurious aborts.
              { signal: AbortSignal.timeout(30_000) },
            )

          set((state) => ({
            conversations: appendUniqueConversations(
              state.conversations,
              newConversations,
            ),
            nextCursorConversation: nextCursor,
            isLoadingConversation: false,
            isFirstLoadConversation: false,
          }))
        } catch (error) {
          set({
            isLoadingConversation: false,
            isFirstLoadConversation: false,
          })
          throw error
        }
      },

      setActiveConversationId: (activeConversationId: string | null) => {
        const {
          activeConversationId: oldActiveConversationId,
          manuallyUnreadConversationIds,
        } = get()
        if (oldActiveConversationId === activeConversationId) {
          return
        }
        set({
          activeConversationId,
          // Selecting a conversation is a deliberate open, so an explicit
          // "mark as unread" on it is over and the row may be read again.
          manuallyUnreadConversationIds: activeConversationId
            ? withoutId(manuallyUnreadConversationIds, activeConversationId)
            : manuallyUnreadConversationIds,
          ...messageThreadDefaults(),
        })
      },

      markManuallyUnread: (conversationId: string) => {
        set((state) => {
          if (state.manuallyUnreadConversationIds.has(conversationId)) {
            return state
          }
          return {
            manuallyUnreadConversationIds: new Set([
              ...state.manuallyUnreadConversationIds,
              conversationId,
            ]),
          }
        })
      },

      clearManuallyUnread: (conversationId: string) => {
        set((state) => {
          const next = withoutId(
            state.manuallyUnreadConversationIds,
            conversationId,
          )
          return next === state.manuallyUnreadConversationIds
            ? state
            : { manuallyUnreadConversationIds: next }
        })
      },

      applyUnreadResult: (conversationId, agentLastReadAt) => {
        if (!get().manuallyUnreadConversationIds.has(conversationId)) {
          return
        }
        get().updateConversation(conversationId, { agentLastReadAt })
      },

      deleteConversation: (conversationId: string) => {
        const { conversations, activeConversationId } = get()
        const updatedConversations = conversations.filter(
          (c) => c.id !== conversationId,
        )
        const manuallyUnreadConversationIds = withoutId(
          get().manuallyUnreadConversationIds,
          conversationId,
        )
        if (activeConversationId !== conversationId) {
          set({
            conversations: updatedConversations,
            manuallyUnreadConversationIds,
          })
          return
        }

        // Deleting the open conversation lands on the empty state rather
        // than silently opening (and reading) whichever row comes next.
        set({
          conversations: updatedConversations,
          manuallyUnreadConversationIds,
          activeConversationId: null,
          ...messageThreadDefaults(),
        })
      },

      findLoadedMessage: (messageId) =>
        get().messages.find((message) => message.id === messageId),

      replaceConversationRecentParticipants: (conversationId, participants) => {
        get().updateConversation(conversationId, {
          recentParticipants: participants.slice(0, RECENT_PARTICIPANT_LIMIT),
        })
      },

      applyConversationParticipantReply: (conversationId, reply) => {
        set((state) => {
          const index = state.conversations.findIndex(
            (conversation) => conversation.id === conversationId,
          )
          const conversation = state.conversations[index]
          if (!conversation) {
            return state
          }
          const recentParticipants = mergeParticipantReply(
            conversation.recentParticipants,
            reply,
            RECENT_PARTICIPANT_LIMIT,
          )
          if (recentParticipants === conversation.recentParticipants) {
            return state
          }
          const conversations = [...state.conversations]
          conversations[index] = {
            ...conversation,
            recentParticipants: [...recentParticipants],
          }
          return { conversations }
        })
      },

      applyAgentLastReadAt: (conversationIds, agentLastReadAt) => {
        if (Number.isNaN(agentLastReadAt.getTime())) {
          return
        }
        const targetIds = new Set(conversationIds)
        set((state) => {
          let changed = false
          const conversations = state.conversations.map((conversation) => {
            if (!targetIds.has(conversation.id)) {
              return conversation
            }
            const current = conversation.agentLastReadAt
            if (current !== null && new Date(current) >= agentLastReadAt) {
              return conversation
            }
            changed = true
            return { ...conversation, agentLastReadAt }
          })
          return changed ? { conversations } : state
        })
      },

      patchContactInboxThreadControl: (conversationId, snapshot) => {
        set((state) => {
          let changed = false
          const conversations = state.conversations.map((conversation) => {
            if (conversation.id !== conversationId) {
              return conversation
            }
            const contactInboxes = conversation.contactInboxes.map(
              (contactInbox) => {
                if (
                  contactInbox.id !== snapshot.contactInboxId ||
                  isStaleThreadControlSnapshot(contactInbox, snapshot)
                ) {
                  return contactInbox
                }
                changed = true
                return {
                  ...contactInbox,
                  threadControlState: snapshot.threadControlState,
                  threadOwnerRole: snapshot.threadOwnerRole,
                  threadOwnerAppId: snapshot.threadOwnerAppId ?? null,
                  threadControlUpdatedAt: snapshot.threadControlUpdatedAt
                    ? new Date(snapshot.threadControlUpdatedAt)
                    : null,
                  threadOwnerExpiresAt: snapshot.threadOwnerExpiresAt
                    ? new Date(snapshot.threadOwnerExpiresAt)
                    : null,
                  threadControlLastEvent: parseThreadControlEvent(
                    snapshot.threadControlLastEvent,
                  ),
                }
              },
            )
            return changed ? { ...conversation, contactInboxes } : conversation
          })
          return changed ? { conversations } : state
        })
      },

      resetState: () => {
        set({
          ...conversationListDefaults(),
          ...messageThreadDefaults(),
        })
      },

      setFilters: (filters: ConversationFilters) => {
        set({ filters })
      },

      setAssignee: ({ id }: ConversationAssignee) => {
        const { conversations, activeConversationId } = get()
        const conversationIndex = conversations.findIndex(
          (c) => c.id === activeConversationId,
        )

        if (conversationIndex > -1) {
          const updatedConversations = [...conversations]
          const conversation = { ...updatedConversations[conversationIndex] }

          if (id === null) {
            conversation.assignedUser = null
            conversation.assignedUserId = null
            conversation.assignedInboxTeam = null
            conversation.assignedInboxTeamId = null
          } else if (id.startsWith("u_")) {
            conversation.assignedUser = null
            conversation.assignedUserId = id.slice(2)
            conversation.assignedInboxTeam = null
            conversation.assignedInboxTeamId = null
          } else if (id.startsWith("t_")) {
            conversation.assignedUser = null
            conversation.assignedUserId = null
            conversation.assignedInboxTeam = null
            conversation.assignedInboxTeamId = id.slice(2)
          }

          updatedConversations[conversationIndex] = conversation
          set({ conversations: updatedConversations })
        }
      },

      setReplyToMessage: (message, isPrivate = false) =>
        set({
          replyToMessage: message,
          isPrivateReply: message ? isPrivate : false,
        }),

      appendMessage: (message: MessageResourceWithRelations) => {
        set((state) => {
          if (state.messages.some((m) => m.id === message.id)) {
            return state
          }
          const messageTime = new Date(message.createdAt).getTime()
          const insertIndex = state.messages.findIndex(
            (m) => new Date(m.createdAt).getTime() > messageTime,
          )
          if (insertIndex === -1) {
            return { messages: [...state.messages, message] }
          }
          const messages = [...state.messages]
          messages.splice(insertIndex, 0, message)
          return { messages }
        })
      },

      updateMessageAttributes: (messageId, attributes) => {
        set((state) => ({
          messages: state.messages.map((message) =>
            message.id === messageId ? { ...message, attributes } : message,
          ),
        }))
      },

      applyMessageTranslations: (
        conversationId,
        items,
        conversationLanguage,
        conversationEnabledOverride,
      ) => {
        if (items.length > 0) {
          const byMessageId = new Map(
            items.map((item) => [item.messageId, item]),
          )
          set((state) => {
            let changed = false
            const messages = state.messages.map((message) => {
              const item = byMessageId.get(message.id)
              if (!item || message.conversationId !== conversationId) {
                return message
              }
              changed = true
              if (item.removed) {
                return { ...message, translation: undefined }
              }
              return {
                ...message,
                translation: {
                  direction:
                    message.messageType === "outgoing"
                      ? ("outbound" as const)
                      : ("inbound" as const),
                  status: item.status,
                  displayText: item.displayText ?? null,
                  sourceLanguage: item.sourceLanguage ?? null,
                  targetLanguage:
                    item.targetLanguage ??
                    message.translation?.targetLanguage ??
                    "",
                  failureCode: null,
                },
              }
            })
            return changed ? { messages } : state
          })
        }

        if (conversationLanguage || conversationEnabledOverride !== undefined) {
          const conversation = get().conversations.find(
            (candidate) => candidate.id === conversationId,
          )
          if (conversation) {
            const current = readConversationTranslation(conversation)
            const enabledOverride =
              conversationEnabledOverride === undefined
                ? current.enabledOverride
                : conversationEnabledOverride
            const language = conversationLanguage ?? current.language
            // A language pushed by the server keeps its source (or is the
            // detected one); an on/off change keeps both as they were.
            const languageSource = conversationLanguage
              ? (current.languageSource ?? "auto")
              : current.languageSource
            get().updateConversation(conversationId, {
              additionalAttributes: withConversationTranslation(
                conversation.additionalAttributes,
                {
                  ...(enabledOverride === null ? {} : { enabledOverride }),
                  ...(language ? { language } : {}),
                  ...(languageSource ? { languageSource } : {}),
                },
              ),
            })
          }
        }
      },

      attachSentTranslation: ({ messageId, clientId, translation }) => {
        set((state) => {
          const index = state.messages.findIndex(
            (message) =>
              (messageId !== undefined && message.id === messageId) ||
              (clientId !== undefined && message.clientId === clientId),
          )
          if (index === -1) {
            return state
          }
          const messages = [...state.messages]
          messages[index] = { ...messages[index], translation }
          return { messages }
        })
      },

      // Merges a contentAttributes patch pushed via messageContentUpdated (e.g. a
      // transcript arriving after the recording message) — a full replace, not a
      // deep merge, matching how the worker always sends the entity's complete
      // shape.
      updateMessageContentAttributes: (messageId, contentAttributes) => {
        set(
          (state) =>
            replaceMessageById(state.messages, messageId, (message) => ({
              ...message,
              contentAttributes,
            })) ?? state,
        )
      },

      markMessagesDeleted: (messageIds: string[]) => {
        const idSet = new Set(messageIds)
        const now = new Date()
        set((state) => {
          let changed = false
          const messages = state.messages.map((message) => {
            if (!idSet.has(message.id)) {
              return message
            }
            changed = true
            return { ...message, deletedAt: now }
          })
          return changed ? { messages } : state
        })
        set(
          (state) =>
            patchConversationPreviews(
              state.conversations,
              idSet,
              (preview) => ({ ...preview, deletedAt: now }),
            ) ?? state,
        )
      },

      removeMessages: (messageIds: string[]) => {
        const idSet = new Set(messageIds)
        set((state) => {
          const messages = state.messages.filter(
            (message) => !idSet.has(message.id),
          )
          const messagesChanged = messages.length !== state.messages.length
          const previewPatch = replaceRemovedConversationPreviews({
            conversations: state.conversations,
            activeConversationId: state.activeConversationId,
            messages,
            removedIds: idSet,
          })
          if (!(messagesChanged || previewPatch)) {
            return state
          }
          return {
            ...(messagesChanged ? { messages } : {}),
            ...(previewPatch ?? {}),
          }
        })
      },

      markMessagesRestored: (messageIds: string[]) => {
        const idSet = new Set(messageIds)
        set((state) => ({
          messages: state.messages.map((message) =>
            idSet.has(message.id) ? { ...message, deletedAt: null } : message,
          ),
        }))
        set(
          (state) =>
            patchConversationPreviews(
              state.conversations,
              idSet,
              (preview) => ({ ...preview, deletedAt: null }),
            ) ?? state,
        )
      },

      markMessageFailed: (
        messageId: string,
        clientId: string | undefined,
        error: string | null,
      ) => {
        set((state) => {
          const matchesByClientId =
            clientId && state.messages.some((m) => m.clientId === clientId)
          let changed = false
          const messages = state.messages.map((message) => {
            const matches = matchesByClientId
              ? message.clientId === clientId
              : message.id === messageId
            if (!matches) {
              return message
            }
            changed = true
            return { ...message, sendError: error }
          })
          return changed ? { messages } : state
        })
      },

      updateSendQueue: (conversationId, update) => {
        set((state) => ({
          sendQueues: pruneIdleSendQueues(
            {
              ...state.sendQueues,
              [conversationId]: update(
                state.sendQueues[conversationId] ??
                  createSendQueue<CreateMessageWithRoutingBypassRequest>(),
              ),
            },
            Date.now(),
          ),
        }))
      },

      updateAllSendQueues: (update) => {
        set((state) => {
          let changed = false
          const sendQueues: ChatState["sendQueues"] = {}
          for (const [conversationId, queue] of Object.entries(
            state.sendQueues,
          )) {
            const next = update(queue, conversationId)
            changed ||= next !== queue
            sendQueues[conversationId] = next
          }
          return changed
            ? { sendQueues: pruneIdleSendQueues(sendQueues, Date.now()) }
            : state
        })
      },

      settleSendResult: (signal) => {
        const now = Date.now()
        set((state) => {
          let changed = false
          const sendQueues: ChatState["sendQueues"] = {}
          for (const [conversationId, queue] of Object.entries(
            state.sendQueues,
          )) {
            const settled = settleSend(queue, signal, now)
            changed ||= settled !== queue
            sendQueues[conversationId] = settled
          }
          return changed
            ? { sendQueues: pruneIdleSendQueues(sendQueues, now) }
            : state
        })
      },

      assignMessageCommentId: (messageId, commentId) => {
        set(
          (state) =>
            replaceMessageById(state.messages, messageId, (message) => ({
              ...message,
              sourceId: commentId,
            })) ?? state,
        )
      },

      updateMessageText: (messageId, newText, attachmentUpdate) => {
        set(
          (state) =>
            replaceMessageById(state.messages, messageId, (message) => {
              // A new text makes the old translation wrong: drop it here; the
              // worker also deletes its row, and the inbox asks again.
              const base = { ...message, text: newText, translation: undefined }
              if (!attachmentUpdate) {
                return base
              }
              if (attachmentUpdate.removedAttachment) {
                return { ...base, attachments: [] }
              }
              if (!attachmentUpdate.newAttachmentPath) {
                return base
              }
              const mimeType =
                attachmentUpdate.newAttachmentMimeType ??
                "application/octet-stream"
              let fileType: "image" | "video" | "audio" | "file" = "file"
              if (mimeType.startsWith("image/")) {
                fileType = "image"
              } else if (mimeType.startsWith("video/")) {
                fileType = "video"
              } else if (mimeType.startsWith("audio/")) {
                fileType = "audio"
              }
              return {
                ...base,
                attachments: [
                  {
                    id: "pending",
                    workspaceId: message.workspaceId,
                    conversationId: message.conversationId,
                    messageId: message.id,
                    messageCreatedAt: message.createdAt,
                    originPath: attachmentUpdate.newAttachmentPath,
                    fileType,
                    mimeType,
                    url: attachmentUpdate.newAttachmentPublicUrl ?? null,
                    name: null,
                    size: 0,
                    width: attachmentUpdate.newAttachmentWidth ?? null,
                    height: attachmentUpdate.newAttachmentHeight ?? null,
                    sourceId: null,
                    thumbnailPath: null,
                    // An agent-edited attachment is a photo for storage purposes.
                    keepOriginal: null,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                ],
              }
            }) ?? state,
        )
        set(
          (state) =>
            patchConversationPreviews(
              state.conversations,
              new Set([messageId]),
              (preview) => ({ ...preview, text: newText }),
            ) ?? state,
        )
      },

      loadMoreMessages: async (workspaceId: string, perPage: number) => {
        const { isLoadMoreMessage, hasNextMessagePage } = get()
        if (isLoadMoreMessage || !hasNextMessagePage) {
          return
        }

        const {
          nextCursorMessage,
          activeConversationId: requestedConversationId,
        } = get()
        const requestId = latestLoadMoreRequestId + 1
        latestLoadMoreRequestId = requestId
        set({ isLoadMoreMessage: true })

        try {
          const { data, nextCursor } =
            await client.messagesAPI.listMessagesAuthenticatedAPI({
              workspaceId,
              perPage,
              cursor: nextCursorMessage ?? "",
              conversationId: requestedConversationId ?? undefined,
            })
          const olderPage = [...data].reverse()
          set((state) => {
            if (requestId !== latestLoadMoreRequestId) {
              return state
            }
            if (state.activeConversationId !== requestedConversationId) {
              return { isLoadMoreMessage: false }
            }

            const { messages, prependedCount } = prependOlderMessages(
              state.messages,
              olderPage,
            )
            return {
              messages,
              nextCursorMessage: nextCursor,
              hasNextMessagePage: nextCursor !== null,
              isLoadMoreMessage: false,
              lastPrependedCount: prependedCount,
              prependSeq: state.prependSeq + 1,
              messagesConversationId: requestedConversationId,
            }
          })
        } catch (error) {
          // A request superseded by another conversation's load cannot release
          // that request's loading guard.
          if (requestId === latestLoadMoreRequestId) {
            set({ isLoadMoreMessage: false })
          }
          throw error
        }
      },
      reloadMessages: async (
        workspaceId: string,
        conversationId: string,
        perPage: number,
      ) => {
        const loaded = get()
        if (loaded.activeConversationId !== conversationId) {
          return
        }
        const { messages, nextCursorMessage, hasNextMessagePage } = loaded
        set({
          messages: [],
          nextCursorMessage: null,
          isLoadMoreMessage: false,
          hasNextMessagePage: true,
          lastPrependedCount: 0,
          messagesConversationId: null,
        })
        try {
          await get().loadMoreMessages(workspaceId, perPage)
        } catch (error) {
          // Keep showing the thread that was loaded rather than an empty one,
          // plus what realtime delivered while the reload was in flight.
          if (get().activeConversationId === conversationId) {
            set((state) => {
              const loadedIds = new Set(messages.map((message) => message.id))
              return {
                messages: [
                  ...messages,
                  ...state.messages.filter(
                    (message) => !loadedIds.has(message.id),
                  ),
                ],
                nextCursorMessage,
                hasNextMessagePage,
                messagesConversationId: conversationId,
              }
            })
          }
          throw error
        }
      },
      loadInitialMessages: async (workspaceId: string, perPage: number) => {
        const {
          activeConversationId,
          messagesConversationId,
          loadMoreMessages,
        } = get()
        if (messagesConversationId === activeConversationId) {
          return
        }
        await loadMoreMessages(workspaceId, perPage)
      },

      updateConversationViaMessage: (message: MessageResource) => {
        let matchedConversation = false
        set((state) => {
          const conversationIndex = state.conversations.findIndex(
            (conversation) => conversation.id === message.conversationId,
          )
          if (conversationIndex === -1) {
            return state
          }

          matchedConversation = true
          const currentConversation = state.conversations[conversationIndex]
          const conversation = {
            ...currentConversation,
            messages: [message],
            lastActivityAt: latestActivityAt(
              currentConversation.lastActivityAt,
              message.createdAt,
            ),
          }
          return {
            conversations: moveConversationToTop(
              state.conversations,
              conversation,
            ),
          }
        })

        if (!matchedConversation) {
          get().scheduleConversationHeadRefresh(message.workspaceId)
        }
      },
      bubbleConversationToTop: async (
        workspaceId: string,
        conversationId: string,
      ) => {
        const { conversations, prependConversation } = get()
        const conversationIndex = conversations.findIndex(
          (c) => c.id === conversationId,
        )

        if (conversationIndex > -1) {
          set((state) => {
            const conversation = state.conversations.find(
              (item) => item.id === conversationId,
            )
            return conversation
              ? {
                  conversations: moveConversationToTop(
                    state.conversations,
                    conversation,
                  ),
                }
              : state
          })
          return
        }

        // Not loaded client-side — fetch and prepend it. The message path
        // schedules a head refresh for unseen rows; this call-specific path keeps
        // the ringing conversation visible. A lookup failure is a no-op: the
        // ringing state still lives in the VoIP call store, so the dock and dialog
        // keep working even if the list can't show the row.
        try {
          const response =
            await client.conversationsAPI.findConversationAuthenticatedAPI({
              workspaceId,
              id: conversationId,
            })
          prependConversation(response.data)
        } catch (error) {
          // Not surfaced as a toast, since the VoIP call store keeps the
          // dock/dialog working regardless. But a real network/auth/5xx failure
          // must stay distinguishable from the "filtered out" case, so log it.
          logger.warn(
            { err: error, conversationId },
            "bubbleConversationToTop: failed to fetch conversation to prepend",
          )
        }
      },

      updateConversation: (
        conversationId: string,
        data: Partial<ConversationResource>,
      ) => {
        const { conversations } = get()
        const conversationIndex = conversations.findIndex(
          (c) => c.id === conversationId,
        )
        if (conversationIndex > -1) {
          const updatedConversations = [...conversations]
          updatedConversations[conversationIndex] = {
            ...updatedConversations[conversationIndex],
            ...data,
          }

          set({ conversations: updatedConversations })
        }
      },

      updateConversations: (
        conversationIds: string[],
        data: Partial<ConversationResource>,
      ) => {
        if (conversationIds.length === 0) {
          return
        }

        const { conversations } = get()
        const targetIds = new Set(conversationIds)
        if (
          !conversations.some((conversation) => targetIds.has(conversation.id))
        ) {
          return
        }

        set({
          conversations: conversations.map((conversation) =>
            targetIds.has(conversation.id)
              ? { ...conversation, ...data }
              : conversation,
          ),
        })
      },

      handleNewMessages: (incomingMessages) => {
        if (incomingMessages.length === 0) {
          return
        }

        let unmatchedWorkspaceId: string | null = null
        set((state) => {
          const conversationsById = new Map(
            state.conversations.map(
              (conversation) => [conversation.id, conversation] as const,
            ),
          )
          const lastMessageIndexByConversationId = new Map<string, number>()
          let messages: MessageResourceWithRelations[] | null = null
          let messageIndexById = new Map<string, number>()
          let messageIndexByClientId = new Map<string, number>()

          for (const [messageIndex, message] of incomingMessages.entries()) {
            const currentConversation = conversationsById.get(
              message.conversationId,
            )
            if (currentConversation) {
              const conversationPatch = conversationPatchForMessage(
                currentConversation,
                message,
              )
              const readStatePatch = readStatePatchForMessage(
                currentConversation,
                message,
              )
              conversationsById.set(message.conversationId, {
                ...currentConversation,
                ...(conversationPatch ?? {}),
                ...readStatePatch,
                messages: [message],
                lastActivityAt: latestActivityAt(
                  currentConversation.lastActivityAt,
                  message.createdAt,
                ),
              })
              lastMessageIndexByConversationId.set(
                message.conversationId,
                messageIndex,
              )
            } else {
              unmatchedWorkspaceId ??= message.workspaceId
            }

            if (message.conversationId !== state.activeConversationId) {
              continue
            }
            if (!messages) {
              messages = [...state.messages]
              messageIndexById = new Map()
              messageIndexByClientId = new Map()
              for (const [index, currentMessage] of messages.entries()) {
                messageIndexById.set(currentMessage.id, index)
                if (
                  currentMessage.clientId &&
                  currentMessage.contactInboxId === ""
                ) {
                  messageIndexByClientId.set(currentMessage.clientId, index)
                }
              }
            }

            const matchingClientMessageIndex = message.clientId
              ? messageIndexByClientId.get(message.clientId)
              : undefined
            if (matchingClientMessageIndex !== undefined) {
              const currentMessage = messages[matchingClientMessageIndex]
              messages[matchingClientMessageIndex] = {
                ...currentMessage,
                ...message,
                sendError: currentMessage.sendError ?? message.sendError,
              }
              messageIndexById.delete(currentMessage.id)
              messageIndexById.set(message.id, matchingClientMessageIndex)
              messageIndexByClientId.delete(message.clientId ?? "")
              continue
            }
            if (messageIndexById.has(message.id)) {
              continue
            }

            const messageTime = new Date(message.createdAt).getTime()
            const insertIndex = messages.findIndex(
              (currentMessage) =>
                new Date(currentMessage.createdAt).getTime() > messageTime,
            )
            const targetIndex =
              insertIndex === -1 ? messages.length : insertIndex
            messages.splice(targetIndex, 0, message)
            for (let index = targetIndex; index < messages.length; index += 1) {
              const currentMessage = messages[index]
              messageIndexById.set(currentMessage.id, index)
              if (
                currentMessage.clientId &&
                currentMessage.contactInboxId === ""
              ) {
                messageIndexByClientId.set(currentMessage.clientId, index)
              }
            }
          }

          if (lastMessageIndexByConversationId.size === 0 && !messages) {
            return state
          }

          const movedConversationIds = [
            ...lastMessageIndexByConversationId.entries(),
          ]
            .sort(([, leftIndex], [, rightIndex]) => rightIndex - leftIndex)
            .map(([conversationId]) => conversationId)
          const movedConversationIdSet = new Set(movedConversationIds)
          const conversations = [
            ...movedConversationIds.flatMap((conversationId) => {
              const conversation = conversationsById.get(conversationId)
              return conversation ? [conversation] : []
            }),
            ...state.conversations.filter(
              (conversation) => !movedConversationIdSet.has(conversation.id),
            ),
          ]
          return {
            conversations,
            ...(messages ? { messages } : {}),
          }
        })

        if (unmatchedWorkspaceId) {
          get().scheduleConversationHeadRefresh(unmatchedWorkspaceId)
        }
      },

      loadActivePost: async (workspaceId: string) => {
        const { conversations, activeConversationId } = get()
        const conversation = conversations.find(
          (c) => c.id === activeConversationId,
        )
        const contactInbox = conversation?.contactInboxes?.[0]
        const postId = conversation?.sourceId
        const inboxId = contactInbox?.inboxId
        const channel = contactInbox?.channel

        if (!(postId && inboxId && supportsPostDetails(channel))) {
          set({ activePost: null })
          return
        }

        try {
          const post =
            await client.conversationsAPI.getPostDetailsAuthenticatedAPI({
              workspaceId,
              inboxId,
              postId,
              channel,
            })
          set({ activePost: post })
        } catch {
          set({ activePost: null })
        }
      },

      updateContact: (
        contactId: string,
        data: Partial<ConversationContactResource>,
      ) => {
        const { conversations } = get()
        const hasMatch = conversations.some((c) => c.contactId === contactId)
        if (!hasMatch) {
          return
        }

        set({
          conversations: conversations.map((conversation) =>
            conversation.contactId === contactId && conversation.contact
              ? {
                  ...conversation,
                  contact: { ...conversation.contact, ...data },
                }
              : conversation,
          ),
        })
      },
    }
  })
}
