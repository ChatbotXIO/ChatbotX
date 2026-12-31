import type { WebchatPersistentMenu } from "@chatbotx.io/database/partials"
import type { MessageButtonTemplate } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import ky, { HTTPError } from "ky"
import { createStore } from "zustand/vanilla"
import type { CreateWebchatMessageRequest } from "@/features/messages/schema/mutation"
import type { ListMessagesResponse } from "@/features/messages/schema/query"
import type { MessageResource } from "@/features/messages/schema/resource"
import type { UserResource } from "@/features/users/schema/resource"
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

/** Statuses the server answers with a translated message meant for the visitor. */
const REFUSAL_STATUSES = new Set([403, 429])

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

export const createGuestSessionStore = (
  props: WebchatClientConfig,
  accessToken: string | null = null,
  workspaceLogoUrl?: string,
) => {
  let typingTimeout: ReturnType<typeof setTimeout> | null = null
  // When a timed typing from the server ends; the guest's own message must not
  // cut it short.
  let serverTypingEndsAt = 0

  const clearTypingTimeout = () => {
    if (typingTimeout) {
      clearTimeout(typingTimeout)
      typingTimeout = null
    }
  }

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

    loadMoreMessages: async (guestConversationId: string, perPage: number) => {
      const {
        isLoadMoreMessage,
        hasNextMessagePage,
        nextCursorMessage,
        config,
        accessToken,
      } = get()

      if (isLoadMoreMessage || !hasNextMessagePage) {
        return
      }

      set({ isLoadMoreMessage: true })

      try {
        const params = new URLSearchParams({
          perPage: `${perPage}`,
          cursor: nextCursorMessage ?? "",
          guestConversationId,
          workspaceId: config.workspaceId,
          webchatId: config.id,
        })
        const parentOrigin = getClientEmbeddingOrigin()
        if (parentOrigin) {
          params.set("parentOrigin", parentOrigin)
        }

        const { data, nextCursor } = await ky
          .get<ListMessagesResponse>(
            `/api/guest/messages?${params.toString()}`,
            {
              headers: accessToken
                ? { Authorization: `Bearer ${accessToken}` }
                : undefined,
            },
          )
          .json()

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
