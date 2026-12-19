import { act, createContext, useContext, useSyncExternalStore } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  addLocalFiles,
  COMPOSER_PHASES,
  type ComposerTarget,
  createComposerDraft,
  type LocalAttachment,
} from "@/features/messages/lib/composer-draft"
import {
  BEGIN_SEND_STATUSES,
  beginSend,
  markUploaded,
} from "@/features/messages/lib/composer-draft-send"
import {
  createSendQueue,
  markSendSubmitted,
  type SendQueue,
  settleSend,
} from "@/features/messages/lib/send-queue"
import {
  markDraftRestored,
  registerDraftWorkspace,
  useAttachmentUploadRunner,
} from "@/features/messages/lib/use-attachment-upload-runner"
import type { CreateMessageWithRoutingBypassRequest } from "@/features/messages/schema/mutation"
import { useComposerDraftStore } from "@/features/messages/store/composer-draft-store"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "user-1" } } }) },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "1" }))
vi.mock("@/lib/orpc/orpc", () => ({ client: { messagesAPI: {} } }))
vi.mock("@/lib/upload/put-file-with-progress", () => ({
  putFileWithProgress: vi.fn(),
  UploadAbortedError: class extends Error {},
}))

type Queue = SendQueue<CreateMessageWithRoutingBypassRequest>

/** One chat store, as one `ChatStoreProvider` holds it. */
const createFakeChatStore = () => {
  const listeners = new Set<() => void>()
  const state = {
    version: 0,
    sendQueues: {} as Record<string, Queue>,
    activeConversationId: "c1",
    messages: [],
    conversations: [],
    appendMessage: vi.fn(),
    removeMessages: vi.fn(),
    updateConversationViaMessage: vi.fn(),
    updateSendQueue: (id: string, update: (queue: Queue) => Queue) => {
      state.sendQueues = {
        ...state.sendQueues,
        [id]: update(
          state.sendQueues[id] ??
            createSendQueue<CreateMessageWithRoutingBypassRequest>(),
        ),
      }
      state.version += 1
      for (const listener of listeners) {
        listener()
      }
    },
  }
  return { state, listeners }
}
type FakeChatStore = ReturnType<typeof createFakeChatStore>

const StoreContext = createContext<FakeChatStore | null>(null)

vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: FakeChatStore["state"]) => unknown) => {
    const store = useContext(StoreContext)
    if (!store) {
      throw new Error("no store")
    }
    useSyncExternalStore(
      (listener) => {
        store.listeners.add(listener)
        return () => store.listeners.delete(listener)
      },
      () => store.state.version,
    )
    return selector(store.state)
  },
}))

type RunnerHandle = ReturnType<typeof useAttachmentUploadRunner>

const Probe = ({ onHandle }: { onHandle: (handle: RunnerHandle) => void }) => {
  onHandle(useAttachmentUploadRunner())
  return null
}

const Host = ({
  store,
  onHandle,
}: {
  store: FakeChatStore
  onHandle: (handle: RunnerHandle) => void
}) => (
  <StoreContext.Provider value={store}>
    <Probe onHandle={onHandle} />
  </StoreContext.Provider>
)

const target: ComposerTarget = { channel: "whatsapp", kind: "message" }
const sendTarget = {
  ...target,
  isReview: false,
  fields: {},
}
const CONVERSATION = "c1"

const uploadedBatchDraft = () => {
  const added = addLocalFiles(
    createComposerDraft(),
    [new File([new Uint8Array([1])], "a.png", { type: "image/png" })],
    target,
  ).draft
  const started = beginSend(added, "b1", sendTarget)
  if (started.status !== BEGIN_SEND_STATUSES.started) {
    throw new Error("send did not start")
  }
  return (started.draft.batch?.attachments ?? [])
    .filter((item): item is LocalAttachment => item.kind === "local")
    .reduce(
      (current, item) => markUploaded(current, "b1", item.id, "5001"),
      started.draft,
    )
}

describe("two runners, each with its own chat store", () => {
  let container: HTMLDivElement
  let root: Root
  const tick = (ms = 30) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms))
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    useComposerDraftStore.getState().reset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const mountBoth = async () => {
    const storeA = createFakeChatStore()
    const storeB = createFakeChatStore()
    const handles: Record<string, RunnerHandle | undefined> = {}
    const render = (showB: boolean) =>
      act(() =>
        root.render(
          <>
            <Host
              onHandle={(handle) => {
                handles.a = handle
              }}
              store={storeA}
            />
            {showB && (
              <Host
                onHandle={(handle) => {
                  handles.b = handle
                }}
                store={storeB}
              />
            )}
          </>,
        ),
      )
    render(true)
    registerDraftWorkspace(CONVERSATION, "1")
    markDraftRestored(CONVERSATION)
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft(CONVERSATION, uploadedBatchDraft()),
    )
    await tick()
    // The agent types meanwhile: every runner looks at the drafts again.
    act(() =>
      useComposerDraftStore
        .getState()
        .updateDraft(CONVERSATION, (draft) => ({ ...draft, text: "typed" })),
    )
    await tick()
    return { storeA, storeB, handles, render }
  }

  test("only the runner whose store holds the queue confirms the batch", async () => {
    const { storeA, storeB, handles } = await mountBoth()
    const owner = storeA.state.sendQueues[CONVERSATION] ? storeA : storeB
    const other = owner === storeA ? storeB : storeA
    const ownerHandle = owner === storeA ? handles.a : handles.b

    // The other runner has no queue for the batch and must not read that as an
    // answer: the message stays in the batch.
    expect(owner.state.sendQueues[CONVERSATION]?.waiting).toHaveLength(1)
    expect(other.state.sendQueues[CONVERSATION]).toBeUndefined()
    const batch = useComposerDraftStore.getState().drafts[CONVERSATION]
    expect(batch?.phase).toBe(COMPOSER_PHASES.sending)
    expect(batch?.batch).not.toBeNull()

    // The owner sends the part and the channel accepts it.
    const item = owner.state.sendQueues[CONVERSATION]?.waiting[0]
    if (!(item && ownerHandle)) {
      throw new Error("expected a queued part")
    }
    act(() => {
      ownerHandle.onBatchPartStarted(item.batchId ?? "", item.clientId)
      owner.state.updateSendQueue(CONVERSATION, (queue) =>
        settleSend(
          markSendSubmitted(queue, item.clientId, Date.now()),
          { clientId: item.clientId, messageId: "m1", error: null },
          Date.now(),
        ),
      )
    })
    await tick()

    expect(
      useComposerDraftStore.getState().drafts[CONVERSATION]?.batch,
    ).toBeNull()
  })

  test("a runner that does not own the batch leaves it alone when it unmounts", async () => {
    const { storeA, render } = await mountBoth()
    expect(storeA.state.sendQueues[CONVERSATION]).toBeDefined()

    render(false)
    await tick()

    expect(
      useComposerDraftStore.getState().drafts[CONVERSATION]?.batch,
    ).not.toBeNull()
  })
})
