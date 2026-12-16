// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useReducer } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { buildContent } from "../src/features/social-posts/lib/composer-state"
import {
  mediaSignature,
  readMediaJob,
  remapMediaJobContexts,
} from "../src/features/social-posts-ai/lib/media-job-memory"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  getMedia: vi.fn(),
  suggest: vi.fn(),
  handlers: [] as Record<string, (event: unknown) => void>[],
  toastInfo: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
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

vi.mock("../src/features/social-posts-ai/hooks/use-ai-studio-update", () => ({
  useAiStudioUpdate: () => ({ mutate: vi.fn() }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    productsAPI: {
      listProductsAuthorizedAPI: query("products", () => ({
        data: [],
        pageCount: 1,
      })),
    },
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation(() => ({})),
      privateCreateMediaAPI: mutation((input) => h.create(input)),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateSuggestCarouselAPI: mutation((input) => h.suggest(input)),
      privateWriteVideoPromptAPI: mutation(() => ({})),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.handlers.push(handlers)
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock("../src/features/social-posts/components/destination-picker", () => ({
  DestinationPicker: () => null,
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: h.toastInfo,
    success: vi.fn(),
  }),
}))

const { useGuidedMedia } = await import(
  "../src/features/social-posts-ai/hooks/use-guided-media"
)
const { StepMedia } = await import(
  "../src/features/social-posts-ai/components/guided/step-media"
)
const { StepReview } = await import(
  "../src/features/social-posts-ai/components/guided/step-review"
)
const { guidedFlowReducer, initialGuidedFlowState, toComposerState } =
  await import("../src/features/social-posts-ai/lib/guided-flow-state")

const W = "ws-1"
const SCHEDULE_LABEL = /Schedule for/
const FILE = {
  aiGenerated: true,
  id: "v1",
  mimeType: "video/mp4",
  name: "v.mp4",
  url: "https://cdn.example.com/v.mp4",
}
const READY = {
  errorCode: null,
  id: "job-1",
  kind: "video",
  progress: { done: 3, total: 3 },
  resultFileIds: ["v1"],
  resultFiles: [FILE],
  status: "ready",
}
const RUNNING = {
  ...READY,
  progress: { done: 1, total: 3 },
  resultFileIds: [],
  resultFiles: [],
  status: "running",
}
const GROUPS = [
  {
    destinations: [
      { id: "d1", name: "TikTok page", provider: "tiktok", state: "ready" },
    ],
    provider: "tiktok",
  },
]
const AI = {
  canDrawImages: true,
  canMakeVideo: true,
  canSpeak: false,
  canWrite: true,
  maxScenes: 6,
}

let container: HTMLDivElement
let root: Root
let latest: ReturnType<typeof initialGuidedFlowState>

/** The flow as it runs the jobs: the state, the reducer, and step 3 or step 5 on top of it. */
const Flow = ({
  initialJobIds,
  initialMedia = [],
  initialVideoMedia,
  step,
}: {
  /** The jobs another device left on the draft. */
  initialJobIds?: { videoJobId: string }
  initialMedia?: ReturnType<typeof initialGuidedFlowState>["media"]
  /** A video the page that takes video only already has. */
  initialVideoMedia?: ReturnType<typeof initialGuidedFlowState>["media"]
  step: 3 | 5
}) => {
  const [state, dispatch] = useReducer(guidedFlowReducer, {
    ...initialGuidedFlowState(["d1"]),
    media: initialMedia,
    videoMedia: initialVideoMedia,
    step,
    time: { at: new Date(Date.now() + 3_600_000).toISOString() },
    variants: [
      { provider: "tiktok", text: "One. Two. Three. Four words here." },
    ],
  })
  latest = state
  const jobs = useGuidedMedia({
    language: null,
    initialJobIds,
    postId: null,
    media: state.media,
    onCarouselChange: (carousel) => dispatch({ carousel, type: "setCarousel" }),
    onChange: (media) => dispatch({ media, type: "setMedia" }),
    onVideoChange: (media) => dispatch({ media, type: "setVideoMedia" }),
    postText: state.variants[0]?.text ?? "",
    scope: "guided-test",
    videoMedia: state.videoMedia ?? [],
    videoOnlyNames: ["TikTok page"],
    workspaceId: W,
  })
  return (
    <>
      <button
        onClick={() => dispatch({ step: step === 3 ? 5 : 3, type: "goTo" })}
        type="button"
      >
        go-{step === 3 ? "5" : "3"}
      </button>
      {state.step === 3 ? (
        <StepMedia
          ai={{ ...AI, jobs }}
          blockedNames={[]}
          carousel={state.carousel}
          carouselDestinations={[]}
          header={null}
          language={null}
          media={state.media}
          onCarouselChange={(carousel) =>
            dispatch({ carousel, type: "setCarousel" })
          }
          onChange={(media) => dispatch({ media, type: "setMedia" })}
          onNext={() => dispatch({ step: 5, type: "goTo" })}
          onScenesChange={(scenes) => dispatch({ scenes, type: "setScenes" })}
          postText={state.variants[0]?.text ?? ""}
          productId={null}
          scenes={state.scenes}
          videoMedia={state.videoMedia ?? []}
          videoOnlyNames={["TikTok page"]}
          workspaceId={W}
        />
      ) : (
        <StepReview
          dispatch={dispatch}
          groups={GROUPS as never}
          header={null}
          isSaving={false}
          issues={[]}
          jobs={jobs}
          onSaveDraft={() => undefined}
          onSubmit={() => undefined}
          state={state}
          workspaceId={W}
        />
      )}
    </>
  )
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (node: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const button = (text: string | RegExp) =>
  Array.from(document.body.querySelectorAll("button")).find((element) =>
    typeof text === "string"
      ? element.textContent?.trim() === text
      : text.test(element.textContent ?? ""),
  )
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}
/** The realtime event, as the socket delivers it: to every hook that listens, in whatever order they registered. */
const deliver = async (jobId: string) => {
  await act(() => {
    for (const handlers of h.handlers) {
      handlers.aiMediaJobChanged?.({ data: { jobId } })
    }
  })
  await flush()
}

beforeEach(() => {
  sessionStorage.clear()
  h.handlers.length = 0
  h.create.mockResolvedValue({ id: "job-1" })
  h.getMedia.mockResolvedValue(RUNNING)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("a job resumed from the server (no press to compare with)", () => {
  test("a finished video is placed when its place is empty", async () => {
    h.getMedia.mockResolvedValue(READY)

    await render(<Flow initialJobIds={{ videoJobId: "job-1" }} step={3} />)
    await flush()

    expect(latest.videoMedia).toEqual([
      expect.objectContaining({ id: "v1", kind: "video" }),
    ])
  })

  test("a finished video is kept in the library when the place already has one", async () => {
    h.getMedia.mockResolvedValue(READY)
    const mine = { ...FILE, id: "own", name: "own.mp4" }

    await render(
      <Flow
        initialJobIds={{ videoJobId: "job-1" }}
        initialVideoMedia={[mine as never]}
        step={3}
      />,
    )
    await flush()

    expect(latest.videoMedia).toEqual([expect.objectContaining({ id: "own" })])
    expect(h.toastInfo).toHaveBeenCalled()
  })
})

describe("a job pressed with a product image", () => {
  const address = "https://shop.example.com/p.jpg"
  const product = {
    id: null,
    kind: "image" as const,
    mimeType: "image/*",
    name: "p.jpg",
    url: address,
  }

  test("is still placed when the flow is reopened after the save made the image a library file", async () => {
    await render(<Flow initialMedia={[product]} step={3} />)
    await press(button("Render video"))
    expect(readMediaJob(W, "guided-test", "video")?.context).toBe(
      mediaSignature([product]),
    )
    await act(() => root.unmount())
    root = createRoot(container)

    // The save imported the address as a library file and remapped the jobs.
    remapMediaJobContexts(W, new Map([[address, { id: "m1" }]]))
    h.getMedia.mockResolvedValue(READY)
    await render(<Flow initialMedia={[{ ...product, id: "m1" }]} step={3} />)
    await flush()

    expect(latest.videoMedia).toEqual([
      expect.objectContaining({ id: "v1", kind: "video" }),
    ])
  })

  test("without the remap the paid video would be kept in the library only (what the remap prevents)", async () => {
    await render(<Flow initialMedia={[product]} step={3} />)
    await press(button("Render video"))
    await act(() => root.unmount())
    root = createRoot(container)

    h.getMedia.mockResolvedValue(READY)
    await render(<Flow initialMedia={[{ ...product, id: "m1" }]} step={3} />)
    await flush()

    expect(latest.videoMedia).toBeUndefined()
  })
})

describe("the guided flow's media jobs outlive step 3", () => {
  test("a video pressed at step 3 and ready at step 5 is in the content the flow saves", async () => {
    await render(<Flow step={3} />)
    await press(button("Render video"))
    await press(button("go-5"))

    h.getMedia.mockResolvedValue(READY)
    await deliver("job-1")
    await flush()

    expect(latest.videoMedia).toEqual([
      expect.objectContaining({ aiGenerated: true, id: "v1", kind: "video" }),
    ])
    const content = buildContent(toComposerState(latest, () => "tiktok"))
    expect(content.targets?.[0]?.media).toEqual([{ mediaLibraryFileId: "v1" }])
  })

  test("a video the page already has is never replaced by a new one; the new one stays in the library", async () => {
    const existing = {
      id: "own-video",
      kind: "video" as const,
      mimeType: "video/mp4",
      name: "own.mp4",
      url: "https://cdn.example.com/own.mp4",
    }
    await render(<Flow initialVideoMedia={[existing]} step={3} />)
    await press(button("Render video"))

    h.getMedia.mockResolvedValue(READY)
    await deliver("job-1")

    expect(latest.videoMedia).toEqual([existing])
    expect(h.toastInfo).toHaveBeenCalled()
  })

  test("while the job runs, step 5 shows it, will not schedule, and says why; when it is ready the button works", async () => {
    await render(<Flow step={3} />)
    await press(button("Render video"))
    await press(button("go-5"))

    const schedule = button(SCHEDULE_LABEL)
    expect(schedule?.hasAttribute("disabled")).toBe(true)
    expect(document.body.textContent).toContain("still being made")
    expect(document.body.textContent).toContain("Rendering the video")

    h.getMedia.mockResolvedValue(READY)
    await deliver("job-1")
    await flush()

    expect(button(SCHEDULE_LABEL)?.hasAttribute("disabled")).toBe(false)
    expect(document.body.textContent).not.toContain("still being made")
  })

  test("saving as a draft is still possible while the job runs: the job stays remembered for the post", async () => {
    await render(<Flow step={3} />)
    await press(button("Render video"))
    await press(button("go-5"))

    expect(button("Save draft")?.hasAttribute("disabled")).toBe(false)
  })
})

describe("the carousel job beside the video job", () => {
  const CAROUSEL_READY = {
    errorCode: null,
    id: "job-c",
    kind: "carousel",
    progress: { done: 2, total: 2 },
    resultFileIds: ["s1", "s2"],
    resultFiles: ["s1", "s2"].map((id) => ({
      aiGenerated: false,
      id,
      mimeType: "image/png",
      name: `${id}.png`,
      url: `https://cdn.example.com/${id}.png`,
    })),
    status: "ready",
  }

  test("the events of both jobs reach their own job, whatever order the hooks registered in", async () => {
    h.suggest.mockResolvedValue({
      kind: "sales",
      missingFacts: [],
      reason: "r",
      slides: [
        { body: null, headline: "One" },
        { body: null, headline: "Two" },
        { body: null, headline: "Three" },
        { body: null, headline: "Four" },
      ],
    })
    h.create.mockImplementation((input: { kind: string }) => ({
      id: input.kind === "carousel" ? "job-c" : "job-1",
    }))
    h.getMedia.mockImplementation(({ id }: { id: string }) =>
      id === "job-c" ? { ...CAROUSEL_READY, status: "running" } : RUNNING,
    )
    await render(<Flow step={3} />)

    await press(button("Render video"))
    h.getMedia.mockImplementation(({ id }: { id: string }) =>
      id === "job-c" ? { ...CAROUSEL_READY, status: "running" } : READY,
    )
    await deliver("job-1")
    expect(latest.videoMedia).toEqual([expect.objectContaining({ id: "v1" })])

    await press(button("Several images"))
    await press(button("Write the slides"))
    await press(button("Make the images"))
    h.getMedia.mockImplementation(({ id }: { id: string }) =>
      id === "job-c" ? CAROUSEL_READY : READY,
    )
    await deliver("job-c")

    expect(latest.media.map((file) => file.id)).toEqual(["s1", "s2"])
    expect(latest.videoMedia).toEqual([expect.objectContaining({ id: "v1" })])
  })

  test("step 5 shows the carousel job while it runs and keeps the schedule button off", async () => {
    h.suggest.mockResolvedValue({
      kind: "sales",
      missingFacts: [],
      reason: "r",
      slides: Array.from({ length: 4 }, (_, index) => ({
        body: null,
        headline: `S${index}`,
      })),
    })
    h.create.mockResolvedValue({ id: "job-c" })
    h.getMedia.mockResolvedValue({ ...CAROUSEL_READY, status: "running" })
    await render(<Flow step={3} />)
    await press(button("Several images"))
    await press(button("Write the slides"))
    await press(button("Make the images"))
    await press(button("go-5"))

    expect(document.body.textContent).toContain("Drawing the slides")
    expect(button(SCHEDULE_LABEL)?.hasAttribute("disabled")).toBe(true)
  })
})
