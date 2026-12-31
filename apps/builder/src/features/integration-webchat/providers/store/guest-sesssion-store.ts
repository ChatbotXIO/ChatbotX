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
import { getClientEmbeddingOrigin } from "../../lib/authorized-domain"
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
   * Adds the bot messages the socket missed, read from the latest history page.
   * Never rejects: the next socket open tries again.
   */
  syncLatestMessages: () => Promise<void>
  markMessageFailed: (clientId: string, error: string) => void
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
const CATCH_UP_PER_PAGE = 50

/** Statuses the server answers with a translated message meant for the visitor. */
const REFUSAL_STATUSES = new Set([403, 429])

/**
 * Adds the bot messages of the latest page (newest first) that are not on
 * screen, each before the next message of that page already shown, else before
 * the first bot message that arrived live during the read, else at the end. The
 * visitor's own messages are already shown under a local id.
 */
const mergeLatestPage = (
  current: MessageResource[],
  newestFirst: MessageResource[],
  idsBeforeRead: Set<string>,
): MessageResource[] => {
  const pageIds = new Set(newestFirst.map((message) => message.id))
  const merged = [...current]
  // Older history can be prepended during the read, so only what follows the
  // last message shown before it is newer.
  const lastShownBefore = merged.findLastIndex((shown) =>
    idsBeforeRead.has(shown.id),
  )
  const newerIndex = merged.findIndex(
    (shown, index) =>
      index > lastShownBefore &&
      shown.messageType === "outgoing" &&
      !pageIds.has(shown.id),
  )
  let insertAt = newerIndex === -1 ? merged.length : newerIndex
  for (const message of newestFirst) {
    const index = merged.findIndex((shown) => shown.id === message.id)
    if (index !== -1) {
      insertAt = index
    } else if (message.messageType === "outgoing") {
      merged.splice(insertAt, 0, message)
    }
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
  perPage,
}: {
  accessToken: string | null
  config: WebchatClientConfig
  cursor: string | null
  guestConversationId: string
  perPage: number
}): Promise<ListMessagesResponse> => {
  const params = new URLSearchParams({
    perPage: `${perPage}`,
    cursor: cursor ?? "",
    guestConversationId,
    workspaceId: config.workspaceId,
    webchatId: config.id,
  })
  const parentOrigin = getClientEmbeddingOrigin()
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

  return createStore<GuestSessionStore>((set, get) => ({
    // default state
    guestConversationId: null,
    isNewGuestSession: false,
    accessToken,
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
            perPage,
          })

          set((state) => {
            const existingMessageIds = new Set(
              state.messages.map((message) => message.id),
            )
            const olderMessages = [...data]
              .reverse()
              .filter((message) => !existingMessageIds.has(message.id))

            return {
              hasNextMessagePage: Boolean(nextCursor),
              isLoadMoreMessage: false,
              messages: [...olderMessages, ...state.messages],
              nextCursorMessage: nextCursor,
            }
          })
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

        const neverLoaded = hasNextMessagePage && nextCursorMessage === null
        if (neverLoaded && messages.length === 0) {
          await get().loadMoreMessages(guestConversationId, CATCH_UP_PER_PAGE)
          if (
            get().messages.some((message) => message.messageType === "outgoing")
          ) {
            clearOlderTyping()
          }
          return
        }

        const idsBeforeRead = new Set(messages.map((message) => message.id))
        const { data } = await fetchMessagesPage({
          accessToken: get().accessToken,
          config: get().config,
          cursor: null,
          guestConversationId,
          perPage: CATCH_UP_PER_PAGE,
        })
        const shownCount = get().messages.length
        set((state) => ({
          messages: mergeLatestPage(state.messages, data, idsBeforeRead),
        }))
        if (get().messages.length > shownCount) {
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

    markMessageFailed: (clientId: string, error: string) => {
      // The message never reached the bot, so no reply is coming.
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

    sendMessage: (text: string, clientId: string) => {
      const { appendMessage } = get()

      appendMessage({ clientId, text })
    },

    sendPostback: async (
      button: MessageButtonTemplate,
      fallbackError: string,
    ) => {
      const { appendMessage, config, guestConversationId, accessToken } = get()

      const clientId = createId()
      appendMessage({ clientId, text: button.label })

      await Promise.resolve()

      // A link opens on its own; every other button (a reply, or a call button
      // shown as one) replays its postback.
      const postback = button.buttonType === "url" ? undefined : button.postback

      try {
        if (postback) {
          get().showOptimisticTyping()
          await ky.post("/api/guest/messages", {
            json: {
              text: button.label,
              postback,
              workspaceId: config.workspaceId,
              guestConversationId,
              clientId,
              webchatId: config.id,
              ...getWebchatProfileFields(),
              accessToken: accessToken ?? undefined,
              parentOrigin: getClientEmbeddingOrigin() ?? undefined,
            } as CreateWebchatMessageRequest,
            headers: accessToken
              ? { Authorization: `Bearer ${accessToken}` }
              : undefined,
          })
        }
      } catch (error) {
        console.error("Failed to send postback:", error)
        get().markMessageFailed(
          clientId,
          refusalMessage(error) || fallbackError,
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
