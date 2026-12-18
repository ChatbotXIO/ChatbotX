import { act, cloneElement, StrictMode, useSyncExternalStore } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { MessageInput } from "@/features/messages/components/message-input"
import { SendQueueRunner } from "@/features/messages/components/send-queue-runner"
import {
  COMPOSER_PHASES,
  createComposerDraft,
  setDraftText,
} from "@/features/messages/lib/composer-draft"
import {
  BEGIN_SEND_STATUSES,
  beginSend,
  confirmPart,
  markHandedOff,
} from "@/features/messages/lib/composer-draft-send"
import {
  getComposerDraftStorage,
  recordFromDraft,
} from "@/features/messages/lib/composer-draft-storage"
import {
  AGENT_SEND_CONFIRM_TIMEOUT_MS,
  createSendQueue,
  expireInFlightSend,
  markResendSubmitted,
  type SendQueue,
  settleSend,
} from "@/features/messages/lib/send-queue"
import { useReplyChip } from "@/features/messages/lib/use-composer-attachments"
import type { CreateMessageWithRoutingBypassRequest } from "@/features/messages/schema/mutation"
import {
  discardAllComposerDrafts,
  restartComposerSession,
  useComposerDraftStore,
} from "@/features/messages/store/composer-draft-store"

const createMediaQueryList = (media: string): MediaQueryList =>
  ({
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => true,
    matches: false,
    media,
    onchange: null,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  }) as MediaQueryList

const mocks = vi.hoisted(() => {
  class UploadAbortedError extends Error {}
  class UploadTransferError extends Error {}
  return {
    ids: { next: 1 },
    toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    sendAction: vi.fn(),
    createUpload: vi.fn(),
    putFile: vi.fn(),
    UploadAbortedError,
    UploadTransferError,
    threadControl: { value: null as null | { isLocked: boolean } },
    session: { userId: "user-1" as string | null, isPending: false },
    reloadPage: vi.fn<() => void>(),
    translationSettings: {
      value: undefined as
        | undefined
        | { enabled: boolean; workspaceLanguage: string },
    },
  }
})

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({ toast: mocks.toast }))
vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    createId: vi.fn(() => `${mocks.ids.next++}`),
  }
})
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isExecuting: false }),
}))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    resolver: Parameters<typeof useForm>[0] extends infer Options
      ? Options extends { resolver?: infer Resolver }
        ? Resolver
        : never
      : never,
    options: { formProps: { defaultValues: unknown } },
  ) => ({
    action: {},
    form: useForm({
      defaultValues: options.formProps.defaultValues as never,
      resolver,
    }),
  }),
}))
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: mocks.session.userId
        ? { user: { id: mocks.session.userId } }
        : null,
      isPending: mocks.session.isPending,
    }),
  },
}))
vi.mock("@/features/translation/actions/preview-text.action", () => ({
  previewTranslationAction: vi.fn(),
}))
vi.mock(
  "@/features/translation/actions/update-conversation-state.action",
  () => ({ updateConversationTranslationStateAction: vi.fn() }),
)
vi.mock("@/features/translation/actions/request-messages.action", () => ({
  requestTranslationsAction: vi.fn(),
}))
vi.mock("@/features/translation/hooks/use-translation-settings", () => ({
  useTranslationSettings: () => ({ data: mocks.translationSettings.value }),
  useInvalidateTranslation: () => vi.fn(),
}))
vi.mock("@/features/conversations/actions/disable-bot.action", () => ({
  disableBotAction: { bind: () => "disable-bot" },
}))
vi.mock(
  "@/features/conversations/actions/disable-bot-after-member-reply.action",
  () => ({
    disableBotAfterMemberReplyAction: { bind: () => "disable-bot-after-reply" },
  }),
)
vi.mock("@/features/conversations/hooks/use-thread-control", () => ({
  useThreadControl: () => mocks.threadControl.value,
}))
vi.mock("@/features/messages/actions/create-message.action", () => ({
  createMessageAction: Object.assign(
    (_workspaceId: string, conversationId: string, input: unknown) =>
      mocks.sendAction(conversationId, input),
    { bind: () => "create-message" },
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "1" }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    messagesAPI: {
      createAttachmentUploadAuthenticatedAPI: mocks.createUpload,
    },
  },
}))
vi.mock("@/lib/upload/put-file-with-progress", () => ({
  putFileWithProgress: mocks.putFile,
  UploadAbortedError: mocks.UploadAbortedError,
  UploadTransferError: mocks.UploadTransferError,
}))
vi.mock("@/features/messages/components/composer-tag-grid", () => ({
  ComposerTagGrid: () => null,
}))
vi.mock(
  "@/features/meta-conversions/components/manual-capi-signal-popover",
  () => ({ ManualCapiSignalPopover: () => null }),
)
vi.mock("@/features/messages/components/input-menu", () => ({
  InputMenu: () => null,
  SendFlowDialogTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock(
  "@/features/messages/components/thread-control-locked-composer",
  () => ({
    ThreadControlLockedComposer: () => <p data-testid="locked-notice" />,
  }),
)
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({
    children,
    onSelectMultiple,
  }: {
    children: React.ReactElement<{
      onClick?: React.MouseEventHandler<HTMLElement>
    }>
    onSelectMultiple?: (
      files: {
        id: string
        mimeType: string
        name: string
        url: string
        size: number
      }[],
    ) => void
  }) =>
    cloneElement(children, {
      onClick: () =>
        onSelectMultiple?.([
          {
            id: "900",
            mimeType: "image/png",
            name: "library.png",
            url: "https://example.com/library.png",
            size: 100,
          },
        ]),
    }),
}))
vi.mock("@/features/saved-replies/quick-replies-popover", () => ({
  QuickRepliesPopover: ({
    children,
    onSelect,
  }: {
    children: React.ReactNode
    onSelect: (reply: {
      text: string
      images: {
        mediaLibraryFileId: string
        url: string
        name: string
        mimeType: string
        size: number
      }[]
    }) => void
  }) => (
    <>
      {children}
      <button
        data-testid="saved-reply-with-image"
        onClick={() =>
          onSelect({
            text: "saved text",
            images: [
              {
                mediaLibraryFileId: "700",
                url: "https://example.com/saved.png",
                name: "saved.png",
                mimeType: "image/png",
                size: 100,
              },
            ],
          })
        }
        type="button"
      />
      <button
        data-testid="saved-reply-text-only"
        onClick={() => onSelect({ text: "only text", images: [] })}
        type="button"
      />
    </>
  ),
}))
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    onConfirm,
    onOpenChange,
    title,
  }: {
    open: boolean
    onConfirm: () => void
    onOpenChange: (open: boolean) => void
    title: string
  }) =>
    open ? (
      <div data-testid={`confirm-${title}`}>
        <button data-testid="confirm-yes" onClick={onConfirm} type="button" />
        <button
          data-testid="confirm-no"
          onClick={() => onOpenChange(false)}
          type="button"
        />
      </div>
    ) : null,
}))
vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: () => null,
}))
vi.mock("@/features/messages/components/emoji-picker", () => ({
  default: () => null,
}))

type InboxSendQueue = SendQueue<CreateMessageWithRoutingBypassRequest>
const storeListeners = new Set<() => void>()
let storeVersion = 0
const notifyStore = () => {
  storeVersion += 1
  for (const listener of storeListeners) {
    listener()
  }
}
const conversationOf = (id: string) => ({
  botEnabled: true,
  contactInboxes: [{ channel: "webchat" }],
  id,
  sourceId: null,
  workspaceId: "1",
})
const inboxStore = {
  activeConversationId: "conversation-1",
  appendMessage: vi.fn(),
  markMessagesDeleted: vi.fn(),
  removeMessages: vi.fn(),
  conversations: [] as ReturnType<typeof conversationOf>[],
  isPrivateReply: false,
  markMessageFailed: vi.fn(),
  messages: [] as { clientId: string; contactInboxId: string }[],
  messagesConversationId: null as string | null,
  messagesLoadFailedConversationId: null as string | null,
  replyToMessage: null as { id: string; createdAt: Date } | null,
  sendQueues: {} as Record<string, InboxSendQueue>,
  setReplyToMessage: vi.fn(
    (message: { id: string; createdAt: Date } | null, isPrivate = false) => {
      inboxStore.replyToMessage = message
      inboxStore.isPrivateReply = message ? isPrivate : false
      notifyStore()
    },
  ),
  updateConversation: vi.fn(),
  updateConversationViaMessage: vi.fn(),
  updateSendQueue: (
    conversationId: string,
    update: (queue: InboxSendQueue) => InboxSendQueue,
  ) => {
    inboxStore.sendQueues = {
      ...inboxStore.sendQueues,
      [conversationId]: update(
        inboxStore.sendQueues[conversationId] ??
          createSendQueue<CreateMessageWithRoutingBypassRequest>(),
      ),
    }
    notifyStore()
  },
}
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof inboxStore) => unknown) => {
    useSyncExternalStore(
      (listener) => {
        storeListeners.add(listener)
        return () => storeListeners.delete(listener)
      },
      () => storeVersion,
    )
    return selector(inboxStore)
  },
}))

/** What the message list does when the agent picks a comment to reply to. */
const ReplyPicker = () => {
  const pickReply = useReplyChip(inboxStore.activeConversationId)
  const message = {
    id: "comment-1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  }
  return (
    <>
      <button
        data-testid="pick-reply"
        onClick={() => pickReply(message as never)}
        type="button"
      />
      <button
        data-testid="pick-private"
        onClick={() => pickReply(message as never, true)}
        type="button"
      />
    </>
  )
}

const InboxComposer = () => (
  <>
    <MessageInput />
    <SendQueueRunner />
    <ReplyPicker />
  </>
)

const setTextareaValue = (textarea: HTMLTextAreaElement, value: string) => {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set
  setValue?.call(textarea, value)
  textarea.dispatchEvent(new Event("input", { bubbles: true }))
}

/**
 * Polls an assertion for as long as the test itself may run (the test's own
 * timeout is the bound), so a slow CI worker is not mistaken for a failure
 * the way vi.waitFor's fixed 1 s is.
 */
const WAIT_INTERVAL_MS = 10
const WAIT_TIMEOUT_MS = 4500
const eventually = (assertion: () => void | Promise<void>): Promise<void> =>
  vi.waitFor(assertion, {
    interval: WAIT_INTERVAL_MS,
    timeout: WAIT_TIMEOUT_MS,
  })

/** Reads of the duplicate check still running (see the `arrayBuffer` stand-in). */
const pendingReads = { count: 0 }
const nextMacrotask = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0))
/** Waits until the files just added have been read and their result applied. */
const settleAdds = async (): Promise<void> => {
  await nextMacrotask()
  await eventually(() => expect(pendingReads.count).toBe(0))
  await nextMacrotask()
}

const pngFile = (name: string, bytes: number[]): File =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" })

describe("Inbox composer with files", () => {
  let container: HTMLDivElement
  let root: Root
  let conversationNumber = 0
  let conversationId = ""
  const createdUrls: string[] = []
  const revokedUrls: string[] = []

  const openConversation = (id: string) => {
    if (!inboxStore.conversations.some((item) => item.id === id)) {
      inboxStore.conversations = [
        ...inboxStore.conversations,
        conversationOf(id),
      ]
    }
    inboxStore.activeConversationId = id
    act(() => notifyStore())
  }
  const tiles = () =>
    container.querySelectorAll('[data-testid="composer-attachment-tile"]')
  const click = async (element: Element | null) => {
    if (!element) {
      throw new Error("Expected an element to click")
    }
    await act(async () => {
      element.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })
  }
  /** Until the saved draft is read the composer takes no input. */
  const composerReady = () =>
    eventually(() =>
      expect(container.querySelector("textarea")?.disabled).toBe(false),
    )
  const pickFiles = async (files: File[]) => {
    await composerReady()
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) {
      throw new Error("Expected the file input")
    }
    Object.defineProperty(input, "files", { value: files, configurable: true })
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }))
      await settleAdds()
    })
  }
  const pasteFiles = async (
    files: File[],
    text = "",
    duringPaste?: () => Promise<void>,
    options: { isBlocked?: boolean } = {},
  ) => {
    if (!options.isBlocked) {
      await composerReady()
    }
    const textarea = container.querySelector("textarea")
    if (!textarea) {
      throw new Error("Expected the textarea")
    }
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", {
      value: {
        files,
        items: [],
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
    })
    await act(async () => {
      textarea.dispatchEvent(event)
      await duringPaste?.()
      await settleAdds()
    })
    return event
  }
  const typeText = async (
    text: string,
    options: { isBlocked?: boolean } = {},
  ) => {
    if (!options.isBlocked) {
      await composerReady()
    }
    const textarea = container.querySelector("textarea")
    if (!textarea) {
      throw new Error("Expected the textarea")
    }
    // A browser takes no typing into a disabled box.
    if (textarea.disabled) {
      return
    }
    await act(async () => {
      setTextareaValue(textarea, text)
      await Promise.resolve()
    })
  }
  const setChannel = (channel: string, inboxId?: string) => {
    inboxStore.conversations = inboxStore.conversations.map((item) =>
      item.id === conversationId
        ? {
            ...item,
            contactInboxes: [
              { channel, inboxId, lastIncomingMessageAt: new Date() },
            ] as never,
          }
        : item,
    )
  }
  const queueOf = () => inboxStore.sendQueues[conversationId]
  const settle = (clientId: string, messageId: string, error: string | null) =>
    act(() =>
      inboxStore.updateSendQueue(conversationId, (queue) =>
        settleSend(queue, { clientId, messageId, error }, Date.now()),
      ),
    )
  const lastClientId = () =>
    (mocks.sendAction.mock.calls.at(-1)?.[1] as { clientId: string }).clientId
  const draftOf = () => useComposerDraftStore.getState().drafts[conversationId]
  const buttonWithText = (text: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === text,
    ) ?? null
  const submit = async () => {
    const form = container.querySelector("form")
    if (!form) {
      throw new Error("Expected the form")
    }
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })
  }
  const sendButton = () =>
    container.querySelector<HTMLButtonElement>('button[type="submit"]')

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    window.matchMedia = (media) => createMediaQueryList(media)
    createdUrls.length = 0
    revokedUrls.length = 0
    // jsdom's Blob has no `arrayBuffer`, which the duplicate check reads.
    if (!Blob.prototype.arrayBuffer) {
      Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
        pendingReads.count += 1
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => {
            pendingReads.count -= 1
            resolve(reader.result as ArrayBuffer)
          }
          reader.onerror = () => {
            pendingReads.count -= 1
            reject(reader.error)
          }
          reader.readAsArrayBuffer(this)
        })
      }
    }
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const url = `blob:test/${createdUrls.length}-${(blob as File).name}`
      createdUrls.push(url)
      return url
    })
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url)
    })
    mocks.sendAction.mockReset()
    mocks.sendAction.mockResolvedValue({})
    mocks.createUpload.mockReset()
    mocks.createUpload.mockImplementation(async () => ({
      uploadId: `${5000 + mocks.ids.next++}`,
      uploadUrl: "https://storage.test/put",
      contentType: "image/png",
      expiresAt: new Date().toISOString(),
      maxBytes: 50 * 1024 * 1024,
    }))
    mocks.putFile.mockReset()
    mocks.putFile.mockResolvedValue(undefined)
    mocks.toast.error.mockClear()
    mocks.toast.info.mockClear()
    mocks.toast.warning.mockClear()
    mocks.threadControl.value = null
    mocks.translationSettings.value = undefined
    mocks.session.userId = "user-1"
    mocks.session.isPending = false
    inboxStore.sendQueues = {}
    inboxStore.messages = []
    inboxStore.messagesConversationId = null
    inboxStore.messagesLoadFailedConversationId = null
    inboxStore.isPrivateReply = false
    inboxStore.setReplyToMessage.mockClear()
    inboxStore.replyToMessage = null
    inboxStore.removeMessages.mockClear()
    inboxStore.appendMessage.mockClear()
    inboxStore.updateConversationViaMessage.mockClear()
    mocks.reloadPage.mockReset()
    restartComposerSession(mocks.reloadPage)
    mocks.ids.next = 1
    conversationNumber += 1
    conversationId = `conversation-${conversationNumber}`
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    openConversation(conversationId)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("a pasted picture is added to the tray and the box shows no text", async () => {
    act(() => root.render(<InboxComposer />))

    const event = await pasteFiles([pngFile("a.png", [1, 2, 3])])

    expect(event.defaultPrevented).toBe(true)
    expect(tiles()).toHaveLength(1)
  })

  test("a paste with text and a file pastes the text, as Excel needs", async () => {
    act(() => root.render(<InboxComposer />))

    const event = await pasteFiles([pngFile("cells.png", [1, 2, 3])], "A1\tB1")

    expect(event.defaultPrevented).toBe(false)
    expect(tiles()).toHaveLength(0)
  })

  test("pastes are added one after another and a repeated picture is skipped", async () => {
    act(() => root.render(<InboxComposer />))

    await pasteFiles([pngFile("a.png", [1, 2, 3]), pngFile("b.png", [9, 9, 9])])
    await pasteFiles([pngFile("copy.png", [1, 2, 3])])

    expect(tiles()).toHaveLength(2)
    expect(mocks.toast.info).toHaveBeenCalledWith(
      expect.stringContaining("messages.attachments.duplicateSkipped"),
    )
  })

  test("the paperclip picks several files into the same tray", async () => {
    act(() => root.render(<InboxComposer />))

    await pickFiles([
      pngFile("a.png", [1]),
      pngFile("b.png", [2]),
      pngFile("c.png", [3]),
    ])

    expect(tiles()).toHaveLength(3)
  })

  test("a File Manager pick mixes with pasted files", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await click(
      container.querySelector('[aria-label="mediaLibrary.openMediaLibrary"]'),
    )

    expect(tiles()).toHaveLength(2)
  })

  test("Send uploads each file just before its PUT, then sends the ordered attachments", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await click(
      container.querySelector('[aria-label="mediaLibrary.openMediaLibrary"]'),
    )

    await submit()

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    expect(mocks.putFile).toHaveBeenCalledTimes(1)
    expect(mocks.putFile.mock.calls[0]?.[4]).toBe("image/png")
    const [targetConversation, input] = mocks.sendAction.mock.calls[0] ?? []
    expect(targetConversation).toBe(conversationId)
    expect(input).toMatchObject({
      attachments: [{ uploadId: expect.any(String) }, { mediaFileId: "900" }],
      isBatchPart: true,
    })
  })

  describe("with outgoing translation on for the conversation", () => {
    const turnTranslationOn = () => {
      mocks.translationSettings.value = {
        enabled: true,
        workspaceLanguage: "en",
      }
      inboxStore.conversations = inboxStore.conversations.map((item) =>
        item.id === conversationId
          ? {
              ...item,
              additionalAttributes: {
                translation: { enabledOverride: true, language: "vi" },
              },
            }
          : item,
      )
    }

    test("text with a file is refused before any upload, and the draft is kept", async () => {
      turnTranslationOn()
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await typeText("hello")

      await submit()

      expect(mocks.toast.error).toHaveBeenCalledWith(
        "messages.attachments.translationTextWithFiles",
      )
      expect(mocks.createUpload).not.toHaveBeenCalled()
      expect(mocks.sendAction).not.toHaveBeenCalled()
      expect(tiles()).toHaveLength(1)
      expect(container.querySelector("textarea")?.value).toBe("hello")
    })

    test("files without text are sent", async () => {
      turnTranslationOn()
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])

      await submit()

      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
      expect(mocks.toast.error).not.toHaveBeenCalled()
    })

    const failFirstSendWith = async (text: string) => {
      mocks.sendAction.mockResolvedValueOnce({ serverError: "Send failed" })
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      if (text) {
        await typeText(text)
      }
      await submit()
      await eventually(() =>
        expect(
          container.querySelector('[data-testid="composer-recovery-notice"]'),
        ).not.toBeNull(),
      )
      mocks.toast.error.mockClear()
    }

    test("Send again on a recovery with text is refused once translation applies", async () => {
      await failFirstSendWith("hello")
      turnTranslationOn()
      act(() => root.render(<InboxComposer />))

      await click(buttonWithText("sendAgain"))

      expect(mocks.toast.error).toHaveBeenCalledWith(
        "messages.attachments.translationTextWithFiles",
      )
      expect(mocks.sendAction).toHaveBeenCalledTimes(1)
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).not.toBeNull()
    })

    test("Send again on a comment-reply recovery resends under translation although the live reply refs are empty", async () => {
      setChannel("messenger", "inbox-1")
      inboxStore.replyToMessage = { id: "comment-1", createdAt: new Date() }
      mocks.sendAction.mockResolvedValueOnce({ serverError: "Send failed" })
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await typeText("hello")
      await submit()
      await eventually(() =>
        expect(
          container.querySelector('[data-testid="composer-recovery-notice"]'),
        ).not.toBeNull(),
      )
      expect(mocks.sendAction.mock.calls[0]?.[1]).toMatchObject({
        replyToMessageId: "comment-1",
      })
      inboxStore.replyToMessage = null
      turnTranslationOn()
      act(() => root.render(<InboxComposer />))
      mocks.toast.error.mockClear()

      await click(buttonWithText("sendAgain"))

      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
      expect(mocks.toast.error).not.toHaveBeenCalled()
    })

    test("Send again on a files-only recovery still resends under translation", async () => {
      await failFirstSendWith("")
      turnTranslationOn()
      act(() => root.render(<InboxComposer />))

      await click(buttonWithText("sendAgain"))

      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
      expect(mocks.toast.error).not.toHaveBeenCalled()
    })

    test("with translation off, text with a file is sent", async () => {
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await typeText("hello")

      await submit()

      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
      expect(mocks.toast.error).not.toHaveBeenCalled()
    })
  })

  test("a plain text send is not marked as a batch part", async () => {
    act(() => root.render(<InboxComposer />))
    await typeText("hello")

    await submit()

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    expect(mocks.sendAction.mock.calls[0]?.[1]).not.toHaveProperty(
      "isBatchPart",
    )
  })

  describe("sign-out and the saved draft", () => {
    afterEach(() => vi.restoreAllMocks())
    const record = (text: string) =>
      recordFromDraft(setDraftText(createComposerDraft(), text))
    const gateLoadOf = (target: string) => {
      const gate = Promise.withResolvers<ReturnType<typeof record> | null>()
      vi.spyOn(getComposerDraftStorage(), "load").mockImplementation(
        (identity) =>
          identity.conversationId === target
            ? gate.promise
            : Promise.resolve(null),
      )
      return { gate }
    }

    test("a restore read before a sign-out never brings the old account's draft back", async () => {
      const { gate } = gateLoadOf(conversationId)
      act(() => root.render(<InboxComposer />))

      await act(async () => {
        await discardAllComposerDrafts()
        gate.resolve(record("old account"))
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(draftOf()?.text ?? "").toBe("")
    })

    test("a file still being checked when the account signs out is not added", async () => {
      act(() => root.render(<InboxComposer />))

      await pasteFiles([pngFile("a.png", [1, 2, 3])], "", () =>
        discardAllComposerDrafts(),
      )

      expect(tiles()).toHaveLength(0)
      expect(draftOf()?.attachments ?? []).toHaveLength(0)
    })

    describe("a clear in the middle of a message with files", () => {
      /** Part one is on its way and the parts after it wait behind it. */
      const startTwoPartMessage = async () => {
        setChannel("whatsapp", "42")
        act(() => root.render(<InboxComposer />))
        await pasteFiles([
          pngFile("a.png", [1, 2, 3]),
          pngFile("b.png", [4, 5, 6]),
        ])
        await typeText("caption")
        await submit()
        await eventually(() =>
          expect(mocks.sendAction).toHaveBeenCalledTimes(1),
        )
        expect(queueOf()?.waiting.length).toBeGreaterThan(0)
      }
      const waitsAWhile = () =>
        act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 700))
        })

      test("the tab that signs out sends no further part, and does not reload", async () => {
        await startTwoPartMessage()

        await act(async () => {
          await discardAllComposerDrafts()
        })
        await settle(lastClientId(), "m1", null)
        await waitsAWhile()

        expect(mocks.sendAction).toHaveBeenCalledTimes(1)
        expect(queueOf()?.waiting ?? []).toHaveLength(0)
        expect(mocks.reloadPage).not.toHaveBeenCalled()
        expect(draftOf()).toBeUndefined()
      })

      test("a tab that learns of another tab's clear sends no further part and reloads once", async () => {
        await startTwoPartMessage()

        act(() => {
          getComposerDraftStorage().invalidate()
          getComposerDraftStorage().invalidate()
        })
        await settle(lastClientId(), "m1", null)
        await waitsAWhile()

        expect(mocks.sendAction).toHaveBeenCalledTimes(1)
        expect(queueOf()?.waiting ?? []).toHaveLength(0)
        expect(mocks.reloadPage).toHaveBeenCalledTimes(1)
        expect(draftOf()).toBeUndefined()
      })

      test("once the session ended the browser never asks before leaving, so the reload cannot hang on a prompt", async () => {
        await startTwoPartMessage()
        const before = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(before)
        expect(before.defaultPrevented).toBe(true)

        act(() => getComposerDraftStorage().invalidate())
        const after = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(after)

        expect(after.defaultPrevented).toBe(false)
      })

      test("Send and adding files are disabled while the session is ended, so nothing can hang", async () => {
        act(() => root.render(<InboxComposer />))
        await typeText("typed before the clear")
        expect(sendButton()?.disabled).toBe(false)

        act(() => getComposerDraftStorage().invalidate())

        await eventually(() => expect(sendButton()?.disabled).toBe(true))
        const attach = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Attach file"]',
        )
        expect(attach?.disabled).toBe(true)
        await submit()
        expect(mocks.sendAction).not.toHaveBeenCalled()
      })

      test("after the clear, nothing the agent types or attaches is saved or uploaded by this tab", async () => {
        act(() => root.render(<InboxComposer />))
        act(() => getComposerDraftStorage().invalidate())
        const save = vi.spyOn(getComposerDraftStorage(), "save")

        await pasteFiles([pngFile("a.png", [1, 2, 3])])
        await typeText("typed after the clear")
        await submit()
        await waitsAWhile()

        expect(mocks.putFile).not.toHaveBeenCalled()
        expect(mocks.sendAction).not.toHaveBeenCalled()
        expect(save).not.toHaveBeenCalled()
      })
    })

    test("no part is handed to the queue while the session user is unknown", async () => {
      mocks.session.userId = null
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await submit()
      await eventually(() => expect(mocks.putFile).toHaveBeenCalled())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60))
      })
      expect(mocks.sendAction).not.toHaveBeenCalled()
      expect(draftOf()?.phase).toBe(COMPOSER_PHASES.uploading)

      mocks.session.userId = "user-1"
      act(() => notifyStore())

      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    })
  })

  test("Send is disabled and announces progress while the files upload", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await submit()

    await eventually(() => expect(sendButton()?.disabled).toBe(true))
    expect(sendButton()?.getAttribute("aria-label")).toContain(
      "messages.attachments.uploadingProgress",
    )
    gate.resolve()
    await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
  })

  describe("after the files are handed to the send queue", () => {
    const trayOf = () =>
      container.querySelector('[data-testid="composer-attachment-tray"]')
    const startHandedOffSend = async () => {
      setChannel("whatsapp")
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await typeText("caption")
      await submit()
      // Part 1 is with the server and unanswered: the batch is `sending`.
      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    }

    test("uploading still shows the tray with its progress and Cancel", async () => {
      const gate = Promise.withResolvers<void>()
      mocks.putFile.mockReturnValue(gate.promise)
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await submit()
      await eventually(() => expect(mocks.putFile).toHaveBeenCalled())

      expect(trayOf()?.textContent).toContain("uploadingProgress")
      expect(trayOf()?.textContent).toContain("cancel")
      gate.resolve()
      await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
    })

    test("the tray is gone, the bubble is in the thread and Send waits for the parts", async () => {
      await startHandedOffSend()

      expect(draftOf()?.phase).toBe(COMPOSER_PHASES.sending)
      expect(inboxStore.appendMessage).toHaveBeenCalled()
      expect(trayOf()).toBeNull()
      // Typing works, but Send waits (spinner, no upload label) until the
      // batch's parts are answered.
      await typeText("next")
      expect(container.querySelector("textarea")?.value).toBe("next")
      expect(sendButton()?.disabled).toBe(true)
      expect(sendButton()?.getAttribute("aria-label")).toBe("Send message")
      expect(sendButton()?.querySelector(".animate-spin")).not.toBeNull()
    })

    test("Enter during the batch sends nothing; Send opens once every part is answered", async () => {
      await startHandedOffSend()
      await typeText("later")
      await submit()
      expect(mocks.sendAction).toHaveBeenCalledTimes(1)

      await settle(lastClientId(), "m1", null)
      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
      expect(mocks.sendAction.mock.calls[1]?.[1]).toMatchObject({
        isBatchPart: true,
        attachments: [expect.anything()],
      })
      await settle(lastClientId(), "m2", null)
      await eventually(() =>
        expect(draftOf()?.phase).toBe(COMPOSER_PHASES.editing),
      )
      expect(mocks.sendAction).toHaveBeenCalledTimes(2)
      expect(container.querySelector("textarea")?.value).toBe("later")
      expect(sendButton()?.disabled).toBe(false)
      expect(sendButton()?.querySelector(".animate-spin")).toBeNull()
    })

    test("a new message with files is not possible until the batch ends", async () => {
      await startHandedOffSend()

      expect(
        container
          .querySelector<HTMLButtonElement>('[aria-label="Attach file"]')
          ?.hasAttribute("disabled"),
      ).toBe(true)
    })

    test("a refusal after the hand-off still gives the content back", async () => {
      mocks.sendAction.mockResolvedValueOnce({
        data: { sendRefused: { message: "Window closed" } },
      })
      await startHandedOffSend()

      await eventually(() => expect(tiles()).toHaveLength(1))
      expect(container.querySelector("textarea")?.value).toBe("caption")
      expect(sendButton()?.disabled).toBe(false)
    })
  })

  test("switching conversation mid-upload sends to the customer it started in", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await typeText("for the first customer")
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())

    const other = `${conversationId}-other`
    openConversation(other)
    // The other customer's composer has nothing of the first one's files.
    expect(tiles()).toHaveLength(0)
    await act(async () => {
      gate.resolve()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
    expect(mocks.sendAction.mock.calls[0]?.[0]).toBe(conversationId)
    // And the text typed for the first customer does not follow the agent.
    expect(container.querySelector("textarea")?.value).toBe("")
    // Its optimistic bubble is not drawn in the other customer's thread; the
    // conversation list still learns of it.
    expect(inboxStore.appendMessage).not.toHaveBeenCalled()
    expect(inboxStore.updateConversationViaMessage).toHaveBeenCalledTimes(1)
  })

  test("the tray with Cancel stays above a notice that replaces the composer mid-upload", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())

    mocks.threadControl.value = { isLocked: true }
    act(() => notifyStore())

    expect(
      container.querySelector('[data-testid="locked-notice"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('[data-testid="composer-attachment-tray"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain("cancel")
    gate.resolve()
    await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
  })

  test("Cancel while uploading gives the files and text back and sends nothing", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())

    const cancel = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "cancel",
    )
    await click(cancel ?? null)
    gate.reject(new mocks.UploadAbortedError())

    expect(tiles()).toHaveLength(1)
    expect(sendButton()?.disabled).toBe(false)
    expect(mocks.sendAction).not.toHaveBeenCalled()
  })

  describe("the reply destination of the conversation's draft", () => {
    const comment = () => ({
      id: "comment-1",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      messageType: "incoming",
      type: "comment",
      deletedAt: null,
      clientId: "c",
      contactInboxId: "1",
    })
    const loadThread = (ids: string[]) => {
      inboxStore.messages = ids.map((id) => ({ ...comment(), id }))
      inboxStore.messagesConversationId = conversationId
      act(() => notifyStore())
    }
    const lastRestore = () => inboxStore.setReplyToMessage.mock.calls.at(-1)
    const privateDestination = {
      replyToMessageId: "comment-1",
      replyToMessageCreatedAt: new Date("2026-01-01T00:00:00Z"),
      isPrivateReply: true,
    }
    const identityOf = (id: string) => ({
      userId: "user-1",
      workspaceId: "1",
      conversationId: id,
    })
    const expectPrivateChip = () =>
      expect(lastRestore()).toEqual([
        expect.objectContaining({ id: "comment-1" }),
        true,
      ])
    /** Leaves the conversation: the chat store clears the thread and the chip. */
    const leaveThread = () => {
      inboxStore.replyToMessage = null
      inboxStore.isPrivateReply = false
      inboxStore.messages = []
      inboxStore.messagesConversationId = null
    }
    const cancelPrivateReplyWithFile = async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      inboxStore.replyToMessage = comment()
      inboxStore.isPrivateReply = true
      const gate = Promise.withResolvers<void>()
      mocks.putFile.mockReturnValue(gate.promise)
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await submit()
      await eventually(() => expect(mocks.putFile).toHaveBeenCalled())
      inboxStore.setReplyToMessage.mockClear()
      await click(buttonWithText("cancel"))
      gate.reject(new mocks.UploadAbortedError())
      await eventually(() => expectPrivateChip())
    }

    test("Cancel after a private reply brings the private reply back and keeps it stored", async () => {
      await cancelPrivateReplyWithFile()

      expect(draftOf()?.replyDestination).toMatchObject({
        replyToMessageId: "comment-1",
        isPrivateReply: true,
      })
      expect(tiles()).toHaveLength(1)
    })

    test("after a reload the private reply is restored again, not only the files", async () => {
      await cancelPrivateReplyWithFile()
      await eventually(async () =>
        expect(
          (await getComposerDraftStorage().load(identityOf(conversationId)))
            ?.replyDestination,
        ).toMatchObject({ isPrivateReply: true }),
      )
      const record = await getComposerDraftStorage().load(
        identityOf(conversationId),
      )
      if (!record) {
        throw new Error("expected a saved draft")
      }
      act(() => root.unmount())
      leaveThread()
      useComposerDraftStore.getState().reset()
      conversationNumber += 1
      conversationId = `conversation-${conversationNumber}`
      openConversation(conversationId)
      setChannel("messenger", "inbox-1")
      await getComposerDraftStorage().save(identityOf(conversationId), record)
      root = createRoot(container)
      inboxStore.setReplyToMessage.mockClear()
      act(() => root.render(<InboxComposer />))
      expect(sendButton()?.disabled).toBe(true)

      loadThread(["comment-1"])

      await eventually(() => expectPrivateChip())
      expect(tiles()).toHaveLength(1)
      expect(draftOf()?.replyDestination).toMatchObject({
        isPrivateReply: true,
      })
    })

    test("switching conversation and coming back restores the private reply", async () => {
      await cancelPrivateReplyWithFile()
      const first = conversationId
      conversationNumber += 1
      const other = `conversation-${conversationNumber}`
      leaveThread()
      openConversation(other)
      inboxStore.setReplyToMessage.mockClear()

      conversationId = first
      openConversation(first)
      loadThread(["comment-1"])

      await eventually(() => expectPrivateChip())
      expect(draftOf()?.replyDestination).toMatchObject({
        isPrivateReply: true,
      })
    })

    test("a restored text-only draft gets its reply back too", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))
      loadThread(["comment-1"])

      await eventually(() => expectPrivateChip())
      expect(draftOf()?.text).toBe("kept")
    })

    test("a thread pick of the latest comment does not override the stored destination", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))
      loadThread(["comment-0", "comment-1"])
      // What the message list does once per visit.
      act(() => inboxStore.setReplyToMessage({ ...comment(), id: "comment-0" }))

      await eventually(() => expectPrivateChip())
      expect(inboxStore.replyToMessage?.id).toBe("comment-1")
    })

    test("Send waits while the stored destination is not on the chip yet", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        attachments: [
          {
            kind: "library",
            id: "55",
            url: "https://example.com/kept.png",
            name: "kept.png",
            mimeType: "image/png",
            size: 10,
          },
        ],
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))

      expect(sendButton()?.disabled).toBe(true)
      loadThread(["comment-1"])
      await eventually(() => expect(sendButton()?.disabled).toBe(false))
    })

    test("clearing the chip clears the stored destination", async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      inboxStore.replyToMessage = comment()
      inboxStore.isPrivateReply = true
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))
      await composerReady()

      await click(container.querySelector('[aria-label="Clear reply"]'))

      expect(inboxStore.replyToMessage).toBeNull()
      expect(draftOf()?.replyDestination).toBeNull()
    })

    test("changing the chip through the composer's reply hook stores the new destination", async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      act(() => root.render(<InboxComposer />))
      await composerReady()

      await click(container.querySelector('[data-testid="pick-reply"]'))
      expect(draftOf()?.replyDestination).toMatchObject({
        replyToMessageId: "comment-1",
        isPrivateReply: false,
      })

      await click(container.querySelector('[data-testid="pick-private"]'))
      expect(draftOf()?.replyDestination).toMatchObject({
        replyToMessageId: "comment-1",
        isPrivateReply: true,
      })
    })

    test("sending a text-only message clears the stored destination", async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      inboxStore.replyToMessage = comment()
      inboxStore.isPrivateReply = true
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))
      await typeText("hello")

      await submit()

      await eventually(() => expect(inboxStore.replyToMessage).toBeNull())
      expect(draftOf()?.replyDestination).toBeNull()
    })

    test("starting a send with files hands the destination to the batch", async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      inboxStore.replyToMessage = comment()
      inboxStore.isPrivateReply = true
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        replyDestination: privateDestination,
      })
      mocks.putFile.mockReturnValue(new Promise(() => undefined))
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])

      await submit()

      expect(draftOf()?.replyDestination).toBeNull()
      expect(draftOf()?.batch?.target.fields.isPrivateReply).toBe(true)
    })

    test("a refusal that gives the files back brings the private reply back", async () => {
      setChannel("messenger", "inbox-1")
      loadThread(["comment-1"])
      inboxStore.replyToMessage = comment()
      inboxStore.isPrivateReply = true
      mocks.sendAction.mockResolvedValueOnce({
        data: { sendRefused: { message: "Window closed" } },
      })
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      inboxStore.setReplyToMessage.mockClear()
      await submit()

      await eventually(() => expectPrivateChip())
      expect(draftOf()?.replyDestination).toMatchObject({
        isPrivateReply: true,
      })
    })

    const libraryFile = {
      kind: "library" as const,
      id: "55",
      url: "https://example.com/kept.png",
      name: "kept.png",
      mimeType: "image/png",
      size: 10,
    }
    const recoveryNotice = () =>
      container.querySelector('[data-testid="composer-recovery-notice"]')
    const expectDraftDropped = () => {
      expect(draftOf()?.text).toBe("")
      expect(draftOf()?.attachments).toEqual([])
      expect(draftOf()?.replyDestination).toBeNull()
      expect(draftOf()?.recovery).toBeNull()
      expect(recoveryNotice()).toBeNull()
    }

    test("a replied message that is not in the loaded thread drops the unsent content with its destination", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        attachments: [libraryFile],
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))

      loadThread(["comment-9"])

      await eventually(() => expect(draftOf()?.replyDestination).toBeNull())
      expectDraftDropped()
      expect(container.querySelector("textarea")?.value).toBe("")
      expect(tiles()).toHaveLength(0)
      expect(inboxStore.setReplyToMessage).not.toHaveBeenCalled()
      await typeText("fresh")
      expect(sendButton()?.disabled).toBe(false)
    })

    test("when the messages never load the unsent content is dropped and Send is not stuck", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))
      expect(draftOf()?.replyDestination).not.toBeNull()

      inboxStore.messagesLoadFailedConversationId = conversationId
      act(() => notifyStore())

      await eventually(() => expect(draftOf()?.replyDestination).toBeNull())
      expectDraftDropped()
      await typeText("fresh")
      expect(sendButton()?.disabled).toBe(false)
    })

    test("while a recovery waits the destination and content stay, and are dropped once it is free", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
        recovery: {
          text: "maybe sent",
          attachments: [],
          target: {
            channel: "messenger",
            kind: "message",
            isReview: false,
            fields: { replyToMessageId: "comment-2" },
          },
        },
      })
      act(() => root.render(<InboxComposer />))

      loadThread(["comment-9"])
      await nextMacrotask()

      expect(draftOf()?.replyDestination).toMatchObject({
        replyToMessageId: "comment-1",
      })
      expect(draftOf()?.text).toBe("kept")
      expect(sendButton()?.disabled).toBe(true)

      act(() =>
        useComposerDraftStore
          .getState()
          .updateDraft(conversationId, (draft) => ({
            ...draft,
            recovery: null,
          })),
      )

      await eventually(() => expect(draftOf()?.replyDestination).toBeNull())
      expectDraftDropped()
    })

    test("a replied message that is in the loaded thread keeps its content and gets its chip back", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        text: "kept",
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))

      loadThread(["comment-1"])

      await eventually(() => expectPrivateChip())
      expect(draftOf()?.text).toBe("kept")
      expect(draftOf()?.recovery).toBeNull()
    })

    describe("the composer is not editable until the saved draft is read", () => {
      const savePrivateDraft = async () => {
        setChannel("messenger", "inbox-1")
        await getComposerDraftStorage().save(
          identityOf(conversationId),
          recordFromDraft({
            ...createComposerDraft(),
            text: "PRIVATE ACCOUNT DETAILS",
            replyDestination: privateDestination,
          }),
        )
      }
      const textarea = () => container.querySelector("textarea")
      const expectNothingLeaksPublicly = () => {
        for (const call of mocks.sendAction.mock.calls) {
          const input = call[1] as { text?: string; isPrivateReply?: boolean }
          expect(
            input.text?.includes("PRIVATE ACCOUNT DETAILS") &&
              input.isPrivateReply !== true,
          ).toBeFalsy()
        }
      }

      test("while the session user is pending nothing can be typed, picked or attached, then the saved private reply comes back as it was", async () => {
        await savePrivateDraft()
        mocks.session.userId = null
        mocks.session.isPending = true
        loadThread(["comment-1"])
        act(() => root.render(<InboxComposer />))

        expect(textarea()?.disabled).toBe(true)
        expect(sendButton()?.disabled).toBe(true)
        await click(container.querySelector('[data-testid="pick-reply"]'))
        await click(container.querySelector('[data-testid="pick-private"]'))
        expect(inboxStore.replyToMessage).toBeNull()
        expect(draftOf()?.replyDestination ?? null).toBeNull()
        await typeText("public text", { isBlocked: true })
        expect(draftOf()?.text ?? "").toBe("")
        await pasteFiles([pngFile("a.png", [1, 2, 3])], "", undefined, {
          isBlocked: true,
        })
        expect(tiles()).toHaveLength(0)
        for (const button of Array.from(
          container.querySelectorAll('button[aria-label="Attach file"]'),
        )) {
          expect((button as HTMLButtonElement).disabled).toBe(true)
        }

        mocks.session.userId = "user-1"
        mocks.session.isPending = false
        act(() => root.render(<InboxComposer />))

        await eventually(() => expectPrivateChip())
        await eventually(() =>
          expect(textarea()?.value).toBe("PRIVATE ACCOUNT DETAILS"),
        )
        expect(textarea()?.disabled).toBe(false)
        expect(draftOf()?.recovery ?? null).toBeNull()
        await eventually(() => expect(sendButton()?.disabled).toBe(false))
        await submit()
        await nextMacrotask()
        expect(mocks.sendAction).toHaveBeenCalledTimes(1)
        expect(mocks.sendAction.mock.calls[0]?.[1]).toMatchObject({
          text: "PRIVATE ACCOUNT DETAILS",
          isPrivateReply: true,
        })
        expectNothingLeaksPublicly()
      })

      test("while the saved draft is being read Reply and typing do nothing", async () => {
        await savePrivateDraft()
        const gate = Promise.withResolvers<null>()
        vi.spyOn(getComposerDraftStorage(), "load").mockReturnValue(
          gate.promise,
        )
        loadThread(["comment-1"])
        act(() => root.render(<InboxComposer />))

        expect(textarea()?.disabled).toBe(true)
        await click(container.querySelector('[data-testid="pick-reply"]'))
        await typeText("public text", { isBlocked: true })
        expect(inboxStore.replyToMessage).toBeNull()
        expect(draftOf()?.text ?? "").toBe("")

        await act(async () => {
          gate.resolve(null)
          await nextMacrotask()
        })
        await eventually(() => expect(textarea()?.disabled).toBe(false))
        await click(container.querySelector('[data-testid="pick-reply"]'))
        expect(inboxStore.replyToMessage?.id).toBe("comment-1")
        vi.restoreAllMocks()
      })

      test("an unusable storage unblocks the composer, memory only", async () => {
        vi.spyOn(getComposerDraftStorage(), "load").mockRejectedValue(
          new Error("storage unusable"),
        )
        loadThread(["comment-1"])
        act(() => root.render(<InboxComposer />))

        await eventually(() => expect(textarea()?.disabled).toBe(false))
        await typeText("typed in memory")
        expect(draftOf()?.text).toBe("typed in memory")
        vi.restoreAllMocks()
      })

      test("a session that resolves to no user unblocks the composer", async () => {
        mocks.session.userId = null
        mocks.session.isPending = true
        act(() => root.render(<InboxComposer />))
        expect(textarea()?.disabled).toBe(true)

        mocks.session.isPending = false
        act(() => root.render(<InboxComposer />))

        await eventually(() => expect(textarea()?.disabled).toBe(false))
        await typeText("typed in memory")
        expect(draftOf()?.text).toBe("typed in memory")
      })
    })

    test("a saved private reply is never sent publicly when the user arrives late, after the agent replied publicly", async () => {
      setChannel("messenger", "inbox-1")
      await getComposerDraftStorage().save(
        identityOf(conversationId),
        recordFromDraft({
          ...createComposerDraft(),
          text: "private text",
          replyDestination: privateDestination,
        }),
      )
      mocks.session.userId = null
      loadThread(["comment-1"])
      act(() => root.render(<InboxComposer />))
      await click(container.querySelector('[data-testid="pick-reply"]'))
      await typeText("public text")

      mocks.session.userId = "user-1"
      act(() => root.render(<InboxComposer />))

      await eventually(() =>
        expect(draftOf()?.recovery).toMatchObject({
          text: "private text",
          target: { fields: { isPrivateReply: true } },
        }),
      )
      expect(draftOf()).toMatchObject({
        text: "public text",
        replyDestination: { isPrivateReply: false },
      })
      await submit()
      await nextMacrotask()
      for (const call of mocks.sendAction.mock.calls) {
        const input = call[1] as { text?: string; isPrivateReply?: boolean }
        expect(
          input.text?.includes("private text") && input.isPrivateReply !== true,
        ).toBeFalsy()
      }
    })

    test("a destination without content is dropped when its message is gone", async () => {
      setChannel("messenger", "inbox-1")
      useComposerDraftStore.getState().setDraft(conversationId, {
        ...createComposerDraft(),
        replyDestination: privateDestination,
      })
      act(() => root.render(<InboxComposer />))

      loadThread(["comment-9"])

      await eventually(() => expect(draftOf()?.replyDestination).toBeNull())
      expect(draftOf()?.recovery).toBeNull()
      expect(sendButton()?.disabled).toBe(true)
    })

    test("a draft saved before the destination existed loads without a chip", async () => {
      setChannel("messenger", "inbox-1")
      await getComposerDraftStorage().save(
        identityOf(conversationId),
        recordFromDraft({ ...createComposerDraft(), text: "old" }),
      )
      act(() => root.render(<InboxComposer />))
      loadThread(["comment-1"])

      await eventually(() =>
        expect(container.querySelector("textarea")?.value).toBe("old"),
      )
      expect(draftOf()?.replyDestination).toBeNull()
      expect(inboxStore.setReplyToMessage).not.toHaveBeenCalled()
    })
  })

  test("a failed upload shows Retry and retrying uploads only that file", async () => {
    mocks.putFile.mockRejectedValueOnce(new mocks.UploadTransferError())
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() =>
      expect(container.querySelector('[data-status="failed"]')).not.toBeNull(),
    )

    await click(container.querySelector('[data-status="failed"] button'))

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    expect(mocks.putFile).toHaveBeenCalledTimes(2)
  })

  test("removing a file takes it out at once, without a confirmation", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await click(container.querySelector('[aria-label^="remove"]'))

    expect(tiles()).toHaveLength(0)
    expect(
      container.querySelector('[data-testid="composer-attachment-tray"]'),
    ).toBeNull()
  })

  test("preview URLs are revoked on remove and on unmount", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3]), pngFile("b.png", [4, 5, 6])])
    expect(createdUrls).toHaveLength(2)

    await click(container.querySelector('[aria-label^="remove"]'))
    expect(revokedUrls).toHaveLength(1)

    act(() => root.unmount())
    expect(revokedUrls).toHaveLength(2)
    root = createRoot(container)
  })

  test("a saved reply with images asks before dropping unsent local files", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await click(
      container.querySelector('[data-testid="saved-reply-with-image"]'),
    )
    expect(
      container.querySelector('[data-testid^="confirm-messages"]'),
    ).not.toBeNull()
    expect(tiles()).toHaveLength(1)

    await click(container.querySelector('[data-testid="confirm-yes"]'))

    expect(tiles()).toHaveLength(1)
    expect(
      container
        .querySelector('[data-testid="composer-attachment-tile"] img')
        ?.getAttribute("src"),
    ).toBe("https://example.com/saved.png")
    expect(container.querySelector("textarea")?.value).toBe("saved text")
  })

  test("declining the replacement keeps the files and the text", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await click(
      container.querySelector('[data-testid="saved-reply-with-image"]'),
    )
    await click(container.querySelector('[data-testid="confirm-no"]'))

    expect(tiles()).toHaveLength(1)
    expect(container.querySelector("textarea")?.value).toBe("")
  })

  test("a text-only saved reply leaves the tray alone", async () => {
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    await click(
      container.querySelector('[data-testid="saved-reply-text-only"]'),
    )

    expect(container.querySelector('[data-testid^="confirm-"]')).toBeNull()
    expect(tiles()).toHaveLength(1)
    expect(container.querySelector("textarea")?.value).toBe("only text")
  })

  test("a send the server answers with an error asks Discard or Send again, and sending again reuses the uploads", async () => {
    mocks.sendAction.mockResolvedValueOnce({ serverError: "Send failed" })
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() =>
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).not.toBeNull(),
    )
    expect(sendButton()?.disabled).toBe(true)
    const firstUpload = mocks.sendAction.mock.calls[0]?.[1]

    const again = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "sendAgain",
    )
    await click(again ?? null)

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
    expect(mocks.sendAction.mock.calls[1]?.[1]).toMatchObject({
      attachments: (firstUpload as { attachments: unknown }).attachments,
    })
    // The file was uploaded once only.
    expect(mocks.putFile).toHaveBeenCalledTimes(1)
  })

  test("alreadyUsed is never retried: the agent is asked", async () => {
    mocks.sendAction.mockResolvedValueOnce({
      data: {
        attachmentUploadInvalid: { uploadId: "5", reason: "alreadyUsed" },
      },
    })
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()

    await eventually(() =>
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).not.toBeNull(),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mocks.sendAction).toHaveBeenCalledTimes(1)
  })

  test("alreadyUsed keeps the claimed upload: Send again sends the same id and uploads nothing new", async () => {
    mocks.sendAction.mockImplementationOnce(
      async (
        _conversationId: string,
        input: CreateMessageWithRoutingBypassRequest,
      ) => ({
        data: {
          attachmentUploadInvalid: {
            uploadId: (input.attachments?.[0] as { uploadId: string }).uploadId,
            reason: "alreadyUsed",
          },
        },
      }),
    )
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() =>
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).not.toBeNull(),
    )
    const firstAttachments = (
      mocks.sendAction.mock.calls[0]?.[1] as { attachments: unknown }
    ).attachments

    await click(buttonWithText("sendAgain"))

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
    expect(mocks.sendAction.mock.calls[1]?.[1]).toMatchObject({
      attachments: firstAttachments,
    })
    expect(mocks.createUpload).toHaveBeenCalledTimes(1)
    expect(mocks.putFile).toHaveBeenCalledTimes(1)
  })

  test("an expired upload (notUploaded) uploads the file again and sends", async () => {
    mocks.sendAction.mockImplementationOnce(
      async (
        _conversationId: string,
        input: CreateMessageWithRoutingBypassRequest,
      ) => ({
        data: {
          attachmentUploadInvalid: {
            uploadId: (input.attachments?.[0] as { uploadId: string }).uploadId,
            reason: "notUploaded",
          },
        },
      }),
    )
    // The file is uploaded again, then the second send arrives: awaiting that
    // exact call needs no polling that a loaded CI worker could outlast.
    const secondSend = Promise.withResolvers<void>()
    mocks.sendAction.mockImplementation(() => {
      secondSend.resolve()
      return Promise.resolve({})
    })
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()

    await secondSend.promise
    expect(mocks.sendAction).toHaveBeenCalledTimes(2)
    expect(mocks.putFile).toHaveBeenCalledTimes(2)
    expect(
      container.querySelector('[data-testid="composer-recovery-notice"]'),
    ).toBeNull()
  })

  test("a second notUploaded for the same file gives the message back instead of uploading again", async () => {
    mocks.sendAction.mockImplementation(
      async (
        _conversationId: string,
        input: CreateMessageWithRoutingBypassRequest,
      ) => ({
        data: {
          attachmentUploadInvalid: {
            uploadId: (input.attachments?.[0] as { uploadId: string }).uploadId,
            reason: "notUploaded",
          },
        },
      }),
    )
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(2))
    await eventually(() => expect(draftOf()?.batch).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mocks.sendAction).toHaveBeenCalledTimes(2)
    expect(mocks.putFile).toHaveBeenCalledTimes(2)
    expect(mocks.toast.error).toHaveBeenCalledWith(
      expect.stringContaining("messages.attachments.uploadInvalid.notUploaded"),
    )
    expect(draftOf()?.attachments).toHaveLength(1)
    expect(
      container.querySelector('[data-testid="composer-recovery-notice"]'),
    ).toBeNull()
  })

  test("a refusal the server proves (4xx) gives the files back without a notice", async () => {
    mocks.sendAction.mockResolvedValueOnce({
      data: { sendRefused: { message: "Window closed" } },
    })
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()

    await eventually(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Window closed"),
    )
    expect(tiles()).toHaveLength(1)
    expect(
      container.querySelector('[data-testid="composer-recovery-notice"]'),
    ).toBeNull()
  })

  test("the saved draft comes back when the composer opens (reload)", async () => {
    const identity = {
      userId: "user-1",
      workspaceId: "1",
      conversationId,
    }
    const saved = createComposerDraft()
    await getComposerDraftStorage().save(
      identity,
      recordFromDraft({
        ...saved,
        text: "kept text",
        attachments: [
          {
            kind: "library",
            id: "55",
            url: "https://example.com/kept.png",
            name: "kept.png",
            mimeType: "image/png",
            size: 10,
          },
        ],
      }),
    )

    act(() => root.render(<InboxComposer />))

    await eventually(() => {
      expect(tiles()).toHaveLength(1)
      expect(container.querySelector("textarea")?.value).toBe("kept text")
    })
  })

  test("the batch is on disk before the first part is sent", async () => {
    const save = vi.spyOn(getComposerDraftStorage(), "save")
    try {
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await submit()
      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
      const withBatch = save.mock.calls.findIndex(
        ([, record]) => record.batch?.parts != null,
      )
      expect(withBatch).toBeGreaterThanOrEqual(0)
      expect(save.mock.invocationCallOrder[withBatch]).toBeLessThan(
        mocks.sendAction.mock.invocationCallOrder[0] ?? 0,
      )
    } finally {
      save.mockRestore()
    }
  })

  test("Send is refused with the channel's reason and nothing is uploaded", async () => {
    inboxStore.conversations = inboxStore.conversations.map((item) =>
      item.id === conversationId
        ? { ...item, contactInboxes: [{ channel: "threads" }] }
        : item,
    )
    act(() => root.render(<InboxComposer />))

    await pasteFiles([pngFile("a.png", [1, 2, 3])])

    // Threads takes no files at all: refused when added, with its name.
    expect(tiles()).toHaveLength(0)
    expect(mocks.toast.error).toHaveBeenCalled()
    expect(mocks.createUpload).not.toHaveBeenCalled()
  })

  describe("a message that goes out in several parts", () => {
    // WhatsApp sends the text, then each file, as its own message.
    const startThreePartSend = async (text: string) => {
      setChannel("whatsapp")
      act(() => root.render(<InboxComposer />))
      await pasteFiles([
        pngFile("a.png", [1, 2, 3]),
        pngFile("b.png", [4, 5, 6]),
      ])
      await typeText(text)
      await submit()
      await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    }
    const nextPart = async (calls: number) => {
      await eventually(() =>
        expect(mocks.sendAction).toHaveBeenCalledTimes(calls),
      )
    }

    test("the text goes only in the first part; a part the channel failed holds the rest until Continue", async () => {
      await startThreePartSend("caption")
      const first = mocks.sendAction.mock.calls[0]?.[1] as {
        text?: string
        attachments?: unknown
      }
      expect(first.text).toBe("caption")
      expect(first.attachments).toBeUndefined()

      await settle(lastClientId(), "m1", null)
      await nextPart(2)
      const second = mocks.sendAction.mock.calls[1]?.[1] as {
        text?: string
        attachments?: unknown[]
      }
      expect(second.text).toBeUndefined()
      expect(second.attachments).toHaveLength(1)

      await settle(lastClientId(), "m2", "boom")
      await eventually(() =>
        expect(container.textContent).toContain("messages.sendQueue.failed"),
      )
      // The rest waits: nothing goes on by itself, and the batch is still open.
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(mocks.sendAction).toHaveBeenCalledTimes(2)
      expect(draftOf()?.phase).toBe(COMPOSER_PHASES.sending)

      await act(async () => {
        buttonWithText("messages.sendQueue.continue")?.dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        )
        await Promise.resolve()
      })
      await nextPart(3)
      // Part 2 was not sent again.
      const files = mocks.sendAction.mock.calls.map(([, input]) =>
        JSON.stringify((input as { attachments?: unknown }).attachments),
      )
      expect(new Set(files).size).toBe(3)
    })

    test("resending the failed part by hand lets the rest go, and finishing the last part ends the batch", async () => {
      await startThreePartSend("caption")
      await settle(lastClientId(), "m1", null)
      await nextPart(2)
      const failedClientId = lastClientId()
      await settle(failedClientId, "m2", "boom")
      await eventually(() => expect(queueOf()?.holdReason).toBe("failed"))

      // The bubble's Resend sends that one message again (not the others).
      act(() =>
        inboxStore.updateSendQueue(conversationId, (queue) =>
          markResendSubmitted(
            queue,
            { messageId: "m2", clientId: failedClientId },
            Date.now(),
          ),
        ),
      )
      await settle("resend", "m2", null)
      await nextPart(3)
      await settle(lastClientId(), "m3", null)

      await eventually(() => expect(draftOf()?.batch).toBeNull())
      expect(draftOf()?.phase).toBe(COMPOSER_PHASES.editing)
      expect(mocks.sendAction).toHaveBeenCalledTimes(3)
      expect(tiles()).toHaveLength(0)
    })

    test("a refusal returns only the unsent parts, lifts the hold, and puts the returned text in front of the new text", async () => {
      mocks.sendAction.mockResolvedValueOnce({
        data: { sendRefused: { message: "Window closed" } },
      })
      await startThreePartSend("caption")
      await eventually(() =>
        expect(mocks.toast.error).toHaveBeenCalledWith("Window closed"),
      )

      // Nothing was accepted, so the whole message is back: both files and the text.
      await eventually(() => expect(tiles()).toHaveLength(2))
      expect(container.querySelector("textarea")?.value).toBe("caption")
      expect(queueOf()?.holdReason ?? null).toBeNull()
      expect(queueOf()?.waiting ?? []).toHaveLength(0)
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).toBeNull()
      expect(sendButton()?.disabled).toBe(false)
    })

    test("a refusal after the text was accepted gives back only the files not sent; text typed meanwhile stays", async () => {
      await startThreePartSend("caption")
      await settle(lastClientId(), "m1", null)
      await typeText("new thought")
      mocks.sendAction.mockResolvedValueOnce({
        data: { sendRefused: { message: "Window closed" } },
      })
      await nextPart(2)

      await eventually(() => expect(tiles()).toHaveLength(2))
      // The first part's text was delivered: it does not come back.
      expect(container.querySelector("textarea")?.value).toBe("new thought")
      expect(queueOf()?.waiting ?? []).toHaveLength(0)
    })

    test("returned text goes in front of what was typed meanwhile, on a new line", async () => {
      mocks.sendAction.mockResolvedValueOnce({
        data: { sendRefused: { message: "Window closed" } },
      })
      setChannel("whatsapp")
      act(() => root.render(<InboxComposer />))
      await pasteFiles([pngFile("a.png", [1, 2, 3])])
      await typeText("caption")
      // Held at the gate so the agent can type before the refusal arrives.
      const gate = Promise.withResolvers<void>()
      mocks.putFile.mockReturnValue(gate.promise)
      await submit()
      await eventually(() => expect(mocks.putFile).toHaveBeenCalled())
      await typeText("typed meanwhile")
      gate.resolve()

      await eventually(() =>
        expect(container.querySelector("textarea")?.value).toBe(
          "caption\ntyped meanwhile",
        ),
      )
      expect(tiles()).toHaveLength(1)
    })

    test("a part with no answer for 30 s asks the agent and returns only the unconfirmed parts", async () => {
      await startThreePartSend("caption")
      await settle(lastClientId(), "m1", null)
      await nextPart(2)

      act(() =>
        inboxStore.updateSendQueue(conversationId, (queue) =>
          expireInFlightSend(
            queue,
            Date.now() + AGENT_SEND_CONFIRM_TIMEOUT_MS + 1,
          ),
        ),
      )

      await eventually(() =>
        expect(
          container.querySelector('[data-testid="composer-recovery-notice"]'),
        ).not.toBeNull(),
      )
      // Parts 2 and 3 (one file each) may have been sent; the text part was confirmed.
      expect(draftOf()?.recovery?.attachments).toHaveLength(2)
      expect(draftOf()?.recovery?.text).toBe("")
      expect(queueOf()?.holdReason ?? null).toBeNull()
      expect(mocks.sendAction).toHaveBeenCalledTimes(2)
    })

    test("leaving the Inbox after part 1 was submitted never submits part 2", async () => {
      await startThreePartSend("caption")

      await act(async () => {
        root.unmount()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      root = createRoot(container)
      act(() =>
        inboxStore.updateSendQueue(conversationId, (queue) =>
          settleSend(
            queue,
            { clientId: lastClientId(), messageId: "m1", error: null },
            Date.now(),
          ),
        ),
      )
      await new Promise((resolve) => setTimeout(resolve, 700))

      expect(mocks.sendAction).toHaveBeenCalledTimes(1)
      // What may have reached the customer comes back as a message to confirm.
      expect(draftOf()?.recovery?.attachments.length).toBeGreaterThan(0)
      expect(draftOf()?.batch).toBeNull()
    })
  })

  test("leaving the Inbox aborts a running upload and keeps the files in the draft", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())
    const signal = mocks.putFile.mock.calls[0]?.[3] as AbortSignal
    expect(signal.aborted).toBe(false)

    await act(async () => {
      root.unmount()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    root = createRoot(container)

    expect(signal.aborted).toBe(true)
    expect(draftOf()?.batch).toBeNull()
    expect(draftOf()?.attachments).toHaveLength(1)
    expect(mocks.sendAction).not.toHaveBeenCalled()
    gate.reject(new mocks.UploadAbortedError())
  })

  test("another runner mounting in the same commit does not cancel the first runner's leave", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    const Panes = ({ runner }: { runner: string }) => (
      <>
        <MessageInput />
        {runner === "first" && <SendQueueRunner />}
        {runner === "second" && <SendQueueRunner />}
      </>
    )
    act(() => root.render(<Panes runner="first" />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())
    const signal = mocks.putFile.mock.calls[0]?.[3] as AbortSignal

    act(() => root.render(<Panes runner="second" />))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(signal.aborted).toBe(true)
    expect(draftOf()?.batch).toBeNull()
    expect(draftOf()?.attachments).toHaveLength(1)
    expect(mocks.sendAction).not.toHaveBeenCalled()
    gate.reject(new mocks.UploadAbortedError())
  })

  test("a StrictMode double mount neither uploads twice nor leaves the Inbox", async () => {
    act(() =>
      root.render(
        <StrictMode>
          <InboxComposer />
        </StrictMode>,
      ),
    )
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()

    await eventually(() => expect(mocks.sendAction).toHaveBeenCalledTimes(1))
    expect(mocks.createUpload).toHaveBeenCalledTimes(1)
    expect(mocks.putFile).toHaveBeenCalledTimes(1)
    const signal = mocks.putFile.mock.calls[0]?.[3] as AbortSignal
    expect(signal.aborted).toBe(false)
    expect(draftOf()?.recovery ?? null).toBeNull()
  })

  test("never more than 3 files upload at the same time", async () => {
    let active = 0
    let peak = 0
    const gates: PromiseWithResolvers<void>[] = []
    mocks.putFile.mockImplementation(async () => {
      const gate = Promise.withResolvers<void>()
      gates.push(gate)
      active += 1
      peak = Math.max(peak, active)
      await gate.promise
      active -= 1
    })
    act(() => root.render(<InboxComposer />))
    await pasteFiles(
      [1, 2, 3, 4, 5].map((n) => pngFile(`f${n}.png`, [n, n + 1])),
    )
    await submit()

    await eventually(() => expect(mocks.putFile).toHaveBeenCalledTimes(3))
    expect(peak).toBe(3)
    await act(async () => {
      gates[0]?.resolve()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await eventually(() => expect(mocks.putFile).toHaveBeenCalledTimes(4))
    expect(peak).toBe(3)
    for (const gate of gates) {
      gate.resolve()
    }
    await eventually(() => expect(mocks.putFile).toHaveBeenCalledTimes(5))
    for (const gate of gates) {
      gate.resolve()
    }
    await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
    expect(peak).toBeLessThanOrEqual(3)
  })

  test("the browser asks before closing the tab while files upload", async () => {
    const gate = Promise.withResolvers<void>()
    mocks.putFile.mockReturnValue(gate.promise)
    act(() => root.render(<InboxComposer />))
    await pasteFiles([pngFile("a.png", [1, 2, 3])])
    await submit()
    await eventually(() => expect(mocks.putFile).toHaveBeenCalled())

    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    gate.resolve()
    await eventually(() => expect(mocks.sendAction).toHaveBeenCalled())
  })

  test("the browser asks before closing the tab while a message waits in the queue", async () => {
    act(() => root.render(<InboxComposer />))
    await typeText("1")
    await submit()
    await typeText("2")
    await submit()
    expect(mocks.sendAction).toHaveBeenCalledTimes(1)

    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  test("a reload halfway restores only the unconfirmed parts, with the notice", async () => {
    const library = (id: string) => ({
      kind: "library" as const,
      id,
      url: `https://example.com/${id}.png`,
      name: `${id}.png`,
      mimeType: "image/png",
      size: 10,
    })
    const target = {
      channel: "whatsapp" as const,
      kind: "message" as const,
      isReview: false,
      fields: {},
    }
    const started = beginSend(
      {
        ...createComposerDraft(),
        text: "caption",
        attachments: [library("11"), library("12")],
      },
      "batch-1",
      target,
    )
    if (started.status !== BEGIN_SEND_STATUSES.started) {
      throw new Error("expected the send to start")
    }
    // Text part and file 11 were accepted; file 12 was in flight at the reload.
    const handed = markHandedOff(started.draft, "batch-1")
    const halfway = confirmPart(confirmPart(handed, "batch-1", 0), "batch-1", 1)
    await getComposerDraftStorage().save(
      { userId: "user-1", workspaceId: "1", conversationId },
      recordFromDraft(halfway),
    )

    setChannel("whatsapp")
    act(() => root.render(<InboxComposer />))

    await eventually(() =>
      expect(
        container.querySelector('[data-testid="composer-recovery-notice"]'),
      ).not.toBeNull(),
    )
    expect(draftOf()?.recovery?.attachments.map((item) => item.id)).toEqual([
      "12",
    ])
    expect(draftOf()?.recovery?.text).toBe("")
    expect(sendButton()?.disabled).toBe(true)
    expect(mocks.sendAction).not.toHaveBeenCalled()
  })
})
