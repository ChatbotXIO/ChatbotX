import {
  type ChannelType,
  RECENT_PARTICIPANT_LIMIT,
} from "@chatbotx.io/database/partials"
import type { MessageTranslationUpdatedData } from "@chatbotx.io/realtime-protocol"
import { resolveMessagingWindowOpenedAt } from "@chatbotx.io/sdk"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { createStore } from "zustand/vanilla"
import type { GetContactResponse } from "@/features/contacts/schema/query"
import type {
  AdvancedConversationFilters,
  InboxRequestFilters,
} from "@/features/conversations/lib/conversation-filter-url"
import {
  filtersReactTo,
  hasMembershipFilters,
  isNarrowedByFilters,
} from "@/features/conversations/lib/conversation-filter-url"
import { compareInboxRows } from "@/features/conversations/lib/inbox-list-order"
import type { MembershipRow } from "@/features/conversations/lib/inbox-membership-refresher"
import {
  describeInboxListLoadFailure,
  type InboxListLoadFailure,
} from "@/features/conversations/lib/inbox-request-error"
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
import type { ComposerDraft } from "@/features/messages/lib/composer-draft"
import { wouldLoseDraftOnLeave } from "@/features/messages/lib/composer-draft-send"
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
import { useComposerDraftStore } from "@/features/messages/store/composer-draft-store"
import {
  readConversationTranslation,
  withConversationTranslation,
} from "@/features/translation/lib/conversation-translation"
import type { MessageTranslationResource } from "@/features/translation/schema/resource"
import { logger } from "@/lib/log"
import { client } from "@/lib/orpc/orpc"
import {
  addPageRows,
  insertByOrder,
  moveConversationToTop,
  placeChangedRows,
  placeConversation,
  replaceByOrder,
} from "./list-placement"
export type PendingConversationSwitch = {
  targetId: string | null
  /** Set when an action (Complete, Block, ...) waits to close the thread. */
  onLeave?: () => void
}

export type SetActiveConversationOptions = {
  /** The agent confirmed that the unsent draft may go. */
  discardDraft?: boolean
}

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
 * nothing: a contact's own message marks them as replied and reopens a
 * conversation archived before it (the server reopens it before announcing the
 * message, with the same comparison), and any message that opened the messaging window moves it forward, a call card included. Never
 * backwards, so an out-of-order older message can't shrink a window a newer one
 * opened.
 */
const conversationPatchForMessage = (
  conversation: ListConversationsResponse["data"][number] | undefined,
  message: MessageResourceWithRelations,
): Partial<ConversationResource> | null => {
  const reopensArchived =
    message.messageType === "incoming" &&
    conversation?.archivedAt != null &&
    new Date(message.createdAt) > new Date(conversation.archivedAt)
  const repliedPatch =
    message.messageType === "incoming"
      ? {
          // Advance-only, like the server's GREATEST: a delayed older message
          // cannot move the waiting key backwards.
          contactRepliedAt: latestDate(
            conversation?.contactRepliedAt ?? null,
            new Date(message.createdAt),
          ),
          contactLastReadAt: message.createdAt,
          ...(reopensArchived ? { archivedAt: null } : {}),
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

/**
 * What the list request is built from: the Advanced filters plus the toolbar and
 * "Filter by" filters (the URL's, minus the Unread toggle, which arrives as the
 * `unread` status in `tags`).
 */
export type ConversationFilters = AdvancedConversationFilters &
  InboxRequestFilters

export type ChatState = {
  // conversation list
  isFirstLoadConversation: boolean
  conversations: ListConversationsResponse["data"]
  nextCursorConversation: string | null
  isLoadingConversation: boolean
  /**
   * Why the last page request of this list failed, until the list is reset or a
   * later request starts. It lives with the list it describes, so every reset
   * (a filter change, a reload after Complete / Block, ...) clears it, and the
   * update that releases `isLoadingConversation` on a failure carries it.
   */
  conversationListFailure: InboxListLoadFailure | null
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
  /**
   * A change of the open conversation (`targetId`, `null` = close it) that
   * waits for the agent's answer because it would lose the composer draft (see
   * `selectWouldLoseDraftOnLeave`). Set by `setActiveConversationId`, ended by
   * `cancelConversationSwitch` or by the same call made with `discardDraft`.
   */
  evidenceNonce: number
  evidenceTarget: {
    workspaceId: string
    conversationId: string
    messageId: string
    nonce: number
  } | null
  pendingConversationSwitch: PendingConversationSwitch | null
  /**
   * The open conversation a filter change kept although the new list may not
   * contain it. It is not a row of the list: it is dropped when another
   * conversation is opened, and replaced by the server's copy (in its sorted
   * position) once a page of the list returns it.
   */
  retainedConversationId: string | null
  /**
   * True while the retained conversation was carried into the list (kept across
   * a filter change, seeded from the URL, or looked up by the browser) without
   * the list ever returning it: such a row is not rendered at all. False for a
   * retained row the list did return and that stopped matching because it was
   * opened: that one stays in place. Only meaningful while
   * `retainedConversationId` is set; always written in the same update.
   */
  isRetainedConversationCarried: boolean
  filters: ConversationFilters
  /**
   * A channel for the conversation list's funnel to switch to, asked from
   * outside the list (the page strip's filter shortcut). The list applies it
   * to its form, also when it mounts later (mobile), then clears it.
   */
  requestedFunnelChannel: ChannelType | null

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
  // The conversation whose first page of messages failed to load, until a load succeeds.
  messagesLoadFailedConversationId: string | null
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
    | "retainedConversationId"
    | "isRetainedConversationCarried"
    | "seededContact"
    | "filters"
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
  /**
   * Puts the row on top. `isRetained` marks it as kept only because it is open
   * (the list does not hold it): not counted as a result, dropped once another
   * conversation is opened.
   */
  prependConversation: (
    newConversation: ListConversationItemResource,
    options?: { isRetained: boolean },
  ) => void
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
  beginEvidence: () => number
  finishEvidence: (nonce: number) => boolean
  openEvidence: (
    target: NonNullable<ChatStore["evidenceTarget"]>,
  ) => Promise<boolean>
  openConversation: (
    workspaceId: string,
    conversationId: string,
  ) => Promise<boolean>
  loadMoreConversations: (workspaceId: string) => Promise<void>
  /**
   * Opens `activeConversationId` (`null` closes). Returns whether it was
   * done: false when the agent must confirm first because leaving would lose
   * the composer draft (recorded in `pendingConversationSwitch`). Callers
   * sync anything else (URL, review refresh) only on true.
   */
  setActiveConversationId: (
    activeConversationId: string | null,
    options?: SetActiveConversationOptions,
  ) => boolean
  /** The agent chose to stay: forget the switch that waited for an answer. */
  cancelConversationSwitch: () => void
  /**
   * Runs an action that closes the open conversation (Complete, Block, ...).
   * When leaving would lose the composer draft, `run` waits for the agent's
   * answer (the same dialog as a switch) and runs only on Leave.
   */
  leaveActiveConversation: (run: () => void) => void
  /**
   * Re-reads the review of a loaded review conversation the user just selected
   * (its row may predate an edit or removal); a no-op for any other row.
   */
  refreshLoadedReview: (
    workspaceId: string,
    conversationId: string,
  ) => Promise<void>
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

  /**
   * Applies a membership check of a filtered list: a loaded row among
   * `checkedIds` that is not in `rows` leaves the list (the open conversation
   * stays, so the thread pane never loses it), the others take the server's
   * sort keys, and a row whose key moved is placed again by the list's order
   * (the other rows keep their positions). Rows that were not asked about are
   * untouched. `sentAt` is the stamp `beginMembershipCheck` returned when the
   * question was sent: the answer is as new as that, not as its arrival, so a
   * list response that started after it is newer and wins. Without it the
   * answer counts as sent now.
   */
  applyMembership: (
    checkedIds: readonly string[],
    rows: readonly MembershipRow[],
    sentAt?: number,
  ) => void
  /** Stamps the moment a membership question is sent; pass the stamp to `applyMembership` and, once the request settled, to `endMembershipCheck`. */
  beginMembershipCheck: () => number
  endMembershipCheck: (sentAt: number) => void

  // Filter actions
  resetState: () => void
  setAssignee: (assignee: ConversationAssignee) => void
  setFilters: (filters: ConversationFilters) => void
  requestFunnelChannel: (channel: ChannelType | null) => void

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
  fillContactInboxLanguage: (contactInboxId: string, language: string) => void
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

/** Rows the list itself returned: the conversation a filter change kept without the list listing it is not counted. */
export const selectListedConversationCount = (
  state: Pick<ChatState, "conversations" | "retainedConversationId">,
): number =>
  state.retainedConversationId === null
    ? state.conversations.length
    : state.conversations.filter(
        (conversation) => conversation.id !== state.retainedConversationId,
      ).length

/**
 * The rows the list renders: every loaded row except a retained conversation
 * that was only carried into the list (the list never returned it). The open
 * conversation stays in `conversations` for the thread pane; this is the one
 * place that decides what the list shows, counts and walks.
 */
export const selectVisibleConversations = (
  conversations: ChatState["conversations"],
  state: Pick<
    ChatState,
    "retainedConversationId" | "isRetainedConversationCarried"
  >,
): ChatState["conversations"] =>
  state.retainedConversationId !== null && state.isRetainedConversationCarried
    ? conversations.filter(({ id }) => id !== state.retainedConversationId)
    : conversations

/**
 * The list without the pinned copy of the open conversation when `incoming`
 * (a page or head the server returned) lists it: the server's copy then takes
 * its sorted position. `null` when nothing changes.
 */
const releaseRetainedConversation = (
  state: Pick<ChatState, "conversations" | "retainedConversationId">,
  incoming: readonly { id: string }[],
): Pick<
  ChatState,
  "conversations" | "retainedConversationId" | "isRetainedConversationCarried"
> | null => {
  const retainedId = state.retainedConversationId
  if (retainedId === null || !incoming.some(({ id }) => id === retainedId)) {
    return null
  }
  return {
    conversations: state.conversations.filter(({ id }) => id !== retainedId),
    retainedConversationId: null,
    isRetainedConversationCarried: false,
  }
}

const instantOf = (value: Date | string | null | undefined): number | null =>
  value === null || value === undefined ? null : new Date(value).getTime()

const sameInstant = (
  left: Date | string | null | undefined,
  right: Date | string | null | undefined,
): boolean => instantOf(left) === instantOf(right)

/** The later of two instants; a missing one yields the other. */
const latestInstant = <T extends Date | string>(
  current: T | null | undefined,
  incoming: T | null | undefined,
): T | null => {
  if (current === null || current === undefined) {
    return incoming ?? null
  }
  if (incoming === null || incoming === undefined) {
    return current
  }
  return new Date(incoming).getTime() > new Date(current).getTime()
    ? incoming
    : current
}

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

type ReviewRefresh = { again: boolean; done: Promise<void> }

/**
 * Per store (keyed by its `get`, so a store created when the inbox is opened
 * again never joins a read that updates the previous one): the review
 * conversations with a header refresh in flight; `again` means another request
 * arrived meanwhile and the read must run once more.
 */
const reviewRefreshesByStore = new WeakMap<
  () => ChatStore,
  Map<string, ReviewRefresh>
>()

/**
 * A review's header (`review`) changes without a conversation event while its
 * thread is not open (edited, removed), so a loaded review row can be stale when
 * it is opened again, and an open thread refreshes it on its message events:
 * read it once more. One read per conversation at a time (selection and
 * realtime share it, so an older answer can never land after a newer one); a
 * request that arrives during a read asks for one more. Applied only to the
 * thread still open; a failure keeps the loaded copy.
 */
const refreshLoadedReview = (
  get: () => ChatStore,
  workspaceId: string,
  conversationId: string,
): Promise<void> => {
  const loaded = get().conversations.find(({ id }) => id === conversationId)
  if (!loaded || conversationKindOfSource(loaded.sourceId) !== "review") {
    return Promise.resolve()
  }
  const refreshes =
    reviewRefreshesByStore.get(get) ?? new Map<string, ReviewRefresh>()
  reviewRefreshesByStore.set(get, refreshes)
  const running = refreshes.get(conversationId)
  if (running) {
    running.again = true
    return running.done
  }
  const entry: ReviewRefresh = { again: false, done: Promise.resolve() }
  const run = async (): Promise<void> => {
    do {
      entry.again = false
      try {
        const { data } =
          await client.conversationsAPI.findConversationAuthenticatedAPI({
            workspaceId,
            id: conversationId,
          })
        if (get().activeConversationId === conversationId) {
          get().updateConversation(conversationId, { review: data.review })
        }
      } catch (error) {
        logger.warn(
          { err: error, conversationId },
          "refreshLoadedReview: failed to refresh review",
        )
      }
    } while (entry.again)
    refreshes.delete(conversationId)
  }
  entry.done = run()
  refreshes.set(conversationId, entry)
  return entry.done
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
  stillSelected = () => true,
): Promise<void> => {
  const { conversations, prependConversation, setActiveConversationId } = get()
  const loadedConversation = conversations.find(
    (conversation) => conversation.id === conversationId,
  )
  if (loadedConversation) {
    setActiveConversationId(conversationId)
    prependConversation(loadedConversation)
    refreshLoadedReview(get, workspaceId, conversationId)
    return
  }

  try {
    const response =
      await client.conversationsAPI.findConversationAuthenticatedAPI({
        workspaceId,
        id: conversationId,
      })
    if (!stillSelected()) {
      return
    }
    setActiveConversationId(conversationId)
    // The lookup is by id, so its answer does not depend on the filters it was
    // started under and the user still asked to open this conversation. What
    // it may not do is describe the list: the list can have changed while it
    // was on its way and may now hold the conversation itself, whose copy
    // (and place in the results) is the one to use.
    const listedConversation = get().conversations.find(
      (conversation) => conversation.id === conversationId,
    )
    if (listedConversation) {
      prependConversation(listedConversation)
      return
    }
    // Under the filters in force now the list does not hold what it did not
    // return: the open conversation is kept the way a filter change keeps it.
    // Unfiltered, the list is everything and the row is simply shown.
    prependConversation(response.data, {
      isRetained: isNarrowedByFilters(get().filters),
    })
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
  | "conversationListFailure"
  | "isBootstrappingUrlConversation"
  | "activeConversationId"
  | "manuallyUnreadConversationIds"
  | "openRequestNonce"
  | "pendingConversationSwitch"
  | "evidenceNonce"
  | "evidenceTarget"
  | "retainedConversationId"
  | "isRetainedConversationCarried"
>

const conversationListDefaults = (): ConversationListState => ({
  isFirstLoadConversation: true,
  conversations: [],
  nextCursorConversation: null,
  isLoadingConversation: false,
  conversationListFailure: null,
  isBootstrappingUrlConversation: false,
  activeConversationId: null,
  manuallyUnreadConversationIds: new Set(),
  openRequestNonce: 0,
  evidenceNonce: 0,
  evidenceTarget: null,
  pendingConversationSwitch: null,
  retainedConversationId: null,
  isRetainedConversationCarried: false,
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
  | "messagesLoadFailedConversationId"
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
  messagesLoadFailedConversationId: null,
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

const CONVERSATION_LIST_TIMEOUT_MS = 30_000

/**
 * Whether leaving the open conversation now would lose its composer draft:
 * the thread is loaded (otherwise nothing is known) and the draft's reply
 * target would not come back with a fresh first page.
 */
export const selectWouldLoseDraftOnLeave = (
  state: Pick<
    ChatState,
    "activeConversationId" | "messages" | "messagesConversationId"
  >,
  drafts: Record<string, ComposerDraft>,
): boolean =>
  state.activeConversationId !== null &&
  state.messagesConversationId === state.activeConversationId &&
  wouldLoseDraftOnLeave(
    drafts[state.activeConversationId],
    state.messages,
    INBOX_MESSAGES_PER_PAGE,
  )

/** {@link selectWouldLoseDraftOnLeave} against the composer drafts held now. */
const wouldLoseOpenDraft = (
  state: Parameters<typeof selectWouldLoseDraftOnLeave>[0],
): boolean =>
  selectWouldLoseDraftOnLeave(state, useComposerDraftStore.getState().drafts)

export const createChatStore = (initialState: ChatStoreInitialState = {}) => {
  warnIfActiveConversationUnlisted(initialState)

  // The conversationId of the most recently issued openConversation call — lets
  // a call that just finished waiting tell whether a newer call superseded it.
  // A closure variable rather than store state since it's only read/written
  // inside openConversation and never rendered.
  // A request can outlive a conversation switch. Only the most recently
  // started one may commit its result or release the shared loading guard.
  let latestLoadMoreRequestId = 0
  // Same idea for the open conversation's post: only the latest loadActivePost
  // call may write, so a late answer or error of an earlier one (even for the
  // same conversation) never overwrites the current post.
  let latestActivePostRequestId = 0
  // The in-flight conversation-list page request (first page or load-more).
  // Replaced or cleared when the list is reset, so a response that belongs to
  // an older list never commits and never releases the new list's loading flag.
  let conversationListRequest: AbortController | null = null
  // Same for the background head refresh: a list reset supersedes it.
  let conversationHeadRefreshRequest: AbortController | null = null
  let pendingOpenConversationId: string | null = null
  let lastConversationHeadRefreshAt = Number.NEGATIVE_INFINITY
  let conversationHeadRefreshInFlight: Promise<void> | null = null
  let conversationHeadRefreshPending = false
  let conversationHeadRefreshTimer: number | null = null
  let pendingConversationHeadRefreshWorkspaceId: string | null = null
  // The cursor the last scrolled-in page was read from; null while only the
  // first page is loaded. A list scrolled to its end has no next cursor, so a
  // row that now sorts after the loaded ones could never be reached again
  // without it: the head refresh re-reads that last page (see below).
  let lastLoadedPageCursor: string | null = null
  // One counter orders everything this list reads from the server: a list
  // request takes its stamp when it starts and a membership question when it
  // is sent, never when the answer arrives (an answer is as old as its
  // question).
  let requestClock = 0
  // Rows a membership answer excluded (removed, or kept only because open), by
  // the stamp of the question. A page or head request that started before it
  // read the server earlier, so its copy of the row is stale and must neither
  // bring the row back nor make it a result again. An entry is dropped once no
  // request that started before it is left.
  const membershipRemovals = new Map<string, number>()
  const listRequestStarts = new Set<{ at: number }>()
  // The questions on their way, and the newest list request that listed each
  // row while one was: an answer cannot remove a row that a request newer than
  // its question listed. Both are empty when nothing is on its way.
  const membershipChecksInFlight = new Set<number>()
  const listedSince = new Map<string, number>()
  const { messagesSeed, ...restInitialState } = initialState

  const beginListRequest = (): { at: number } => {
    requestClock += 1
    const start = { at: requestClock }
    listRequestStarts.add(start)
    return start
  }
  const endListRequest = (start: { at: number }): void => {
    listRequestStarts.delete(start)
    const oldestStart = Math.min(...[...listRequestStarts].map(({ at }) => at))
    for (const [id, sentAt] of membershipRemovals) {
      if (sentAt < oldestStart) {
        membershipRemovals.delete(id)
      }
    }
  }
  const withoutRemovedSince = <T extends { id: string }>(
    rows: readonly T[],
    start: { at: number },
  ): T[] =>
    rows.filter(({ id }) => (membershipRemovals.get(id) ?? 0) < start.at)
  const recordListed = (
    rows: readonly { id: string }[],
    start: { at: number },
  ): void => {
    if (membershipChecksInFlight.size === 0) {
      return
    }
    for (const { id } of rows) {
      listedSince.set(id, Math.max(listedSince.get(id) ?? 0, start.at))
    }
  }
  const pruneListedSince = (): void => {
    const oldestCheck = Math.min(...membershipChecksInFlight)
    for (const [id, at] of listedSince) {
      if (at < oldestCheck) {
        listedSince.delete(id)
      }
    }
  }

  return createStore<ChatStore>((set, get, store) => {
    const resetConversationList = (
      filters: ConversationFilters,
      { keepOpenConversation }: { keepOpenConversation: boolean },
    ) => {
      conversationListRequest?.abort()
      conversationListRequest = null
      conversationHeadRefreshRequest?.abort()
      conversationHeadRefreshRequest = null
      conversationHeadRefreshInFlight = null
      // Aborted requests never commit, so nothing is left to guard against.
      membershipRemovals.clear()
      listRequestStarts.clear()
      membershipChecksInFlight.clear()
      listedSince.clear()
      lastLoadedPageCursor = null
      const state = get()
      const openRow = keepOpenConversation
        ? state.conversations.find(
            (conversation) => conversation.id === state.activeConversationId,
          )
        : undefined
      // A kept conversation keeps its thread too: the pane never loses it.
      // Under narrowing filters the new list has not returned it, whatever the
      // old one did, so it is carried (not a row). Without them the list is
      // everything: the open row is simply shown on top until a page lists it.
      const isCarried = openRow !== undefined && isNarrowedByFilters(filters)
      set({
        ...conversationListDefaults(),
        ...(openRow
          ? {
              conversations: [openRow],
              ...(isCarried
                ? {
                    retainedConversationId: openRow.id,
                    isRetainedConversationCarried: true,
                  }
                : {}),
              activeConversationId: openRow.id,
              manuallyUnreadConversationIds:
                state.manuallyUnreadConversationIds,
              openRequestNonce: state.openRequestNonce,
            }
          : messageThreadDefaults()),
        // A new object on every reset, even for the same filters: the filters
        // object is what a membership question was asked for, so a reload (a
        // conversation completed, a contact blocked) drops the answers still
        // on their way.
        filters: { ...filters },
      })
    }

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
      requestedFunnelChannel: null,
      ...messageThreadDefaults(),
      sendQueues: {},

      ...restInitialState,
      ...messagesSeed,

      prependConversation: (
        newConversation: ListConversationItemResource,
        options?: { isRetained: boolean },
      ) =>
        set((state) => ({
          conversations: moveConversationToTop(
            state.conversations,
            newConversation,
          ),
          ...(options?.isRetained
            ? {
                retainedConversationId: newConversation.id,
                isRetainedConversationCarried: true,
              }
            : {}),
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
        const request = new AbortController()
        conversationHeadRefreshRequest = request
        const requestStart = beginListRequest()
        const timeout = setTimeout(
          () => request.abort(),
          CONVERSATION_LIST_TIMEOUT_MS,
        )
        const inFlight = (async () => {
          try {
            const { data: listedHead, nextCursor: headNextCursor } =
              await client.conversationsAPI.listConversationsByPOSTAuthenticatedAPI(
                {
                  workspaceId,
                  perPage: INBOX_CONVERSATIONS_PER_PAGE,
                  cursor: "",
                  ...requestedFilters,
                },
                { signal: request.signal },
              )

            if (conversationHeadRefreshRequest !== request) {
              return
            }
            const headConversations = withoutRemovedSince(
              listedHead,
              requestStart,
            )
            recordListed(headConversations, requestStart)

            set((released) => {
              const state = {
                ...released,
                ...releaseRetainedConversation(released, headConversations),
              }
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
              // A list that is exactly one page long has no next cursor, so a
              // row that starts to match and sorts after the page is out of
              // reach. Only the first page is loaded and the server now says
              // there is more: scrolling can ask for it. A deeper page's cursor
              // is never replaced (its own tail re-read handles that case).
              const adoptsHeadCursor =
                headNextCursor !== null &&
                state.nextCursorConversation === null &&
                !state.isFirstLoadConversation &&
                !lastLoadedPageCursor &&
                hasMembershipFilters(requestedFilters)
              // A failed first page leaves no cursor and nothing loaded. A head
              // that is the whole list (no next cursor) or that became the
              // first page (its cursor adopted) answers what the failed page
              // was for, so the failure no longer describes the list. A head
              // whose cursor is not adopted leaves later pages never loaded:
              // the failure stays, with its retry.
              const settlesFirstPageFailure =
                state.conversationListFailure !== null &&
                !state.isFirstLoadConversation &&
                state.nextCursorConversation === null &&
                !lastLoadedPageCursor &&
                (headNextCursor === null || adoptsHeadCursor)
              if (
                newConversations.length === 0 &&
                !refreshedSla &&
                !adoptsHeadCursor &&
                !settlesFirstPageFailure &&
                state.retainedConversationId === released.retainedConversationId
              ) {
                return released
              }
              const order = state.filters.order ?? "recentActivity"
              // A row that matches only now (a tag added) is not necessarily
              // the newest: the list's own order places it. The rows already
              // loaded keep their positions (the open or surfaced row stays on
              // top).
              return {
                retainedConversationId: state.retainedConversationId,
                isRetainedConversationCarried:
                  state.isRetainedConversationCarried,
                ...(adoptsHeadCursor
                  ? { nextCursorConversation: headNextCursor }
                  : {}),
                ...(settlesFirstPageFailure
                  ? { conversationListFailure: null }
                  : {}),
                conversations: insertByOrder(
                  conversations,
                  newConversations,
                  order,
                ),
              }
            })

            // A list scrolled to its end has no next cursor, yet a row that
            // starts to match can sort after the loaded ones (a customer who
            // starts waiting is last under waitingLongest; an older
            // conversation that gets a tag is last under recentActivity), so
            // the page it would be on is read again. Same request, abort and
            // stale-answer guards as the head; no request of its own per event.
            const tailCursor = lastLoadedPageCursor
            const loaded = get()
            if (
              tailCursor &&
              loaded.nextCursorConversation === null &&
              !loaded.isFirstLoadConversation &&
              hasMembershipFilters(requestedFilters)
            ) {
              // The tail is sent later than the head: its own stamp, so a check
              // sent in between is older than what the tail read.
              const tailStart = beginListRequest()
              try {
                const { data: listedTail, nextCursor } =
                  await client.conversationsAPI.listConversationsByPOSTAuthenticatedAPI(
                    {
                      workspaceId,
                      perPage: INBOX_CONVERSATIONS_PER_PAGE,
                      cursor: tailCursor,
                      ...requestedFilters,
                    },
                    { signal: request.signal },
                  )
                if (conversationHeadRefreshRequest !== request) {
                  return
                }
                const tailConversations = withoutRemovedSince(
                  listedTail,
                  tailStart,
                )
                recordListed(tailConversations, tailStart)
                set((released) => {
                  const state = {
                    ...released,
                    ...releaseRetainedConversation(released, tailConversations),
                  }
                  const existingIds = new Set(
                    state.conversations.map((conversation) => conversation.id),
                  )
                  const newTail = tailConversations.filter(
                    (conversation) => !existingIds.has(conversation.id),
                  )
                  if (
                    newTail.length === 0 &&
                    nextCursor === null &&
                    state.retainedConversationId ===
                      released.retainedConversationId
                  ) {
                    return released
                  }
                  return {
                    retainedConversationId: state.retainedConversationId,
                    isRetainedConversationCarried:
                      state.isRetainedConversationCarried,
                    nextCursorConversation: nextCursor,
                    conversations: insertByOrder(
                      state.conversations,
                      newTail,
                      state.filters.order ?? "recentActivity",
                    ),
                  }
                })
              } finally {
                endListRequest(tailStart)
              }
            }
          } catch (error) {
            if (conversationHeadRefreshRequest === request) {
              logger.warn(
                { err: error, workspaceId },
                "scheduleConversationHeadRefresh: failed to refresh conversation head",
              )
            }
          } finally {
            clearTimeout(timeout)
            endListRequest(requestStart)
            // A reset already released the slot of a superseded refresh.
            if (conversationHeadRefreshRequest === request) {
              conversationHeadRefreshRequest = null
              conversationHeadRefreshInFlight = null
              const pendingWorkspaceId =
                pendingConversationHeadRefreshWorkspaceId
              if (conversationHeadRefreshPending && pendingWorkspaceId) {
                get().scheduleConversationHeadRefresh(pendingWorkspaceId)
              }
            }
          }
        })()
        conversationHeadRefreshInFlight = inFlight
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

      beginEvidence: () => {
        const nonce = get().evidenceNonce + 1
        set({ evidenceNonce: nonce, evidenceTarget: null })
        return nonce
      },
      finishEvidence: (nonce) => {
        if (get().evidenceTarget?.nonce !== nonce) {
          return false
        }
        set({ evidenceTarget: null })
        return true
      },
      openEvidence: async (target) => {
        if (get().evidenceNonce !== target.nonce) {
          return false
        }
        set({ evidenceTarget: target })
        if (get().activeConversationId === target.conversationId) {
          return true
        }
        const opened = await get().openConversation(
          target.workspaceId,
          target.conversationId,
        )
        if (
          opened ||
          get().pendingConversationSwitch?.targetId === target.conversationId
        ) {
          return true
        }
        return !get().finishEvidence(target.nonce)
      },
      openConversation: async (workspaceId: string, conversationId: string) => {
        const evidence = get().evidenceTarget
        if (evidence && evidence.conversationId !== conversationId) {
          get().finishEvidence(evidence.nonce)
        }
        const current = () =>
          !evidence ||
          evidence.conversationId !== conversationId ||
          get().evidenceTarget?.nonce === evidence.nonce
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

        if (!current()) {
          return false
        }
        set({ isBootstrappingUrlConversation: true })
        try {
          await loadAndSelectConversation(
            get,
            workspaceId,
            conversationId,
            current,
          )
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
        const request = new AbortController()
        conversationListRequest = request
        const requestStart = beginListRequest()
        // Aborted by a list reset (filter change) or by this timeout. The
        // endpoint fans out into per-conversation sharded message lookups,
        // which can legitimately take longer under cold caches or dev-server
        // recompiles, so the timeout is longer than the default.
        const timeout = setTimeout(
          () => request.abort(),
          CONVERSATION_LIST_TIMEOUT_MS,
        )
        set({ isLoadingConversation: true, conversationListFailure: null })

        try {
          const { data: listedPage, nextCursor } =
            await client.conversationsAPI.listConversationsByPOSTAuthenticatedAPI(
              {
                workspaceId,
                perPage: INBOX_CONVERSATIONS_PER_PAGE,
                cursor: nextCursorConversation ?? "",
                ...filters,
              },
              { signal: request.signal },
            )

          if (conversationListRequest !== request) {
            return
          }
          conversationListRequest = null
          lastLoadedPageCursor = nextCursorConversation ?? ""
          const newConversations = withoutRemovedSince(listedPage, requestStart)
          recordListed(newConversations, requestStart)
          set((state) => {
            const released = {
              ...state,
              ...releaseRetainedConversation(state, newConversations),
            }
            return {
              conversations: addPageRows(
                released.conversations,
                newConversations,
                state.filters.order ?? "recentActivity",
                lastLoadedPageCursor === "",
              ),
              retainedConversationId: released.retainedConversationId,
              isRetainedConversationCarried:
                released.isRetainedConversationCarried,
              nextCursorConversation: nextCursor,
              isLoadingConversation: false,
              conversationListFailure: null,
              isFirstLoadConversation: false,
            }
          })
        } catch (error) {
          // A reset already released the loading flags for a superseded request.
          if (conversationListRequest !== request) {
            return
          }
          conversationListRequest = null
          set({
            isLoadingConversation: false,
            isFirstLoadConversation: false,
            conversationListFailure: describeInboxListLoadFailure(error),
          })
          throw error
        } finally {
          clearTimeout(timeout)
          endListRequest(requestStart)
        }
      },

      refreshLoadedReview: (workspaceId, conversationId) =>
        refreshLoadedReview(get, workspaceId, conversationId),

      cancelConversationSwitch: () =>
        set({ pendingConversationSwitch: null, evidenceTarget: null }),

      leaveActiveConversation: (run) => {
        if (wouldLoseOpenDraft(get())) {
          set({ pendingConversationSwitch: { targetId: null, onLeave: run } })
          return
        }
        run()
      },

      setActiveConversationId: (
        activeConversationId: string | null,
        options?: SetActiveConversationOptions,
      ) => {
        const {
          activeConversationId: oldActiveConversationId,
          manuallyUnreadConversationIds,
        } = get()
        if (oldActiveConversationId === activeConversationId) {
          return true
        }
        if (get().evidenceTarget?.conversationId !== activeConversationId) {
          get().beginEvidence()
        }
        // The one place every way of leaving the open conversation passes.
        if (!options?.discardDraft && wouldLoseOpenDraft(get())) {
          set({ pendingConversationSwitch: { targetId: activeConversationId } })
          return false
        }
        // A conversation kept only because it was open when the filters changed
        // goes once another one is opened.
        const droppedId = get().retainedConversationId
        set({
          retainedConversationId: null,
          isRetainedConversationCarried: false,
          ...(droppedId
            ? {
                conversations: get().conversations.filter(
                  (conversation) => conversation.id !== droppedId,
                ),
              }
            : {}),
          activeConversationId,
          pendingConversationSwitch: null,
          // Selecting a conversation is a deliberate open, so an explicit
          // "mark as unread" on it is over and the row may be read again.
          manuallyUnreadConversationIds: activeConversationId
            ? withoutId(manuallyUnreadConversationIds, activeConversationId)
            : manuallyUnreadConversationIds,
          ...messageThreadDefaults(),
        })
        return true
      },

      markManuallyUnread: (conversationId: string) => {
        set((state) => {
          // Marking the kept conversation unread hands its row back to the list;
          // the next membership answer removes it if it still does not match.
          // Only filters that react to messages get that answer; under the
          // others the flag stays, so the close that follows drops the row.
          // A carried row is never handed back: the list did not return it, so
          // it must not become a row because of this click. The close that
          // follows drops it, and a matching conversation comes back through
          // the realtime `conversationUpdated` membership check.
          const isHandedBack =
            state.retainedConversationId === conversationId &&
            !state.isRetainedConversationCarried &&
            filtersReactTo(state.filters, "message")
          const retainedConversationId = isHandedBack
            ? null
            : state.retainedConversationId
          if (
            state.manuallyUnreadConversationIds.has(conversationId) &&
            retainedConversationId === state.retainedConversationId
          ) {
            return state
          }
          return {
            retainedConversationId,
            ...(isHandedBack ? { isRetainedConversationCarried: false } : {}),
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
          retainedConversationId: null,
          isRetainedConversationCarried: false,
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

      beginMembershipCheck: () => {
        requestClock += 1
        membershipChecksInFlight.add(requestClock)
        return requestClock
      },

      endMembershipCheck: (sentAt) => {
        membershipChecksInFlight.delete(sentAt)
        pruneListedSince()
      },

      applyMembership: (checkedIds, rows, sentAt = ++requestClock) => {
        const checked = new Set(checkedIds)
        const order = get().filters.order ?? "recentActivity"
        const memberById = new Map(rows.map((row) => [row.id, row]))
        // A list request that started after this question was sent read the
        // server later than the answer did: where it listed a row, the answer
        // cannot exclude it.
        const isListedSinceSent = (id: string): boolean =>
          (listedSince.get(id) ?? 0) > sentAt
        const excludedIds = checkedIds.filter(
          (id) => !(memberById.has(id) || isListedSinceSent(id)),
        )
        set((state) => {
          let isChanged = false
          const movedIds = new Set<string>()
          let retainedConversationId = state.retainedConversationId
          let isCarried = state.isRetainedConversationCarried
          const kept = state.conversations.flatMap((conversation) => {
            if (!checked.has(conversation.id)) {
              return [conversation]
            }
            const member = memberById.get(conversation.id)
            if (!member) {
              if (isListedSinceSent(conversation.id)) {
                return [conversation]
              }
              // The open conversation is never taken from under the thread;
              // it is flagged as kept so it leaves when another one is opened.
              if (conversation.id === state.activeConversationId) {
                if (retainedConversationId !== conversation.id) {
                  retainedConversationId = conversation.id
                  // The list returned it, so it keeps its place.
                  isCarried = false
                  isChanged = true
                }
                return [conversation]
              }
              isChanged = true
              return []
            }
            // A kept conversation the answer lists is a match again.
            if (retainedConversationId === conversation.id) {
              retainedConversationId = null
              isCarried = false
              isChanged = true
              // The row may have been pinned out of its sorted position.
              movedIds.add(conversation.id)
            }
            // Both keys only move forward on the server too, so an answer that
            // was computed before a newer event cannot pull a row backwards.
            const lastActivityAt = latestInstant(
              conversation.lastActivityAt,
              member.lastActivityAt,
            )
            const contactRepliedAt = latestInstant(
              conversation.contactRepliedAt,
              member.contactRepliedAt,
            )
            if (
              sameInstant(conversation.lastActivityAt, lastActivityAt) &&
              sameInstant(conversation.contactRepliedAt, contactRepliedAt)
            ) {
              return [conversation]
            }
            isChanged = true
            const updated = {
              ...conversation,
              lastActivityAt,
              contactRepliedAt,
            }
            // Only a changed sort key moves the row: a newer activity time
            // alone must not pull a surfaced row out of its place.
            if (compareInboxRows(order)(conversation, updated) !== 0) {
              movedIds.add(conversation.id)
            }
            return [updated]
          })
          if (!isChanged) {
            return state
          }
          return {
            retainedConversationId,
            isRetainedConversationCarried: isCarried,
            conversations:
              movedIds.size > 0 ? replaceByOrder(kept, movedIds, order) : kept,
          }
        })
        // Every row the answer excludes is stamped, whether or not it left the
        // list: the open one stays (kept), yet a page or head that started
        // earlier must neither list it as a match again nor bring it back once
        // another conversation is opened. A request that started after the
        // question was sent is newer than the answer, so only those that
        // started before it need guarding.
        if (
          excludedIds.length > 0 &&
          [...listRequestStarts].some(({ at }) => at < sentAt)
        ) {
          for (const id of excludedIds) {
            membershipRemovals.set(
              id,
              Math.max(membershipRemovals.get(id) ?? 0, sentAt),
            )
          }
        }
      },

      resetState: () =>
        resetConversationList(get().filters, { keepOpenConversation: false }),

      // Swaps the filters and empties the list in one update, so no state
      // pairs the new filters with the old rows or cursor. The open
      // conversation (its row and its thread) is kept.
      setFilters: (filters: ConversationFilters) =>
        resetConversationList(filters, { keepOpenConversation: true }),

      requestFunnelChannel: (channel: ChannelType | null) =>
        set({ requestedFunnelChannel: channel }),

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
              messagesLoadFailedConversationId: null,
            }
          })
        } catch (error) {
          // A request superseded by another conversation's load cannot release
          // that request's loading guard.
          if (requestId === latestLoadMoreRequestId) {
            set((state) => ({
              isLoadMoreMessage: false,
              // Only a thread that never loaded is a failed thread.
              messagesLoadFailedConversationId:
                state.messagesConversationId === requestedConversationId
                  ? state.messagesLoadFailedConversationId
                  : requestedConversationId,
            }))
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
            conversations: placeConversation(
              state.conversations,
              conversation,
              state.filters.order ?? "recentActivity",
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
        const filtersAtLookup = get().filters
        try {
          const response =
            await client.conversationsAPI.findConversationAuthenticatedAPI({
              workspaceId,
              id: conversationId,
            })
          // A surfaced row does not outlive a reset of the list (filters or a
          // reload), and a list that now holds the conversation shows its own,
          // newer copy.
          if (get().filters !== filtersAtLookup) {
            return
          }
          prependConversation(
            get().conversations.find(({ id }) => id === conversationId) ??
              response.data,
          )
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

          const order = state.filters.order ?? "recentActivity"
          const movedConversationIds = [
            ...lastMessageIndexByConversationId.entries(),
          ]
            .sort(([, leftIndex], [, rightIndex]) => rightIndex - leftIndex)
            .map(([conversationId]) => conversationId)
          const movedConversationIdSet = new Set(movedConversationIds)
          const conversations =
            order === "recentActivity"
              ? [
                  ...movedConversationIds.flatMap((conversationId) => {
                    const conversation = conversationsById.get(conversationId)
                    return conversation ? [conversation] : []
                  }),
                  ...state.conversations.filter(
                    (conversation) =>
                      !movedConversationIdSet.has(conversation.id),
                  ),
                ]
              : placeChangedRows(state.conversations, conversationsById, order)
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
        // Only a comment thread is anchored on a post; a review thread's
        // `sourceId` is not a post id.
        const postId =
          conversationKindOfSource(conversation?.sourceId) === "comment"
            ? conversation?.sourceId
            : undefined
        const inboxId = contactInbox?.inboxId
        const channel = contactInbox?.channel

        const requestId = ++latestActivePostRequestId
        // Cleared before the fetch so the previous thread's post never shows
        // above this one's controls.
        set({ activePost: null })
        if (!(postId && inboxId && supportsPostDetails(channel))) {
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
          if (requestId === latestActivePostRequestId) {
            set({ activePost: post })
          }
        } catch {
          if (requestId === latestActivePostRequestId) {
            set({ activePost: null })
          }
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

      // Every conversation sharing the inbox; a language already shown is newer.
      fillContactInboxLanguage: (contactInboxId, language) => {
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.contactInboxes.some(({ id }) => id === contactInboxId)
              ? {
                  ...conversation,
                  contactInboxes: conversation.contactInboxes.map(
                    (contactInbox) =>
                      contactInbox.id === contactInboxId &&
                      !contactInbox.language
                        ? { ...contactInbox, language }
                        : contactInbox,
                  ),
                }
              : conversation,
          ),
        }))
      },
    }
  })
}
