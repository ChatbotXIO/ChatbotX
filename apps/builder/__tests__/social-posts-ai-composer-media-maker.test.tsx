// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  readMediaJob,
  rememberMediaJob,
} from "../src/features/social-posts-ai/lib/media-job-memory"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  getMedia: vi.fn(),
  handlers: {} as Record<string, (event: unknown) => void>,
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
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation(() => ({})),
      privateCreateMediaAPI: mutation((input) => h.create(input)),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateGetStatusAPI: query("status", () => ({
        ai: { canDrawImages: true, canMakeVideo: true, canSpeak: true },
        limits: { maxScenes: 6 },
      })),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.handlers = handlers
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: h.toastInfo }),
}))

const { useComposerMediaMaker } = await import(
  "../src/features/social-posts-ai/components/composer-media-maker"
)

const W = "ws-1"
const VIDEO_FILE = {
  aiGenerated: true,
  id: "v1",
  mimeType: "video/mp4",
  name: "v.mp4",
  url: "https://cdn.example.com/v.mp4",
}
let container: HTMLDivElement
let root: Root
const attachVideo = vi.fn()

const Host = ({
  initialVideoJobId,
  postId,
  scope = "composer-x",
  signature = "[]",
  unsaved = !postId,
  isImageBusy = false,
}: {
  initialVideoJobId?: string
  isImageBusy?: boolean
  postId?: string
  scope?: string
  signature?: string
  unsaved?: boolean
}) => {
  const maker = useComposerMediaMaker({
    language: null,
    attachVideo,
    images: [],
    initialVideoJobId,
    postId,
    postText: "Cà phê muối. Lạnh và béo. Ghé quán nhé.",
    scope,
    signature,
    unsaved,
    workspaceId: W,
  })
  const actions = maker.actionsFor({ drawImage: vi.fn(), isImageBusy: false })
  return (
    <div>
      <button
        disabled={!actions?.canMakeVideo}
        onClick={() => actions?.makeVideo()}
        type="button"
      >
        open
      </button>
      {maker.panelFor({ isImageBusy })}
    </div>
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
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === text,
  )
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(() => {
  sessionStorage.clear()
  h.create.mockResolvedValue({ id: "job-1" })
  h.getMedia.mockResolvedValue({
    errorCode: null,
    id: "job-1",
    kind: "video",
    progress: { done: 0, total: 3 },
    resultFileIds: [],
    resultFiles: [],
    status: "running",
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("composer video", () => {
  test("opens the scene editor with scenes made from the post's words, nothing is made until Render video", async () => {
    await render(<Host />)

    await press(button("open"))

    expect(document.body.textContent).toContain("Cà phê muối.")
    expect(h.create).not.toHaveBeenCalled()
  })

  test("a saved draft's id goes with the job so the server attaches the video", async () => {
    await render(<Host postId="post-5" scope="post-5" />)
    await press(button("open"))

    await press(button("Render video"))

    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        attachToSocialPostId: "post-5",
        kind: "video",
      }),
    )
  })

  test("Render video waits while an image is being made, and says why", async () => {
    await render(<Host isImageBusy />)
    await press(button("open"))

    expect(button("Render video")?.hasAttribute("disabled")).toBe(true)
    expect(document.body.textContent).toContain("Another image or video")
  })

  test("a post that is not saved sends no post id", async () => {
    await render(<Host />)
    await press(button("open"))

    await press(button("Render video"))

    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty(
      "attachToSocialPostId",
    )
  })

  test("a finished video is placed when the files are the ones seen at the press, and never when they changed", async () => {
    await render(<Host signature="[]" />)
    await press(button("open"))
    await press(button("Render video"))
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "video",
      progress: { done: 3, total: 3 },
      resultFileIds: ["v1"],
      resultFiles: [VIDEO_FILE],
      status: "ready",
    })

    await render(<Host signature='["own"]' />)
    await act(() =>
      h.handlers.aiMediaJobChanged?.({ data: { jobId: "job-1" } }),
    )
    await flush()

    expect(attachVideo).not.toHaveBeenCalled()
    expect(h.toastInfo).toHaveBeenCalled()
  })

  test.each([
    ["[]", true],
    ['["own"]', false],
  ])("a video job resumed from the draft (another device's) is placed only where there is no file yet (files %s)", async (signature, placed) => {
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-9",
      kind: "video",
      progress: { done: 3, total: 3 },
      resultFileIds: ["v1"],
      resultFiles: [VIDEO_FILE],
      status: "ready",
    })

    await render(
      <Host
        initialVideoJobId="job-9"
        postId="post-5"
        scope="post-5"
        signature={signature}
      />,
    )
    await flush()

    expect(attachVideo).toHaveBeenCalledTimes(placed ? 1 : 0)
    expect(h.toastInfo).toHaveBeenCalledTimes(placed ? 0 : 1)
  })

  test("the placed video carries the AI flag the server sent", async () => {
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "video",
      progress: { done: 3, total: 3 },
      resultFileIds: ["v1"],
      resultFiles: [VIDEO_FILE],
      status: "ready",
    })
    await render(<Host signature="[]" />)
    await press(button("open"))

    await press(button("Render video"))

    expect(attachVideo).toHaveBeenCalledWith([
      expect.objectContaining({ aiGenerated: true, id: "v1", kind: "video" }),
    ])
  })

  test("a scheduled post (saved, not a draft) keeps its jobs when its composer closes", async () => {
    rememberMediaJob(W, "post-8", "video", {
      context: "",
      idempotencyKey: "k",
      jobId: "job-1",
      request: null,
      startedAt: Date.now(),
    })
    await render(<Host scope="post-8" unsaved={false} />)
    await act(() => root.unmount())
    root = createRoot(container)

    expect(readMediaJob(W, "post-8", "video")?.jobId).toBe("job-1")
  })

  test("a composer that closes without saving drops its jobs; a saved post's stay", async () => {
    const entry = {
      context: "",
      idempotencyKey: "k",
      jobId: "job-1",
      request: null,
      startedAt: Date.now(),
    }
    rememberMediaJob(W, "composer-x", "video", entry)
    rememberMediaJob(W, "post-5", "video", entry)
    await render(<Host scope="composer-x" />)
    await act(() => root.unmount())
    root = createRoot(container)
    await render(<Host postId="post-5" scope="post-5" />)
    await act(() => root.unmount())
    root = createRoot(container)

    expect(readMediaJob(W, "composer-x", "video")).toBeNull()
    expect(readMediaJob(W, "post-5", "video")?.jobId).toBe("job-1")
  })
})
