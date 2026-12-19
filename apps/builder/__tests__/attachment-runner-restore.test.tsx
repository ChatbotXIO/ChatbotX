import { IDBFactory } from "fake-indexeddb"
import { act, createContext, useContext, useSyncExternalStore } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  addLocalFiles,
  COMPOSER_PHASES,
  type ComposerTarget,
  createComposerDraft,
  type LocalAttachment,
  setDraftText,
} from "@/features/messages/lib/composer-draft"
import {
  BEGIN_SEND_STATUSES,
  beginSend,
  markUploaded,
} from "@/features/messages/lib/composer-draft-send"
import {
  createIndexedDbBackend,
  getComposerDraftStorage,
  resetComposerDraftStorage,
} from "@/features/messages/lib/composer-draft-storage"
import {
  createSendQueue,
  type SendQueue,
} from "@/features/messages/lib/send-queue"
import {
  isDraftAwaitingRestore,
  registerDraftWorkspace,
  restoreComposerDraft,
  useAttachmentUploadRunner,
} from "@/features/messages/lib/use-attachment-upload-runner"
import type { CreateMessageWithRoutingBypassRequest } from "@/features/messages/schema/mutation"
import { useComposerDraftStore } from "@/features/messages/store/composer-draft-store"

const session = vi.hoisted(() => ({
  userId: null as string | null,
  workspaceId: "1",
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: session.userId ? { user: { id: session.userId } } : null,
    }),
  },
}))
vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => session.workspaceId,
}))
vi.mock("@/lib/orpc/orpc", () => ({ client: { messagesAPI: {} } }))
vi.mock("@/lib/upload/put-file-with-progress", () => ({
  putFileWithProgress: vi.fn(),
  UploadAbortedError: class extends Error {},
}))

type Queue = SendQueue<CreateMessageWithRoutingBypassRequest>

const createFakeChatStore = () => {
  const listeners = new Set<() => void>()
  const state = {
    version: 0,
    sendQueues: {} as Record<string, Queue>,
    activeConversationId: "other",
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

const Probe = () => {
  useAttachmentUploadRunner()
  return null
}

const target: ComposerTarget = { channel: "whatsapp", kind: "message" }
const sendTarget = { ...target, isReview: false, fields: {} }
const EVENTUALLY_TIMEOUT_MS = 4500
const CONVERSATION = "c1"
const SECOND = "c2"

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

describe("the runner restores and saves without a mounted composer", () => {
  let container: HTMLDivElement
  let root: Root
  const store = createFakeChatStore()
  const render = () =>
    act(() =>
      root.render(
        <StoreContext.Provider value={store}>
          <Probe />
        </StoreContext.Provider>,
      ),
    )
  const wait = (ms: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms))
    })

  /** Polls an assertion until it holds, as long as a slow worker needs. */
  const eventually = (assertion: () => void) =>
    vi.waitFor(
      async () => {
        await wait(10)
        assertion()
      },
      { interval: 10, timeout: EVENTUALLY_TIMEOUT_MS },
    )

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    useComposerDraftStore.getState().reset()
    store.state.sendQueues = {}
    session.userId = null
    session.workspaceId = "1"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  test("a Send made before the user was known goes on once the user arrives", async () => {
    const storage = getComposerDraftStorage()
    const load = vi.spyOn(storage, "load").mockResolvedValue(null)
    vi.spyOn(storage, "save").mockResolvedValue("stored")
    registerDraftWorkspace(CONVERSATION, "1")
    render()
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft(CONVERSATION, uploadedBatchDraft()),
    )
    await wait(30)
    expect(load).not.toHaveBeenCalled()

    session.userId = "user-restore-1"
    render()
    await eventually(() => {
      expect(load).toHaveBeenCalledTimes(1)
      expect(store.state.sendQueues[CONVERSATION]?.waiting).toHaveLength(1)
    })
  })

  test("a change made while the saved draft was being read is saved once it was read", async () => {
    session.userId = "user-restore-2"
    const storage = getComposerDraftStorage()
    const save = vi.spyOn(storage, "save").mockResolvedValue("stored")
    const gate = Promise.withResolvers<null>()
    vi.spyOn(storage, "load").mockReturnValue(gate.promise)
    registerDraftWorkspace(SECOND, "1")
    render()
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft(SECOND, setDraftText(createComposerDraft(), "typed")),
    )
    await wait(600)
    expect(save).not.toHaveBeenCalled()

    // Nothing was saved: the draft itself does not change.
    await act(async () => {
      gate.resolve(null)
      await gate.promise
    })
    await eventually(() => expect(save).toHaveBeenCalledTimes(1))
  })

  test("an edit made while the saved draft is being read is noted at once, before any save", () => {
    session.userId = "user-restore-6"
    const storage = getComposerDraftStorage()
    const noteEdit = vi.spyOn(storage, "noteEdit")
    const save = vi.spyOn(storage, "save").mockResolvedValue("stored")
    vi.spyOn(storage, "load").mockReturnValue(
      Promise.withResolvers<null>().promise,
    )
    registerDraftWorkspace("c6", "1")
    render()
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft("c6", setDraftText(createComposerDraft(), "typed")),
    )

    expect(noteEdit).toHaveBeenCalledWith("c6")
    expect(save).not.toHaveBeenCalled()
  })

  test("text typed before the user was known never reaches the draft of the account that arrives after a clear this tab missed", async () => {
    const base = new IDBFactory()
    const gate = Promise.withResolvers<void>()
    // The tab's connection opens late: its epoch read is still pending.
    const gated: IDBFactory = Object.create(base)
    gated.open = (name: string, version?: number): IDBOpenDBRequest => {
      const request = base.open(name, version)
      let handler: IDBOpenDBRequest["onsuccess"] = null
      Object.defineProperty(request, "onsuccess", {
        configurable: true,
        get: () => (event: Event) => {
          gate.promise.then(() => handler?.call(request, event))
        },
        set: (next: IDBOpenDBRequest["onsuccess"]) => {
          handler = next
        },
      })
      return request
    }
    vi.stubGlobal("indexedDB", gated)
    resetComposerDraftStorage()
    registerDraftWorkspace("c7", "1")
    render()
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft("c7", setDraftText(createComposerDraft(), "old account")),
    )
    // Another tab signs out and its broadcast never reaches this tab.
    const otherTab = createIndexedDbBackend(base)
    await otherTab?.clear()
    gate.resolve()

    session.userId = "user-restore-7"
    render()
    await wait(800)
    expect(await otherTab?.getAllEntries()).toEqual([])
    vi.unstubAllGlobals()
    resetComposerDraftStorage()
  })

  test("a change made before the user was known is saved once the user and the saved draft arrive", async () => {
    const storage = getComposerDraftStorage()
    const save = vi.spyOn(storage, "save").mockResolvedValue("stored")
    vi.spyOn(storage, "load").mockResolvedValue(null)
    registerDraftWorkspace("c3", "1")
    render()
    act(() =>
      useComposerDraftStore
        .getState()
        .setDraft("c3", setDraftText(createComposerDraft(), "typed")),
    )
    await wait(600)
    expect(save).not.toHaveBeenCalled()

    session.userId = "user-restore-3"
    render()
    await eventually(() => expect(save).toHaveBeenCalledTimes(1))
  })

  test("a batch the saved copy could not keep goes back to the composer instead of waiting in sending", async () => {
    session.userId = "user-restore-4"
    const storage = getComposerDraftStorage()
    vi.spyOn(storage, "load").mockResolvedValue(null)
    vi.spyOn(storage, "save").mockResolvedValue("discarded")
    registerDraftWorkspace("c4", "1")
    render()
    act(() =>
      useComposerDraftStore.getState().setDraft("c4", uploadedBatchDraft()),
    )
    await eventually(() =>
      expect(useComposerDraftStore.getState().drafts.c4?.phase).toBe(
        COMPOSER_PHASES.editing,
      ),
    )

    const draft = useComposerDraftStore.getState().drafts.c4
    expect(draft?.batch).toBeNull()
    expect(draft?.recovery).toBeNull()
    expect(draft?.attachments).toHaveLength(1)
    expect(store.state.sendQueues.c4?.waiting ?? []).toHaveLength(0)
  })

  describe("a draft belongs to the workspace of its conversation", () => {
    test("after switching workspace, a draft is still saved under the workspace it was read for", async () => {
      session.userId = "user-restore-5"
      const storage = getComposerDraftStorage()
      const save = vi.spyOn(storage, "save").mockResolvedValue("stored")
      vi.spyOn(storage, "load").mockResolvedValue(null)
      session.workspaceId = "A"
      render()
      restoreComposerDraft({
        userId: "user-restore-5",
        workspaceId: "A",
        conversationId: "c5a",
      })
      await eventually(() => expect(isDraftAwaitingRestore("c5a")).toBe(false))

      session.workspaceId = "B"
      render()
      act(() =>
        useComposerDraftStore
          .getState()
          .setDraft("c5a", setDraftText(createComposerDraft(), "typed in A")),
      )
      await eventually(() => expect(save).toHaveBeenCalledTimes(1))

      expect(save.mock.calls[0]?.[0]).toEqual({
        userId: "user-restore-5",
        workspaceId: "A",
        conversationId: "c5a",
      })
    })

    test("a draft whose workspace is not known is not read under the current workspace", async () => {
      session.userId = "user-restore-5"
      const load = vi
        .spyOn(getComposerDraftStorage(), "load")
        .mockResolvedValue(null)
      session.workspaceId = "B"
      render()
      act(() =>
        useComposerDraftStore
          .getState()
          .setDraft("c5b", setDraftText(createComposerDraft(), "from A")),
      )
      await wait(50)

      expect(load).not.toHaveBeenCalled()
    })
  })
})
