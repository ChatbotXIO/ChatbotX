// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  mediaSignature,
  readMediaJob,
  rememberMediaJob,
} from "../src/features/social-posts-ai/lib/media-job-memory"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  autoDraft: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  push: vi.fn(),
  remove: vi.fn(),
  studio: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  publish: vi.fn(),
  update: vi.fn(),
}))

/** Whether the workspace has no page ready to post to (not a mock: `h` is reset one by one). */
const pages = vi.hoisted(() => ({ none: false }))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: (options?: { input?: unknown }) => [name, options?.input],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})
const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: () => undefined,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateListPostSnippetsAPI: query("snippets", () => ({ items: [] })),
    },
    publishDestinationsAPIs: {
      privateListPublishDestinationsAPI: query("destinations", () => ({
        items: pages.none
          ? []
          : [
              {
                destinations: [
                  {
                    id: "d1",
                    name: "Page",
                    provider: "facebook",
                    state: "ready",
                  },
                ],
                provider: "facebook",
              },
            ],
      })),
    },
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation(() => ({})),
      privateCreateMediaAPI: mutation(() => ({ id: "job-1" })),
      privateGetMediaAPI: query("media", () => null),
      privateSuggestCarouselAPI: mutation(() => ({})),
      privateWriteVideoPromptAPI: mutation(() => ({})),
      privateGetStatusAPI: query("status", () => ({
        ai: { canWrite: true },
        limits: { maxScenes: 6 },
      })),
      privateReviewDraftAPI: query("review", () => ({ issues: [] })),
    },
    socialPostsAPIs: {
      privateCountSocialPostsAPI: query("count", () => ({})),
      privateCreateSocialPostAPI: mutation((input) => h.create(input)),
      privateDeleteSocialPostAPI: mutation((input) => h.remove(input)),
      privateGetSocialPostAPI: query("get", (input) => h.get(input)),
      privateListSocialPostsAPI: query(
        "list",
        (input) => h.list(input) ?? { items: [] },
      ),
      privatePublishSocialPostAPI: mutation((input) => h.publish(input)),
      privateUpdateSocialPostAPI: mutation((input) => h.update(input)),
      privateUpdateSocialPostAiStudioAPI: mutation((input) => h.studio(input)),
    },
  },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    socialPostsAiAPIs: {
      privateAutoDraftAPI: (input: unknown, options: { signal: AbortSignal }) =>
        h.autoDraft(input, options),
    },
  },
}))
vi.mock("@/features/products/components/product-combobox", () => ({
  ProductCombobox: () => null,
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
// One router for every render, as Next's `useRouter` gives: a new object each
// render re-runs effects that depend on it (the composer hand-over looped).
vi.mock("next/navigation", () => {
  const router = { push: h.push, replace: h.push }
  return { useRouter: () => router }
})
vi.mock("sonner", () => ({
  toast: { error: h.toastError, info: h.toastInfo, success: vi.fn() },
}))
vi.mock("../src/features/social-posts-ai/components/guided/step-ideas", () => ({
  StepIdeas: ({
    header,
    onChooseForMe,
  }: {
    header: React.ReactNode
    onChooseForMe: () => void
  }) => (
    <div>
      {header}
      <button onClick={onChooseForMe} type="button">
        stub-ideas
      </button>
    </div>
  ),
}))
vi.mock("../src/features/social-posts-ai/components/guided/step-write", () => ({
  StepWrite: () => <div>stub-write</div>,
}))
vi.mock(
  "../src/features/social-posts-ai/components/guided/step-review",
  () => ({
    StepReview: () => <div>stub-review</div>,
  }),
)

const { GuidedFlowPage } = await import(
  "../src/features/social-posts-ai/components/guided/guided-flow"
)
const { InProgressDrafts } = await import(
  "../src/features/social-posts-ai/components/in-progress-drafts"
)
const { useGuidedSave } = await import(
  "../src/features/social-posts-ai/hooks/use-guided-save"
)
const { initialGuidedFlowState } = await import(
  "../src/features/social-posts-ai/lib/guided-flow-state"
)

type State = ReturnType<typeof initialGuidedFlowState>
const NARROW_COLUMN = /max-w-(2xl|\[480px\])/
const W = "ws-1"
const NOW = 1_700_000_000_000
const providerOf = () => "facebook" as const

const stateAt = (step: State["step"]): State => ({
  ...initialGuidedFlowState(["d1"]),
  missingFacts: ["PRICE"],
  step,
  variants: [{ provider: "facebook", text: "Price [PRICE]" }],
})
const saved = (id: string, mediaIds: string[] = []) => ({
  id,
  linkUrl: null,
  media: mediaIds.map((mediaLibraryFileId) => ({
    kind: "image",
    mediaLibraryFileId,
    mimeType: "image/png",
    url: `https://cdn.example.com/${mediaLibraryFileId}.png`,
  })),
  status: "draft",
  targets: [],
  updatedAt: new Date(NOW),
  text: "Price [PRICE]",
  topics: [],
})
/** The post as the server returns it with the flow's state (`aiStudio.guided`). */
const resumable = (
  savedAt: number,
  step: State["step"] = 1,
  updatedAt = savedAt,
  id = "p1",
) => ({
  ...saved(id),
  aiStudio: { guided: { savedAt, state: stateAt(step) } },
  updatedAt: new Date(updatedAt),
})
/** What the flow last stored with the post (`aiStudio.guided`), or `undefined`. */
const storedGuided = () => h.studio.mock.calls.at(-1)?.[0].guided
/** Only the state this tab saved is forgotten: another tab's newer one stays. */
const FORGET = {
  expectGuidedSavedAt: NOW,
  guided: null,
  id: "p1",
  workspaceId: W,
}
/** A post the composer took over: its state is forgotten whatever it says. */
const FORGET_TAKEN_OVER = { guided: null, id: "p1", workspaceId: W }

let container: HTMLDivElement
let root: Root
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const mount = async (node: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  // The flow's first steps wait for the destinations and for what the AI can do.
  await flush()
  await flush()
}
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button, a")).find((element) =>
    element.textContent?.includes(text),
  ) as HTMLElement | undefined
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  for (const mock of Object.values(h)) {
    mock.mockReset()
  }
  h.studio.mockResolvedValue({ aiStudio: null })
  pages.none = false
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

type Saver = ReturnType<typeof useGuidedSave>
const savedFilesSeen = vi.fn()
const Probe = ({ into }: { into: { current: Saver | null } }) => {
  into.current = useGuidedSave({
    onFilesSaved: savedFilesSeen,
    existingPostId: null,
    existingUpdatedAt: null,
    providerOf,
    workspaceId: W,
  })
  return null
}

describe("saving the flow's post", () => {
  const saver: { current: Saver | null } = { current: null }
  const mountSaver = () => mount(<Probe into={saver} />)

  test("creates once with one key, then updates the same post, in order", async () => {
    h.create.mockResolvedValue(saved("p1"))
    h.update.mockResolvedValue(saved("p1"))
    await mountSaver()
    const results = await Promise.all([
      saver.current?.save(stateAt(2), { kind: "draft" }),
      saver.current?.save(stateAt(3), { kind: "draft" }),
    ])
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.create.mock.calls[0]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
    expect(h.update.mock.calls[0]?.[0].id).toBe("p1")
    expect(results).toEqual(["p1", "p1"])
    expect(storedGuided()?.state.step).toBe(3)
    expect(storedGuided()?.savedAt).toBe(NOW)
  })

  test("a lost create answer is recovered by sending the same request again, then the post is updated", async () => {
    h.create
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue(saved("p1"))
    h.update.mockResolvedValue(saved("p1"))
    await mountSaver()
    await expect(
      saver.current?.save(stateAt(2), { kind: "draft" }),
    ).rejects.toThrow("network")
    await saver.current?.save(stateAt(3), { kind: "draft" })
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.create.mock.calls[1]?.[0]).toEqual(h.create.mock.calls[0]?.[0])
    expect(h.update).toHaveBeenCalledTimes(1)
  })

  test("a create refused with a 4xx is not retried unchanged: the next save sends the new content", async () => {
    h.create
      .mockRejectedValueOnce(new ORPCError("BAD_REQUEST", { status: 400 }))
      .mockResolvedValue(saved("p1"))
    await mountSaver()
    await expect(
      saver.current?.save(stateAt(2), { kind: "draft" }),
    ).rejects.toThrow()
    const changed = {
      ...stateAt(3),
      variants: [{ provider: "facebook" as const, text: "Other words" }],
    }
    await saver.current?.save(changed, { kind: "draft" })
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.create.mock.calls[1]?.[0].text).toBe("Other words")
    expect(h.update).not.toHaveBeenCalled()
  })

  test("files known by address are sent as library files after the first save", async () => {
    const withUrl: State = {
      ...stateAt(2),
      media: [
        {
          id: null,
          kind: "image",
          mimeType: "image/*",
          name: "p.jpg",
          url: "https://example.com/p.jpg",
        },
      ],
    }
    h.create.mockResolvedValue(saved("p1", ["m1"]))
    h.update.mockResolvedValue(saved("p1", ["m1"]))
    await mountSaver()
    await saver.current?.save(withUrl, { kind: "draft" })
    await saver.current?.save(withUrl, { kind: "draft" })
    expect(h.create.mock.calls[0]?.[0].media).toEqual([
      { url: "https://example.com/p.jpg" },
    ])
    expect(h.update.mock.calls[0]?.[0].media).toEqual([
      { mediaLibraryFileId: "m1" },
    ])
    expect(storedGuided()?.state.media[0]?.id).toBe("m1")
  })

  test("a media job pressed with an address is rewritten to the library file the save made of it", async () => {
    const address = "https://example.com/p.jpg"
    const product = {
      id: null,
      kind: "image" as const,
      mimeType: "image/*",
      name: "p.jpg",
      url: address,
    }
    rememberMediaJob(W, "guided-x", "video", {
      context: mediaSignature([product]),
      idempotencyKey: "k",
      jobId: "job-1",
      request: null,
      startedAt: Date.now(),
    })
    h.create.mockResolvedValue(saved("p1", ["m1"]))
    await mountSaver()

    await saver.current?.save(
      { ...stateAt(2), media: [product] },
      { kind: "draft" },
    )

    expect(readMediaJob(W, "guided-x", "video")?.context).toBe(
      mediaSignature([{ id: "m1", url: "https://cdn.example.com/m1.png" }]),
    )
    // The flow swaps the same files into its own state.
    expect(savedFilesSeen).toHaveBeenCalledTimes(1)
    expect(savedFilesSeen.mock.calls[0]?.[0].get(address)?.id).toBe("m1")
  })

  test("the first save is always a plain draft: Post now is a call of its own after the create", async () => {
    h.create.mockResolvedValue(saved("p1"))
    h.publish.mockResolvedValue(saved("p1"))
    await mountSaver()
    await saver.current?.save(stateAt(5), { kind: "now" })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create.mock.calls[0]?.[0].publish).toBe("draft")
    expect(h.create.mock.calls[0]?.[0].scheduledAt).toBeUndefined()
    expect(h.update).not.toHaveBeenCalled()
    expect(h.publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "p1" }),
    )
    // The server clears the AI state of a post that leaves draft.
    expect(h.studio).not.toHaveBeenCalled()
  })

  test("a publish refused after the create still leaves the content held by the server; a refused update does not", async () => {
    h.create.mockResolvedValue(saved("p1"))
    const refusal = new ORPCError("postMessageQuotaExceeded", { status: 429 })
    h.publish.mockRejectedValue(refusal)
    h.update.mockRejectedValue(refusal)
    await mountSaver()
    await expect(
      saver.current?.save(stateAt(5), { kind: "now" }),
    ).rejects.toThrow()
    expect(saver.current?.holdsContent()).toBe(true)

    await expect(
      saver.current?.save(stateAt(5), { kind: "now" }),
    ).rejects.toThrow()
    expect(saver.current?.holdsContent()).toBe(false)
  })

  test("after a server failure on update the next update still sends the last version it knew", async () => {
    h.create.mockResolvedValue({ ...saved("p1"), updatedAt: new Date(NOW) })
    h.update
      .mockRejectedValueOnce(new ORPCError("INTERNAL", { status: 500 }))
      .mockResolvedValue(saved("p1"))
    await mountSaver()
    await saver.current?.save(stateAt(5), { kind: "draft" })
    await expect(
      saver.current?.save(stateAt(5), { kind: "draft" }),
    ).rejects.toThrow()
    await saver.current?.save(stateAt(5), { kind: "draft" })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.get).not.toHaveBeenCalled()
    expect(h.update.mock.calls[1]?.[0].onlyIfUnchangedSince).toEqual(
      new Date(NOW),
    )
  })

  test("after a refused publish the next save edits the version the server already stored", async () => {
    const stored = new Date(NOW + 1000)
    h.create.mockResolvedValue({ ...saved("p1"), updatedAt: new Date(NOW) })
    h.update.mockResolvedValue({ ...saved("p1"), updatedAt: stored })
    h.publish.mockRejectedValue(new ORPCError("INTERNAL", { status: 500 }))
    await mountSaver()
    await saver.current?.save(stateAt(5), { kind: "draft" })
    await expect(
      saver.current?.save(stateAt(5), { kind: "now" }),
    ).rejects.toThrow()

    await saver.current?.save(stateAt(5), { kind: "draft" })

    expect(h.update.mock.calls[1]?.[0].onlyIfUnchangedSince).toEqual(stored)
  })

  test("a draft handed to the composer leaves In progress in the same save", async () => {
    h.create.mockResolvedValue(saved("p1"))
    await mountSaver()
    await saver.current?.save(
      stateAt(5),
      { kind: "draft" },
      { inProgress: false },
    )
    expect(h.studio).toHaveBeenCalledWith(
      expect.objectContaining({ guided: null, id: "p1" }),
    )
  })

  test("every update says which version it edits, so a newer one is not overwritten", async () => {
    h.create.mockResolvedValue({ ...saved("p1"), updatedAt: new Date(NOW) })
    h.update.mockResolvedValue({ ...saved("p1"), updatedAt: new Date(NOW + 9) })
    await mountSaver()
    await saver.current?.save(stateAt(2), { kind: "draft" })
    await saver.current?.save(stateAt(3), { kind: "draft" })
    await saver.current?.save(stateAt(4), { kind: "draft" })
    expect(h.update.mock.calls[0]?.[0].onlyIfUnchangedSince).toEqual(
      new Date(NOW),
    )
    expect(h.update.mock.calls[1]?.[0].onlyIfUnchangedSince).toEqual(
      new Date(NOW + 9),
    )
  })

  test("a draft keeps its product; scheduling writes no flow state (the server drops it)", async () => {
    h.create.mockResolvedValue(saved("p1"))
    h.update.mockResolvedValue(saved("p1"))
    await mountSaver()
    await saver.current?.save(
      {
        ...stateAt(2),
        idea: {
          brief: "b",
          channelPostId: null,
          claims: [],
          id: "i1",
          needsInput: null,
          productId: "9",
          source: "product",
          title: "t",
        },
      },
      { kind: "draft" },
    )
    await saver.current?.save(stateAt(5), {
      at: new Date(Date.now() + 3_600_000).toISOString(),
      kind: "at",
      timezone: "UTC",
    })
    expect(h.studio).toHaveBeenCalledTimes(1)
    expect(h.studio.mock.calls[0]?.[0]).toMatchObject({
      id: "p1",
      productId: "9",
    })
  })

  test("a draft with no product any more forgets the old one instead of keeping it", async () => {
    h.create.mockResolvedValue(saved("p1"))
    h.update.mockResolvedValue(saved("p1"))
    await mountSaver()

    await saver.current?.save(stateAt(2), { kind: "draft" })

    expect(h.studio.mock.calls[0]?.[0]).toMatchObject({
      id: "p1",
      productId: null,
    })
  })
})

describe("the flow's page", () => {
  const flow = (
    props: Partial<React.ComponentProps<typeof GuidedFlowPage>> = {},
  ) => <GuidedFlowPage resumeId={null} workspaceId={W} {...props} />
  const POSTS = `/space/${W}/posts`
  // "Save as draft" in the step header leaves the flow, saving the draft first.
  const pressBack = () =>
    press(
      Array.from(document.body.querySelectorAll<HTMLElement>("button")).find(
        (button) => button.textContent?.trim() === "Save as draft",
      ),
    )

  test("Save as draft saves first and closes only after the save", async () => {
    let finish: (value: unknown) => void = () => undefined
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await mount(flow({ resumeId: "p1" }))
    expect(document.body.textContent).toContain("stub-ideas")
    await pressBack()
    await flush()
    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.push).not.toHaveBeenCalled()
    await act(() => finish(saved("p1")))
    await flush()
    expect(h.push).toHaveBeenCalledWith(`${POSTS}?show=drafts`)
  })

  test("saving while the flow is open never sends the seller to the composer", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockImplementation(() => {
      // The saved post is newer from now on, as the server's own save made it.
      h.get.mockResolvedValue(resumable(NOW, 1, NOW + 5))
      return Promise.resolve(saved("p1"))
    })
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    await flush()
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push).toHaveBeenCalledWith(`${POSTS}?show=drafts`)
    expect(storedGuided()?.state.step).toBe(1)
  })

  test("a post whose update time differs from the saved one (either way) opens the composer", async () => {
    h.get.mockResolvedValue(resumable(NOW, 1, NOW - 5000))
    await mount(flow({ resumeId: "p1" }))
    expect(h.push).toHaveBeenCalledWith(`/space/${W}/posts/p1/edit`)
    expect(h.studio).toHaveBeenCalledWith(FORGET_TAKEN_OVER)
  })

  test("a post the server keeps no flow state for (another device took it to the composer) opens the composer", async () => {
    h.get.mockResolvedValue({ ...saved("p1"), aiStudio: null })
    await mount(flow({ resumeId: "p1" }))
    expect(h.push).toHaveBeenCalledWith(`/space/${W}/posts/p1/edit`)
    expect(document.body.textContent).not.toContain("stub-ideas")
  })

  test("a flow without a half-made post starts at the first step", async () => {
    await mount(flow())
    expect(document.body.textContent).toContain("stub-ideas")
    expect(h.get).not.toHaveBeenCalled()
  })

  test("a new post whose default pages fail to load shows the error with Try again, not a flow on no pages", async () => {
    h.list.mockRejectedValueOnce(new Error("down"))
    await mount(flow())
    expect(document.body.textContent).toContain(
      messages.messages.errorLoadingData,
    )
    expect(document.body.textContent).not.toContain("stub-ideas")

    await press(button(messages.composer.retry))
    await flush()
    expect(document.body.textContent).toContain("stub-ideas")
  })

  test("a new post with no page to post to shows the connect card instead of step 1", async () => {
    pages.none = true
    await mount(flow())

    expect(document.body.textContent).toContain(
      messages.composer.noAccountsTitle,
    )
    expect(document.body.textContent).not.toContain("stub-ideas")
    expect(
      button(messages.posts.settings.connected)?.getAttribute("href"),
    ).toBe(`/space/${W}/posts/connect`)
  })

  test("a half-made post is read first and then resumed at its step", async () => {
    h.get.mockResolvedValue(resumable(NOW, 2))
    await mount(flow({ resumeId: "p1" }))
    expect(h.get).toHaveBeenCalled()
    expect(document.body.textContent).toContain("stub-write")
  })

  test("the page has no heading of its own (the create page owns the h1) and is not capped to a narrow column", async () => {
    await mount(flow())
    expect(document.body.querySelector("h1")).toBeNull()
    expect(container.innerHTML).not.toMatch(NARROW_COLUMN)
  })

  test("Choose for me sends the post style picked in step 1", async () => {
    h.get.mockResolvedValue({
      ...resumable(NOW, 1),
      aiStudio: {
        guided: { savedAt: NOW, state: { ...stateAt(1), length: "long" } },
      },
    })
    await mount(flow({ resumeId: "p1" }))
    await flush()
    await press(button("stub-ideas"))

    expect(h.autoDraft.mock.calls[0]?.[0]).toMatchObject({ format: "long" })
  })

  test("a new post starts on the ready pages, and a different resume entry remounts the flow", async () => {
    await mount(flow())
    await flush()
    await press(button("stub-ideas"))
    expect(h.autoDraft.mock.calls[0]?.[0].destinations).toEqual(["d1"])

    h.get.mockResolvedValue(resumable(NOW, 1, NOW, "p2"))
    await mount(flow({ resumeId: "p2" }))
    await flush()
    expect(h.get).toHaveBeenCalledWith(expect.objectContaining({ id: "p2" }))
  })

  test("leaving the page while the AI is writing aborts the request", async () => {
    let signal: AbortSignal | null = null
    h.autoDraft.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) => {
        signal = options.signal
        return new Promise(() => undefined)
      },
    )
    await mount(flow())
    await press(button("stub-ideas"))
    await act(() => root.unmount())
    expect((signal as AbortSignal | null)?.aborted).toBe(true)
    root = createRoot(container)
  })

  test("after Stop the next run sends a new key", async () => {
    h.autoDraft.mockReturnValue(new Promise(() => undefined))
    await mount(flow())
    await press(button("stub-ideas"))
    expect(h.autoDraft.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()
    await press(button("Stop"))
    await press(button("stub-ideas"))
    expect(h.autoDraft.mock.calls[1]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
  })

  test("a post changed elsewhere (409) opens the composer and forgets the entry", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(
      new ORPCError("socialPostChangedMeanwhile", { status: 409 }),
    )
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.push).toHaveBeenCalledWith(`/space/${W}/posts/p1/edit`)
    expect(h.studio).toHaveBeenCalledWith(FORGET)
    expect(h.toastInfo).toHaveBeenCalled()
    expect(h.push).not.toHaveBeenCalledWith(POSTS)
  })

  test.each([
    ["socialPostContentInvalid", 422],
    ["postMessageQuotaExceeded", 429],
  ])("a %s refusal (%i) of edits the server does not hold keeps the flow open with the error, so they are not lost", async (code, status) => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(new ORPCError(code, { status }))
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.toastError).toHaveBeenCalled()
    expect(h.push).not.toHaveBeenCalled()
    expect(h.studio).not.toHaveBeenCalledWith(FORGET)
  })

  test("a post that cannot be edited any more (409) opens the composer and forgets the entry", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(
      new ORPCError("socialPostNotEditable", { status: 409 }),
    )
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.push).toHaveBeenCalledWith(`/space/${W}/posts/p1/edit`)
    expect(h.studio).toHaveBeenCalledWith(FORGET)
  })

  test("a refusal that will not go away (404) closes the flow instead of trapping the seller", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(new ORPCError("notFound", { status: 404 }))
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.toastError).toHaveBeenCalled()
    expect(h.push).toHaveBeenCalledWith(POSTS)
    // The post is gone: there is nothing left to forget.
    expect(h.studio).not.toHaveBeenCalled()
  })

  test("a server failure (500) keeps the flow open", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(new ORPCError("INTERNAL", { status: 500 }))
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.push).not.toHaveBeenCalled()
  })

  test("a failed save keeps the flow open and says so", async () => {
    h.get.mockResolvedValue(resumable(NOW))
    h.update.mockRejectedValue(new Error("down"))
    await mount(flow({ resumeId: "p1" }))
    await pressBack()
    await flush()
    expect(h.toastError).toHaveBeenCalled()
    expect(h.push).not.toHaveBeenCalled()
  })

  test("Continue on a post changed in the composer opens the composer instead", async () => {
    h.get.mockResolvedValue(resumable(1000, 1, 5000))
    await mount(flow({ resumeId: "p1" }))
    // A few more ticks: the hand-over happens once, it does not repeat.
    await flush()
    await flush()
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push).toHaveBeenCalledWith(`/space/${W}/posts/p1/edit`)
    expect(h.studio).toHaveBeenCalledTimes(1)
    expect(h.studio).toHaveBeenCalledWith(FORGET_TAKEN_OVER)
    expect(h.update).not.toHaveBeenCalled()
  })

  test("Stop aborts the request and a late answer changes nothing", async () => {
    let signal: AbortSignal | null = null
    let late: (value: unknown) => void = () => undefined
    h.autoDraft.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) => {
        signal = options.signal
        return new Promise((resolve) => {
          late = resolve
        })
      },
    )
    await mount(flow())
    await press(button("stub-ideas"))
    expect(document.body.textContent).toContain("AI is preparing your post")
    await press(button("Stop"))
    expect((signal as AbortSignal | null)?.aborted).toBe(true)
    await act(() =>
      late({
        idea: null,
        media: [],
        missingFacts: [],
        needsBusinessDescription: false,
        opening: "x",
        time: null,
        variants: [{ provider: "facebook", text: "late" }],
      }),
    )
    await flush()
    expect(document.body.textContent).toContain("stub-ideas")
    expect(document.body.textContent).not.toContain("stub-review")
  })

  test("when the page needs describing first, Choose for me tells the seller instead of moving on", async () => {
    h.autoDraft.mockResolvedValue({ needsBusinessDescription: true })
    await mount(flow())
    await press(button("stub-ideas"))

    expect(h.toastInfo).toHaveBeenCalledWith(
      messages.socialPostsAi.guided.step1.needsAboutFirst,
    )
    expect(document.body.textContent).toContain("stub-ideas")
    expect(document.body.textContent).not.toContain("stub-review")
  })

  test("Try again after a failed run sends a new key", async () => {
    h.autoDraft.mockRejectedValueOnce(new Error("down"))
    h.autoDraft.mockReturnValue(new Promise(() => undefined))
    await mount(flow())
    await press(button("stub-ideas"))
    expect(h.autoDraft.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()
    await press(button("Try again"))
    expect(h.autoDraft.mock.calls[1]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
  })
})

describe("In progress", () => {
  const inProgress = (...ids: string[]) =>
    h.list.mockResolvedValue({
      items: ids.map((id) => resumable(NOW, 2, NOW, id)),
    })
  const list = (
    props: { readOnly?: boolean; onContinue?: () => void } = {},
  ) => (
    <InProgressDrafts
      onContinue={props.onContinue ?? vi.fn()}
      readOnly={props.readOnly ?? false}
      workspaceId={W}
    />
  )

  test("lists the drafts the server keeps the flow's state for, on any device", async () => {
    inProgress("p1")
    await mount(list())
    expect(h.list).toHaveBeenCalledWith(
      expect.objectContaining({ aiStudio: "guided", workspaceId: W }),
    )
    expect(document.body.textContent).toContain("In progress")
    expect(document.body.querySelectorAll("li")).toHaveLength(1)
    expect(document.body.textContent).toContain("Price [PRICE]")
  })

  test("renders nothing when nothing is in progress", async () => {
    await mount(list())
    expect(document.body.textContent).not.toContain("In progress")
  })

  test("Continue hands the post back", async () => {
    inProgress("p1")
    const onContinue = vi.fn()
    await mount(list({ onContinue }))
    await press(button("Continue"))
    expect(onContinue).toHaveBeenCalledWith("p1")
  })

  test("Delete asks first, then removes the draft", async () => {
    inProgress("p1")
    h.remove.mockResolvedValue({})
    await mount(list())
    await press(
      Array.from(document.body.querySelectorAll("button")).find(
        (element) => element.textContent === "Delete",
      ),
    )
    expect(h.remove).not.toHaveBeenCalled()
    await press(
      Array.from(document.body.querySelectorAll("button"))
        .filter((element) => element.textContent === "Delete")
        .at(-1),
    )
    expect(h.remove).toHaveBeenCalledWith({ id: "p1", workspaceId: W })
  })

  test("a blocked workspace cannot continue or delete", async () => {
    inProgress("p1")
    await mount(list({ readOnly: true }))
    expect((button("Continue") as HTMLButtonElement).disabled).toBe(true)
  })
})
