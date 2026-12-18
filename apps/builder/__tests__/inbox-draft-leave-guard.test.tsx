import { act, useContext } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/space/w1/inbox",
  useSearchParams: () => new URLSearchParams("conversationId=conv-1"),
}))

vi.mock("@/lib/orpc/orpc", () => ({ client: {} }))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { ChatStoreContext, ChatStoreProvider } = await import(
  "@/features/chat/store/chat-store-provider"
)
const { DraftLeaveGuard } = await import(
  "@/features/messages/components/draft-leave-guard"
)
const { createComposerDraft, setDraftText } = await import(
  "@/features/messages/lib/composer-draft"
)
const { setReplyDestination } = await import(
  "@/features/messages/lib/composer-draft-send"
)
const { useComposerDraftStore } = await import(
  "@/features/messages/store/composer-draft-store"
)

type StoreApi = NonNullable<React.ContextType<typeof ChatStoreContext>>

const message = (index: number) => ({
  id: `msg-${index}`,
  conversationId: "conv-1",
  createdAt: new Date(2026, 0, 1, 0, index),
})
const conversation = (id: string) => ({
  id,
  workspaceId: "w1",
  contactId: `contact-${id}`,
  messages: [],
  lastActivityAt: new Date(),
})

describe("leaving a conversation with a draft that would be lost", () => {
  let container: HTMLDivElement
  let root: Root
  let api: StoreApi

  const Probe = () => {
    const store = useContext(ChatStoreContext)
    if (store) {
      api = store
    }
    return null
  }

  const draftReplyingTo = (replyToMessageId: string | null) => {
    useComposerDraftStore.getState().reset()
    const typed = setDraftText(createComposerDraft(), "typed")
    useComposerDraftStore.getState().setDraft(
      "conv-1",
      replyToMessageId
        ? setReplyDestination(typed, {
            replyToMessageId,
            isPrivateReply: false,
          })
        : typed,
    )
  }

  const render = () => {
    act(() => {
      root.render(
        <ChatStoreProvider
          initialState={{
            conversations: [
              conversation("conv-1"),
              conversation("conv-2"),
            ] as never,
            activeConversationId: "conv-1",
          }}
        >
          <Probe />
          <DraftLeaveGuard workspaceId="w1" />
        </ChatStoreProvider>,
      )
    })
    act(() => {
      api.setState({
        messagesConversationId: "conv-1",
        // 25 messages, oldest first: msg-0 is outside the newest 20.
        messages: Array.from({ length: 25 }, (_, index) =>
          message(index),
        ) as never,
      })
    })
  }

  const switchTo = (id: string | null) => {
    act(() => {
      api.getState().setActiveConversationId(id)
    })
  }
  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    )

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    window.history.replaceState(
      null,
      "",
      "/space/w1/inbox?conversationId=conv-1",
    )
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  test("an older-comment draft asks first, and Stay keeps conversation and draft", () => {
    draftReplyingTo("msg-0")
    render()

    switchTo("conv-2")

    expect(document.body.textContent).toContain(
      "messages.attachments.leaveWithDraft.title",
    )
    act(() => button("messages.attachments.leaveWithDraft.stay")?.click())
    expect(api.getState().activeConversationId).toBe("conv-1")
    expect(api.getState().pendingConversationSwitch).toBeNull()
    expect(useComposerDraftStore.getState().drafts["conv-1"]?.text).toBe(
      "typed",
    )
  })

  test("Leave switches the conversation and moves the URL", () => {
    draftReplyingTo("msg-0")
    render()
    switchTo("conv-2")

    act(() => button("messages.attachments.leaveWithDraft.leave")?.click())

    expect(api.getState().activeConversationId).toBe("conv-2")
    expect(window.location.search).toContain("conversationId=conv-2")
  })

  test("Leave after closing the conversation clears the URL", () => {
    draftReplyingTo("msg-0")
    render()
    switchTo(null)

    act(() => button("messages.attachments.leaveWithDraft.leave")?.click())

    expect(api.getState().activeConversationId).toBeNull()
    expect(window.location.search).not.toContain("conversationId")
  })

  test("a recent-comment draft switches with no dialog", () => {
    draftReplyingTo("msg-10")
    render()

    switchTo("conv-2")

    expect(api.getState().activeConversationId).toBe("conv-2")
    expect(document.body.textContent).not.toContain("leaveWithDraft")
  })

  test("a draft that replies to nothing switches with no dialog", () => {
    draftReplyingTo(null)
    render()

    switchTo("conv-2")

    expect(api.getState().activeConversationId).toBe("conv-2")
    expect(document.body.textContent).not.toContain("leaveWithDraft")
  })

  test("an action that closes the thread asks first; Stay does not run it", () => {
    draftReplyingTo("msg-0")
    render()
    const run = vi.fn()

    act(() => {
      api.getState().leaveActiveConversation(run)
    })

    expect(run).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(
      "messages.attachments.leaveWithDraft.title",
    )
    act(() => button("messages.attachments.leaveWithDraft.stay")?.click())
    expect(run).not.toHaveBeenCalled()
    expect(api.getState().activeConversationId).toBe("conv-1")
    expect(api.getState().pendingConversationSwitch).toBeNull()
    expect(useComposerDraftStore.getState().drafts["conv-1"]?.text).toBe(
      "typed",
    )
  })

  test("an action that closes the thread runs once after Leave", () => {
    draftReplyingTo("msg-0")
    render()
    const run = vi.fn()
    act(() => {
      api.getState().leaveActiveConversation(run)
    })

    act(() => button("messages.attachments.leaveWithDraft.leave")?.click())

    expect(run).toHaveBeenCalledTimes(1)
    expect(api.getState().pendingConversationSwitch).toBeNull()
  })

  test("an action that closes the thread runs at once when nothing would be lost", () => {
    draftReplyingTo("msg-10")
    render()
    const run = vi.fn()

    act(() => {
      api.getState().leaveActiveConversation(run)
    })

    expect(run).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain("leaveWithDraft")
  })

  test("a system reset of the list does not ask", () => {
    draftReplyingTo("msg-0")
    render()

    act(() => api.getState().resetState())

    expect(api.getState().activeConversationId).toBeNull()
    expect(document.body.textContent).not.toContain("leaveWithDraft")
  })

  test("the browser Back button is left alone: no dialog, no history entry", () => {
    draftReplyingTo("msg-0")
    const push = vi.spyOn(window.history, "pushState")
    render()
    const before = window.history.state

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })

    expect(push).not.toHaveBeenCalled()
    expect(window.history.state).toBe(before)
    expect(document.body.textContent).not.toContain("leaveWithDraft")
    push.mockRestore()
  })

  test("reload is warned about only while the draft would be lost", () => {
    draftReplyingTo("msg-0")
    render()
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)

    act(() => draftReplyingTo("msg-10"))
    const later = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(later)
    expect(later.defaultPrevented).toBe(false)
  })
})
