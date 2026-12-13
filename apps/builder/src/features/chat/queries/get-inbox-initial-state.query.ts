import "server-only"

import { zodBigintAsString } from "@chatbotx.io/utils"
import type {
  ChatStoreInitialState,
  ChatStoreMessagesSeed,
} from "@/features/chat/store/chat-store"
import {
  type ConversationFilters,
  INBOX_CONVERSATIONS_PER_PAGE,
  INBOX_MESSAGES_PER_PAGE,
} from "@/features/chat/store/chat-store"
import type { ContactPermissionScope } from "@/features/contacts/permissions"
import { getContact } from "@/features/contacts/queries/get-contact.query"
import { isNarrowedByFilters } from "@/features/conversations/lib/conversation-filter-url"
import {
  findConversation,
  listConversations,
} from "@/features/conversations/queries/list-conversations.query"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { listMessages } from "@/features/messages/queries"
import { logger } from "@/lib/log"
import type { ConversationAccessCheck } from "@/lib/public-api/member-scope"

// Balances slow-network tolerance against blocking the page render: past this,
// the client-side fallback (loadMoreConversations/loadInitialMessages) takes
// over, so a long wait here only delays the first paint without buying
// anything the client path can't recover on its own. Each seed call also
// carries this as an AbortSignal (see `loadInitialState`), but that only
// aborts the *wait* for it here — the in-flight queries are not cancelled,
// since none of the procedure handlers read `signal` (this client is
// `createRouterClient`'s in-process call, not a fetch).
const INBOX_SEED_TIMEOUT_MS = 3000

/**
 * The three states a URL `conversationId` query param can be in. Kept as a
 * union — rather than the `conversationId?: string` + `hasUrlConversationId:
 * boolean` pair this replaces — because that pair could represent a fourth,
 * impossible combination (`hasUrlConversationId: false` with a `conversationId`
 * set): the seed would then seed messages/contact for an id nothing asked for.
 *
 * Only a valid deep link selects a conversation. Without one the inbox opens
 * on the empty state — never on the newest conversation, since opening a
 * thread marks it read and that must stay the agent's own decision.
 */
type UrlConversation =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "valid"; id: string }

const parseUrlConversation = (conversationId?: string): UrlConversation => {
  if (!conversationId) {
    return { kind: "none" }
  }
  const parsed = zodBigintAsString().safeParse(conversationId)
  return parsed.success
    ? { kind: "valid", id: parsed.data }
    : { kind: "invalid" }
}

/**
 * Races `promise` against `signal` firing, rejecting with `message` if the
 * signal wins. A lost race only stops this function from waiting on `promise`;
 * it does not cancel in-flight oRPC calls because no handler receives or reads
 * the signal.
 */
const withAbortSignal = <T>(
  promise: Promise<T>,
  signal: AbortSignal,
  message: string,
): Promise<T> => {
  const timeout = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(new Error(message))
      return
    }
    signal.addEventListener("abort", () => reject(new Error(message)), {
      once: true,
    })
  })
  return Promise.race([promise, timeout])
}

const seedMessagesState = async (
  workspaceId: string,
  conversationId: string,
  canSeeConversation: ConversationAccessCheck | undefined,
): Promise<ChatStoreInitialState> => {
  const { data, nextCursor } = await listMessages(
    {
      workspaceId,
      perPage: INBOX_MESSAGES_PER_PAGE,
      cursor: "",
      conversationId,
    },
    { includeTranslation: true, canSeeConversation },
  )

  const messagesSeed: ChatStoreMessagesSeed = {
    messages: [...data].reverse(),
    nextCursorMessage: nextCursor,
    hasNextMessagePage: nextCursor !== null,
    messagesConversationId: conversationId,
  }

  return { messagesSeed }
}

const seedContactState = async (
  workspaceId: string,
  conversation: ListConversationItemResource,
  contactPermissionScope: ContactPermissionScope,
): Promise<ChatStoreInitialState> => {
  const contactId = conversation.contact?.id
  if (!contactId) {
    return {}
  }

  return {
    seededContact: await getContact(
      { workspaceId, contactId },
      contactPermissionScope,
      // First paint must not wait on the channel; the panel refetches live.
      { liveProfiles: false },
    ),
  }
}

const shapeInitialState = ({
  listedConversations,
  nextCursor,
  activeConversation,
  filters,
  messagesResult,
  contactResult,
}: {
  listedConversations: ListConversationItemResource[]
  nextCursor: string | null
  activeConversation: ListConversationItemResource | null
  filters: ConversationFilters
  messagesResult: PromiseSettledResult<ChatStoreInitialState>
  contactResult: PromiseSettledResult<ChatStoreInitialState>
}): ChatStoreInitialState => {
  const conversations = activeConversation
    ? [
        activeConversation,
        ...listedConversations.filter(
          (conversation) => conversation.id !== activeConversation.id,
        ),
      ]
    : listedConversations
  // Under a filter, an open conversation the page does not list is carried the
  // way a filter change carries it (open in the thread, not a row, dropped once
  // another one is opened). With no filter the list is everything, so the open
  // one is simply shown.
  const isRetained =
    activeConversation !== null &&
    isNarrowedByFilters(filters) &&
    !listedConversations.some(({ id }) => id === activeConversation.id)

  return {
    conversations,
    ...(isRetained
      ? {
          retainedConversationId: activeConversation.id,
          isRetainedConversationCarried: true,
        }
      : {}),
    nextCursorConversation: nextCursor,
    isFirstLoadConversation: false,
    activeConversationId: activeConversation?.id ?? null,
    ...(messagesResult.status === "fulfilled" && activeConversation
      ? messagesResult.value
      : {}),
    ...(contactResult.status === "fulfilled" ? contactResult.value : {}),
  }
}

const loadInitialState = async ({
  workspaceId,
  urlConversation,
  contactPermissionScope,
  canSeeConversation,
  filters,
}: {
  workspaceId: string
  filters: ConversationFilters
  urlConversation: UrlConversation
  contactPermissionScope: ContactPermissionScope
  canSeeConversation: ConversationAccessCheck | undefined
}): Promise<ChatStoreInitialState> => {
  const conversationId =
    urlConversation.kind === "valid" ? urlConversation.id : undefined
  const conversationsPromise = listConversations(
    {
      workspaceId,
      perPage: INBOX_CONVERSATIONS_PER_PAGE,
      cursor: "",
      ...filters,
    },
    {
      includeEmailAndPhone: contactPermissionScope.canViewEmailAndPhone,
    },
  )
  const findConversationPromise = conversationId
    ? findConversation(
        { workspaceId, id: conversationId },
        { includeEmailAndPhone: contactPermissionScope.canViewEmailAndPhone },
      )
    : null

  const activeConversationPromise: Promise<ListConversationItemResource | null> =
    findConversationPromise
      ? findConversationPromise.then((result) => result.data)
      : Promise.resolve(null)

  const logSeedFailure =
    (message: string, seedConversationId: string | null) => (err: unknown) => {
      logger.warn(
        { err, workspaceId, conversationId: seedConversationId },
        message,
      )
      return {}
    }
  const messagesPromise: Promise<ChatStoreInitialState> = conversationId
    ? seedMessagesState(workspaceId, conversationId, canSeeConversation).catch(
        logSeedFailure(
          "getInboxInitialState: failed to seed messages state",
          conversationId,
        ),
      )
    : activeConversationPromise
        .then((conversation) =>
          conversation
            ? seedMessagesState(
                workspaceId,
                conversation.id,
                canSeeConversation,
              ).catch(
                logSeedFailure(
                  "getInboxInitialState: failed to seed messages state",
                  conversation.id,
                ),
              )
            : {},
        )
        .catch(
          logSeedFailure(
            "getInboxInitialState: failed to seed messages state",
            null,
          ),
        )

  const contactPromise: Promise<ChatStoreInitialState> =
    activeConversationPromise
      .then((conversation) =>
        conversation
          ? seedContactState(
              workspaceId,
              conversation,
              contactPermissionScope,
            ).catch(
              logSeedFailure(
                "getInboxInitialState: failed to seed contact state",
                conversation.id,
              ),
            )
          : {},
      )
      .catch(
        logSeedFailure(
          "getInboxInitialState: failed to seed contact state",
          null,
        ),
      )

  const [
    conversationsResult,
    conversationResult,
    messagesResult,
    contactResult,
  ] = await Promise.allSettled([
    conversationsPromise,
    findConversationPromise ?? Promise.resolve(null),
    messagesPromise,
    contactPromise,
  ])

  if (conversationsResult.status === "rejected") {
    logger.warn(
      { err: conversationsResult.reason, workspaceId, conversationId },
      "getInboxInitialState: failed to list conversations",
    )
    // The store loads the first page itself, with the filters of the URL.
    return { filters }
  }

  const { data: listedConversations, nextCursor } = conversationsResult.value
  let activeConversation: (typeof listedConversations)[number] | null = null
  if (urlConversation.kind === "valid") {
    if (conversationResult.status === "rejected") {
      logger.warn(
        { err: conversationResult.reason, workspaceId, conversationId },
        "getInboxInitialState: failed to find conversation",
      )
    } else {
      activeConversation = conversationResult.value?.data ?? null
    }
  }

  return {
    ...shapeInitialState({
      listedConversations,
      nextCursor,
      activeConversation,
      filters,
      messagesResult,
      contactResult,
    }),
    filters,
  }
}

export const getInboxInitialState = async ({
  workspaceId,
  conversationId,
  contactPermissionScope,
  canSeeConversation,
  filters = {},
}: {
  workspaceId: string
  conversationId?: string
  /** The filters the URL asks for; the seeded first page is filtered by them and the store starts with them. */
  filters?: ConversationFilters
  contactPermissionScope: ContactPermissionScope
  /**
   * The member's conversation scope: the seeded messages of a conversation
   * outside it carry no translation. Omitted: unscoped.
   */
  canSeeConversation?: ConversationAccessCheck
}): Promise<ChatStoreInitialState> => {
  try {
    const signal = AbortSignal.timeout(INBOX_SEED_TIMEOUT_MS)
    return await withAbortSignal(
      loadInitialState({
        workspaceId,
        urlConversation: parseUrlConversation(conversationId),
        contactPermissionScope,
        canSeeConversation,
        filters,
      }),
      signal,
      "Inbox initial state seed timed out",
    )
  } catch (err) {
    logger.warn(
      { err, workspaceId, conversationId },
      "getInboxInitialState: failed to seed inbox state",
    )
    return { filters }
  }
}
