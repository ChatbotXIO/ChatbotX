import type { WebchatPersistentMenu } from "@chatbotx.io/database/partials"
import type { MessageButtonTemplate } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import ky, { HTTPError } from "ky"
import { createStore } from "zustand/vanilla"
import type { CreateWebchatMessageRequest } from "@/features/messages/schema/mutation"
import type { ListMessagesResponse } from "@/features/messages/schema/query"
import type { MessageResource } from "@/features/messages/schema/resource"
import type { UserResource } from "@/features/users/schema/resource"
import { logRealtimeWarning } from "../../../realtime/realtime-warn-limiter"
import { getWebchatProfileFields } from "../../browser-profile-fields"
import { isValidGuestConversationId } from "../../lib/guest-conversation-id"
import {
  buildGuestStorageKey,
  readLegacyGuestId,
  safeStorageGet,
  safeStorageSet,
} from "./lib/guest-session"
import type { WebchatClientConfig } from "./lib/webchat-client-config"

export { GUEST_CONVERSATION_ID_KEY } from "./lib/guest-session"

export type GuestSessionState = {
  // default state
  guestConversationId: string | null
  isNewGuestSession: boolean
  accessToken: string | null
  /**
   * The origin the server signed `accessToken` for, null when the page was
   * opened on its own. Every guest call sends it back unchanged: the browser
   * cannot work it out, as `document.referrer` misses in-app navigations.
   */
  parentOrigin: string | null
  /**
   * Resolved workspace logo URL, already gated server-side on
   * `config.showLogo` (undefined when the flag is off or no logo is set).
   * Kept as separate store state rather than a `WebchatClientConfig` field
   * so the DTO's allow-listed key set — asserted by
   * webchat-guest-session.test.ts — stays unchanged.
   */
  workspaceLogoUrl?: string
  user: UserResource | null
  config: WebchatClientConfig

  // messages
  messages: MessageResource[]
  nextCursorMessage: string | null
  isLoadMoreMessage: boolean
  hasNextMessagePage: boolean
  isTyping: boolean
}

export type GuestSessionActions = {
  setGuestUser: (user: UserResource) => void
  initGuestSession: (serverGuestConversationId: string) => void
  // messages
  appendMessage: (message: Partial<MessageResource>) => void
  loadMoreMessages: (
    guestConversationId: string,
    perPage: number,
  ) => Promise<void>
  handleNewMessage: (message: MessageResource) => void
  /**
   * Adds the messages the socket missed, reading history pages newest first
   * until one holds a message already on screen. Never rejects: the next socket
   * open tries again.
   */
  syncLatestMessages: () => Promise<void>
  /** `responseLost`: no answer came back, so the server may have stored it. */
  markMessageFailed: (
    clientId: string,
    error: string,
    options?: { responseLost?: boolean },
  ) => void
  /**
   * Gives the message sent under `clientId` the server's stored copy (id, time,
   * conversation) and moves it to its server position. A message with no
   * on-screen copy (an upload) is added.
   */
  confirmSentMessage: (
    clientId: string,
    message: MessageResource | null | undefined,
  ) => void
  sendMessage: (content: string, clientId: string) => void
  /** `fallbackError` is the translated text shown when the send fails for a reason other than a refusal. */
  sendPostback: (
    button: MessageButtonTemplate,
    fallbackError: string,
  ) => Promise<void>
  /**
   * `seconds` makes a typing-on event hide itself after that long (a flow
   * Typing step); each event restarts the timer. Without a positive finite
   * `seconds` it stays until `false` or an outgoing message.
   */
  setIsTyping: (isTyping: boolean, seconds?: number) => void
  /**
   * Shows the typing bubble `OPTIMISTIC_TYPING_DELAY_MS` after the guest sends
   * something, before the server's own typing event arrives, so the bot feels
   * responsive. A reply within that delay skips the bubble entirely. It hides
   * itself after `OPTIMISTIC_TYPING_TIMEOUT_MS` when no reply comes (e.g. no
   * flow matched), and any reply or server typing event takes over.
   */
  showOptimisticTyping: () => void

  getMenus: () => WebchatPersistentMenu[]
}

export type GuestSessionStore = GuestSessionState & GuestSessionActions

export const OPTIMISTIC_TYPING_DELAY_MS = 1000
export const OPTIMISTIC_TYPING_TIMEOUT_MS = 15_000
export const MESSAGES_PER_PAGE = 50
/** Bounds a catch-up: guests get 20 requests per 10 seconds. */
const CATCH_UP_MAX_PAGES = 5

/** Statuses the server answers with a translated message meant for the visitor. */
const REFUSAL_STATUSES = new Set([403, 429])

/** Server time, then id: both come from the server, never the browser clock. */
const compareServerOrder = (a: MessageResource, b: MessageResource) =>
  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
  a.id.length - b.id.length ||
  a.id.localeCompare(b.id)

/** A bubble the server has not given a copy of. */
const isLocal = (message: MessageResource) => message.conversationId === ""

/**
 * The one merge of on-screen messages with server messages (newest first), by id:
 * - stored messages are in server order;
 * - sends still waiting for their response follow them;
 * - local-only bubbles (failed send, link tap) stay after their neighbour.
 *
 * The server keeps no client id, so the stored copy of an unanswered send is
 * recognized by its text. With `matchUnanswered`, the copy of a waiting send is
 * left out (`confirmSentMessage` or the realtime echo brings it), and the copy
 * of a send whose response was lost replaces its failed bubble. A copy is newer
 * than `sentAfter`, the newest stored message on screen at send time.
 */
const mergeMessages = ({
  shown,
  newestFirst,
  pendingClientIds,
  lostClientIds,
  sentAfter,
  matchUnanswered,
}: {
  shown: MessageResource[]
  newestFirst: MessageResource[]
  pendingClientIds: Set<string>
  lostClientIds: Set<string>
  sentAfter: Map<string, MessageResource | null>
  matchUnanswered: boolean
}): MessageResource[] => {
  const isPending = (message: MessageResource) =>
    isLocal(message) && pendingClientIds.has(message.clientId ?? "")
  const isLost = (message: MessageResource) =>
    isLocal(message) && lostClientIds.has(message.clientId ?? "")

  const canBeCopy = (sent: MessageResource, message: MessageResource) => {
    const after = sentAfter.get(sent.clientId ?? "")
    // Sent before the history loaded: an old message cannot be told from a
    // copy, so only a send still waiting (which gets an answer) is matched.
    if (after === undefined) {
      return isPending(sent)
    }
    return after === null || compareServerOrder(message, after) > 0
  }

  const pending = shown.filter(isPending)
  const unanswered = matchUnanswered
    ? [...pending, ...shown.filter(isLost)]
    : []
  const stored = new Map(
    shown
      .filter((message) => !isLocal(message))
      .map((message) => [message.id, message]),
  )
  // Failed bubble id → id of the stored copy that takes its place.
  const replaced = new Map<string, string>()
  for (const message of newestFirst) {
    if (stored.has(message.id)) {
      continue
    }
    const copyOf =
      message.messageType === "incoming"
        ? unanswered.findIndex(
            (sent) =>
              sent.text?.trim() === message.text && canBeCopy(sent, message),
          )
        : -1
    const [sent] = copyOf === -1 ? [] : unanswered.splice(copyOf, 1)
    if (!sent) {
      stored.set(message.id, message)
    } else if (isLost(sent)) {
      replaced.set(sent.id, message.id)
      stored.set(message.id, { ...message, clientId: sent.clientId })
    }
  }

  const merged = [...[...stored.values()].sort(compareServerOrder), ...pending]
  const indexOfShown = (message: MessageResource | undefined) => {
    const id = message && (replaced.get(message.id) ?? message.id)
    return merged.findIndex((other) => other.id === id)
  }
  for (const [index, message] of shown.entries()) {
    if (!isLocal(message) || isPending(message) || replaced.has(message.id)) {
      continue
    }
    const previous = indexOfShown(shown[index - 1])
    let insertAt = previous + 1
    if (previous === -1) {
      // Nothing placed before it: it stays above what followed it.
      const next = shown
        .slice(index + 1)
        .map(indexOfShown)
        .find((at) => at !== -1)
      insertAt = next ?? merged.length
    }
    merged.splice(insertAt, 0, message)
  }
  return merged
}

/** The server's message for a refusal; any other failure can carry technical text. */
const refusalMessage = (error: unknown): string | undefined => {
  if (
    !(error instanceof HTTPError && REFUSAL_STATUSES.has(error.response.status))
  ) {
    return
  }
  const { data } = error as HTTPError<{ message?: string } | null>
  return typeof data === "object" ? data?.message : undefined
}

/** One page of the guest conversation, newest first. */
const fetchMessagesPage = ({
  accessToken,
  config,
  cursor,
  guestConversationId,
  parentOrigin,
  perPage,
}: {
  accessToken: string | null
  config: WebchatClientConfig
  cursor: string | null
  guestConversationId: string
  parentOrigin: string | null
  perPage: number
}): Promise<ListMessagesResponse> => {
  const params = new URLSearchParams({
    perPage: `${perPage}`,
    cursor: cursor ?? "",
    guestConversationId,
    workspaceId: config.workspaceId,
    webchatId: config.id,
  })
  if (parentOrigin) {
    params.set("parentOrigin", parentOrigin)
  }

  return ky
    .get<ListMessagesResponse>(`/api/guest/messages?${params.toString()}`, {
      headers: accessToken
        ? { Authorization: `Bearer ${accessToken}` }
        : undefined,
    })
    .json()
}

export const createGuestSessionStore = (
  props: WebchatClientConfig,
  accessToken: string | null = null,
  workspaceLogoUrl?: string,
  parentOrigin: string | null = null,
) => {
  let typingTimeout: ReturnType<typeof setTimeout> | null = null
  // When a timed typing from the server ends; the guest's own message must not
  // cut it short.
  let serverTypingEndsAt = 0
  // Counts typing-on events from the server, so a catch-up can tell that one
  // started while it was reading.
  let serverTypingCount = 0

  const clearTypingTimeout = () => {
    if (typingTimeout) {
      clearTimeout(typingTimeout)
      typingTimeout = null
    }
  }

  // The history read in flight, which a catch-up waits for.
  let historyLoad: Promise<void> | null = null
  // Client ids of the sends whose response has not come back.
  const pendingClientIds = new Set<string>()
  // Client ids of the sends that failed without an answer: they may be stored.
  const lostClientIds = new Set<string>()
  // Newest stored message on screen when each send was made (`null`: none); no
  // entry when the history had not loaded.
  const sentAfter = new Map<string, MessageResource | null>()

  const trackSend = (state: GuestSessionState, clientId: string) => {
    pendingClientIds.add(clientId)
    const { messages, hasNextMessagePage, nextCursorMessage } = state
    if (hasNextMessagePage && nextCursorMessage === null) {
      return
    }
    const stored = messages.filter((message) => !isLocal(message))
    sentAfter.set(clientId, stored.sort(compareServerOrder).at(-1) ?? null)
  }

  return createStore<GuestSessionStore>((set, get) => ({
    // default state
    guestConversationId: null,
    isNewGuestSession: false,
    accessToken,
    parentOrigin,
    workspaceLogoUrl,
    user: null,
    config: props,

    // messages related state
    messages: [],
    nextCursorMessage: null,
    isLoadMoreMessage: false,
    hasNextMessagePage: true,

    isTyping: false,

    initGuestSession: (serverGuestConversationId: string) => {
      const { guestConversationId, config } = get()
      if (guestConversationId) {
        return
      }

      const scopedKey = buildGuestStorageKey(config.workspaceId, config.id)
      const scopedGuestId = safeStorageGet(scopedKey)
      if (scopedGuestId) {
        if (isValidGuestConversationId(scopedGuestId)) {
          set({ guestConversationId: scopedGuestId, isNewGuestSession: false })
          return
        }
        console.warn(
          "Discarding corrupted guest conversation id from storage",
          { scopedKey },
        )
      }

      const legacyGuestId = readLegacyGuestId()
      if (legacyGuestId && isValidGuestConversationId(legacyGuestId)) {
        safeStorageSet(scopedKey, legacyGuestId)
        set({ guestConversationId: legacyGuestId, isNewGuestSession: false })
        return
      }

      // Either nothing was stored, or what was stored failed validation
      // above — in both cases fall back to the id minted by the server for
      // this page load (always valid) and overwrite storage so a corrupted
      // value never persists past the request that detects it.
      safeStorageSet(scopedKey, serverGuestConversationId)
      set({
        guestConversationId: serverGuestConversationId,
        isNewGuestSession: true,
      })
    },

    setGuestUser: (user: UserResource) => {
      set({ user })
    },

    loadMoreMessages: (guestConversationId: string, perPage: number) => {
      const { isLoadMoreMessage, hasNextMessagePage, nextCursorMessage } = get()

      if (isLoadMoreMessage || !hasNextMessagePage) {
        return Promise.resolve()
      }

      set({ isLoadMoreMessage: true })

      const load = async () => {
        try {
          const { data, nextCursor } = await fetchMessagesPage({
            accessToken: get().accessToken,
            config: get().config,
            cursor: nextCursorMessage,
            guestConversationId,
            parentOrigin: get().parentOrigin,
            perPage,
          })

          set((state) => ({
            hasNextMessagePage: Boolean(nextCursor),
            isLoadMoreMessage: false,
            messages: mergeMessages({
              shown: state.messages,
              newestFirst: data,
              pendingClientIds,
              lostClientIds,
              sentAfter,
              // An older page cannot hold the copy of a message being sent.
              matchUnanswered: nextCursorMessage === null,
            }),
            nextCursorMessage: nextCursor,
          }))
        } catch (error) {
          set({ isLoadMoreMessage: false })
          console.error("Failed to load more messages:", error)
          throw error
        }
      }

      historyLoad = load().finally(() => {
        historyLoad = null
      })
      return historyLoad
    },

    syncLatestMessages: async () => {
      // Taken before waiting: typing that starts from here on is newer than
      // the messages this catch-up adds.
      const typingCountAtStart = serverTypingCount
      try {
        // A failed load is reported by its caller; here it only ends the wait.
        while (historyLoad) {
          await historyLoad.catch(() => undefined)
        }

        const {
          guestConversationId,
          hasNextMessagePage,
          messages,
          nextCursorMessage,
        } = get()
        if (!guestConversationId) {
          return
        }

        const clearOlderTyping = () => {
          if (serverTypingCount === typingCountAtStart) {
            get().setIsTyping(false)
          }
        }
        const idsBeforeRead = new Set(messages.map((message) => message.id))
        const addsBotMessage = (
          incoming: MessageResource[],
          shownIds: Set<string>,
        ) =>
          incoming.some(
            (message) =>
              message.messageType === "outgoing" && !shownIds.has(message.id),
          )

        const neverLoaded = hasNextMessagePage && nextCursorMessage === null
        // With no stored message on screen there is nothing to page back to.
        if (neverLoaded && messages.every(isLocal)) {
          await get().loadMoreMessages(guestConversationId, MESSAGES_PER_PAGE)
          if (addsBotMessage(get().messages, idsBeforeRead)) {
            clearOlderTyping()
          }
          return
        }

        // Merged only once every page is read: a partial merge would leave a gap
        // that the next catch-up, stopping at the first page, never fills.
        const missed: MessageResource[] = []
        let cursor: string | null = null
        for (let page = 0; page < CATCH_UP_MAX_PAGES; page += 1) {
          const { data, nextCursor } = await fetchMessagesPage({
            accessToken: get().accessToken,
            config: get().config,
            cursor,
            guestConversationId,
            parentOrigin: get().parentOrigin,
            perPage: MESSAGES_PER_PAGE,
          })
          missed.push(...data)
          cursor = nextCursor
          if (
            !cursor ||
            data.some((message) => idsBeforeRead.has(message.id))
          ) {
            break
          }
        }

        const addedBotMessage = addsBotMessage(
          missed,
          new Set(get().messages.map((message) => message.id)),
        )
        set((state) => ({
          messages: mergeMessages({
            shown: state.messages,
            newestFirst: missed,
            pendingClientIds,
            lostClientIds,
            sentAfter,
            matchUnanswered: true,
          }),
          // These pages were the history that never loaded.
          ...(neverLoaded && {
            hasNextMessagePage: Boolean(cursor),
            nextCursorMessage: cursor,
          }),
        }))
        if (addedBotMessage) {
          clearOlderTyping()
        }
      } catch (error) {
        logRealtimeWarning({
          error,
          message: "Webchat realtime: message catch-up failed",
          reason: "guest-catch-up",
          suppressionMessage:
            "Webchat realtime: further catch-up warnings suppressed for this window",
        })
      }
    },

    handleNewMessage: (message: MessageResource) => {
      set((state) => {
        if (state.messages.some((current) => current.id === message.id)) {
          return state
        }

        const optimisticMessageIndex = message.clientId
          ? state.messages.findIndex(
              (current) =>
                current.clientId === message.clientId &&
                current.conversationId === "",
            )
          : -1
        if (optimisticMessageIndex === -1) {
          return { messages: [...state.messages, message] }
        }

        return {
          messages: state.messages.map((current, index) =>
            index === optimisticMessageIndex
              ? { ...current, ...message }
              : current,
          ),
        }
      })
    },

    markMessageFailed: (clientId, error, options) => {
      // No reply is expected for a failed send.
      pendingClientIds.delete(clientId)
      if (options?.responseLost) {
        lostClientIds.add(clientId)
      }
      clearTypingTimeout()
      set({ isTyping: false })
      set((state) => {
        const optimisticMessageIndex = state.messages.findIndex(
          (message) =>
            message.clientId === clientId && message.conversationId === "",
        )
        if (optimisticMessageIndex === -1) {
          return state
        }

        const messages = [...state.messages]
        messages[optimisticMessageIndex] = {
          ...messages[optimisticMessageIndex],
          sendError: error,
        }
        return { messages }
      })
    },

    confirmSentMessage: (
      clientId: string,
      message: MessageResource | null | undefined,
    ) => {
      pendingClientIds.delete(clientId)
      if (!message) {
        return
      }

      set((state) => {
        const sent = state.messages.find(
          (current) =>
            current.clientId === clientId && current.conversationId === "",
        )
        // The realtime echo or a history read may have brought it already.
        const alreadyShown = state.messages.some(
          (current) => current !== sent && current.id === message.id,
        )
        const copy: MessageResource = {
          ...sent,
          ...message,
          clientId: sent?.clientId ?? message.clientId,
          // A JSON response carries the time as a string.
          createdAt: new Date(message.createdAt),
          sendError: null,
        }
        // Replaced in place, so a local bubble after it keeps its neighbour.
        const others = sent
          ? state.messages.flatMap((current) => {
              if (current !== sent) {
                return [current]
              }
              return alreadyShown ? [] : [copy]
            })
          : [...state.messages, ...(alreadyShown ? [] : [copy])]

        return {
          messages: mergeMessages({
            shown: others,
            newestFirst: [],
            pendingClientIds,
            lostClientIds,
            sentAfter,
            matchUnanswered: false,
          }),
        }
      })
    },

    sendMessage: (text: string, clientId: string) => {
      const { appendMessage } = get()

      trackSend(get(), clientId)
      appendMessage({ clientId, text })
    },

    sendPostback: async (
      button: MessageButtonTemplate,
      fallbackError: string,
    ) => {
      const {
        appendMessage,
        config,
        confirmSentMessage,
        guestConversationId,
        accessToken,
      } = get()

      const clientId = createId()
      appendMessage({ clientId, text: button.label })

      await Promise.resolve()

      // A link opens on its own; every other button (a reply, or a call button
      // shown as one) replays its postback.
      const postback = button.buttonType === "url" ? undefined : button.postback

      try {
        if (postback) {
          trackSend(get(), clientId)
          get().showOptimisticTyping()
          const response = await ky.post("/api/guest/messages", {
            json: {
              text: button.label,
              postback,
              workspaceId: config.workspaceId,
              guestConversationId,
              clientId,
              webchatId: config.id,
              ...getWebchatProfileFields(),
              accessToken: accessToken ?? undefined,
              parentOrigin: get().parentOrigin ?? undefined,
            } as CreateWebchatMessageRequest,
            headers: accessToken
              ? { Authorization: `Bearer ${accessToken}` }
              : undefined,
          })
          const { data } = await response.json<{
            data: MessageResource | null
          }>()
          confirmSentMessage(clientId, data)
        }
      } catch (error) {
        console.error("Failed to send postback:", error)
        get().markMessageFailed(
          clientId,
          refusalMessage(error) || fallbackError,
          // Any other answer (even a 400) can come after the message was stored.
          {
            responseLost: !(
              error instanceof HTTPError &&
              REFUSAL_STATUSES.has(error.response.status)
            ),
          },
        )
      }
    },

    appendMessage: (message: Partial<MessageResource>) => {
      const newMessage: MessageResource = {
        id: createId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId: props.workspaceId,
        // inboxId: props.inboxId,
        sourceId: null,
        conversationId: "",
        text: null,
        contentAttributes: null,
        messageType: "incoming",
        contentType: "text",
        senderType: "contact",
        senderId: "",
        clientId: createId(),
        contactInboxId: "",
        deletedAt: null,
        type: "message",
        parentId: null,
        attributes: null,
        sendError: null,
        ...message,
      }

      set((state) => ({
        messages: [...state.messages, newMessage],
      }))
    },

    getMenus: () => {
      const { config } = get()
      return config.persistentMenus ?? []
    },

    setIsTyping: (isTyping: boolean, seconds?: number) => {
      clearTypingTimeout()
      serverTypingEndsAt = 0
      if (isTyping) {
        serverTypingCount += 1
      }
      set({ isTyping })
      if (
        isTyping &&
        seconds !== undefined &&
        Number.isFinite(seconds) &&
        seconds > 0
      ) {
        serverTypingEndsAt = Date.now() + seconds * 1000
        typingTimeout = setTimeout(() => {
          typingTimeout = null
          set({ isTyping: false })
        }, seconds * 1000)
      }
    },

    showOptimisticTyping: () => {
      if (Date.now() < serverTypingEndsAt) {
        return
      }
      clearTypingTimeout()
      // One timer slot holds whichever step is pending (the show delay, then
      // the hide fallback), so a reply or failure cancels either step.
      typingTimeout = setTimeout(() => {
        set({ isTyping: true })
        typingTimeout = setTimeout(() => {
          typingTimeout = null
          set({ isTyping: false })
        }, OPTIMISTIC_TYPING_TIMEOUT_MS)
      }, OPTIMISTIC_TYPING_DELAY_MS)
    },
  }))
}
