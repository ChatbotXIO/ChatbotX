// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  mediaSignature,
  rememberMediaJob,
} from "../src/features/social-posts-ai/lib/media-job-memory"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  create: vi.fn(),
  getMedia: vi.fn(),
  /** Every handler a hook registered: each hook of the screen listens, not only the last. */
  registered: [] as Record<string, (event: unknown) => void>[],
  handlers: {
    aiMediaJobChanged: (event: unknown) => {
      for (const registered of h.registered) {
        registered.aiMediaJobChanged?.(event)
      }
    },
  } as Record<string, (event: unknown) => void>,
  library: {
    current: {
      id: "v9",
      mimeType: "video/mp4",
      name: "mine.mp4",
      url: "https://cdn.example.com/mine.mp4",
    },
  },
  toastError: vi.fn(),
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
      privateCancelMediaAPI: mutation((input) => h.cancel(input)),
      privateCreateMediaAPI: mutation((input) => h.create(input)),
      privateGeneratePostTextAPI: mutation(() => ({})),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateSuggestCarouselAPI: mutation(() => ({})),
      privateWriteVideoPromptAPI: mutation(() => ({})),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.registered.push(handlers)
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({
    children,
    onSelect,
  }: {
    children: React.ReactNode
    onSelect: (file: unknown) => void
  }) => (
    <button
      data-testid="library"
      onClick={() => onSelect(h.library.current)}
      type="button"
    >
      {children}
    </button>
  ),
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: h.toastError, info: h.toastInfo }),
}))

const { StepMedia } = await import(
  "../src/features/social-posts-ai/components/guided/step-media"
)
const { useGuidedMedia } = await import(
  "../src/features/social-posts-ai/hooks/use-guided-media"
)
const { TargetAiFix } = await import(
  "../src/features/social-posts-ai/components/target-ai-fix"
)

const W = "ws-1"
const SCENES = ["One", "Two", "Three"].map((text) => ({ file: null, text }))
const AI = {
  canDrawImages: true,
  canMakeVideo: true,
  canSpeak: true,
  canWrite: false,
  maxScenes: 6,
}
const FILE = {
  id: "v1",
  mimeType: "video/mp4",
  name: "video.mp4",
  url: "https://cdn.example.com/video.mp4",
}
let container: HTMLDivElement
let root: Root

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
  Array.from(document.body.querySelectorAll("button, a")).find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLElement | undefined
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}
type StepProps = Omit<Partial<React.ComponentProps<typeof StepMedia>>, "ai"> & {
  ai?: {
    canDrawImages: boolean
    canMakeVideo: boolean
    canSpeak: boolean
    canWrite: boolean
    maxScenes: number
  }
  onVideoChange?: (media: ComposerMediaFile[]) => void
  scope?: string
}
type ComposerMediaFile = NonNullable<
  React.ComponentProps<typeof StepMedia>["media"]
>[number]

/** Step 3 as the flow runs it: the jobs belong to the flow, the step only shows them. */
const StepHost = ({
  ai = AI,
  onChange = () => undefined,
  onVideoChange = () => undefined,
  scope = "post-1",
  ...rest
}: StepProps) => {
  const media = rest.media ?? []
  const jobs = useGuidedMedia({
    language: null,
    postId: null,
    media,
    onCarouselChange: () => undefined,
    onChange,
    onVideoChange,
    postText: rest.postText ?? "Salt coffee is here",
    scope,
    videoMedia: rest.videoMedia ?? [],
    videoOnlyNames: rest.videoOnlyNames ?? [],
    workspaceId: W,
  })
  return (
    <StepMedia
      blockedNames={[]}
      carouselDestinations={[]}
      header={null}
      language={null}
      media={media}
      onCarouselChange={() => undefined}
      onNext={() => undefined}
      onScenesChange={() => undefined}
      postText="Salt coffee is here"
      productId={null}
      scenes={SCENES}
      videoMedia={[]}
      videoOnlyNames={[]}
      workspaceId={W}
      {...rest}
      ai={{ ...ai, jobs }}
      onChange={onChange}
    />
  )
}
const step = (props: StepProps = {}) => <StepHost {...props} />

beforeEach(() => {
  h.registered.length = 0
  sessionStorage.clear()
  h.create.mockResolvedValue({ id: "job-1" })
  h.cancel.mockResolvedValue({})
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

describe("step 3 video tab: the server's most scenes", () => {
  const addScene = () =>
    Array.from(document.body.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Add a scene"),
    )

  test("a server that allows more scenes keeps the add button", async () => {
    await render(
      step({ ai: { ...AI, maxScenes: 4 }, videoOnlyNames: ["TikTok page"] }),
    )

    expect(addScene()).toBeDefined()
  })

  test("the add button is gone once the list has the server's most scenes", async () => {
    await render(
      step({
        ai: { ...AI, maxScenes: SCENES.length },
        videoOnlyNames: ["TikTok page"],
      }),
    )

    expect(addScene()).toBeUndefined()
  })
})

describe("step 3 video tab", () => {
  test("opens on Video when a page takes video only, with its scenes and a voice switch", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))

    const tabs = Array.from(document.body.querySelectorAll("[role=tab]"))
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "One image",
      "Several images",
      "Video",
    ])
    expect(tabs[2]?.getAttribute("aria-selected")).toBe("true")
    expect(document.body.textContent).toContain("One")
    expect(document.body.textContent).toContain("Three")
    expect(document.body.querySelector("[role=switch]")).not.toBeNull()
  })

  test("opens on the image tab when no page needs video", async () => {
    await render(step())

    expect(
      document.body
        .querySelectorAll("[role=tab]")[0]
        ?.getAttribute("aria-selected"),
    ).toBe("true")
  })

  test("without a voice AI the switch is off and an amber strip says there is no sound", async () => {
    await render(
      step({
        ai: { ...AI, canSpeak: false },
        videoOnlyNames: ["TikTok page"],
      }),
    )

    const voice = document.body.querySelector("[role=switch]")
    expect(voice?.getAttribute("aria-checked")).toBe("false")
    expect(voice?.hasAttribute("data-disabled")).toBe(true)
    expect(document.body.textContent).toContain("no sound")
  })

  test("pressing Render video creates one video job and a second press does nothing", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))

    await press(button("Render video"))
    await press(button("Render video"))

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        kind: "video",
        scenes: [
          { mediaFileId: null, text: "One" },
          { mediaFileId: null, text: "Two" },
          { mediaFileId: null, text: "Three" },
        ],
        voice: true,
        workspaceId: W,
      }),
    )
  })

  test("nothing is created until the button is pressed", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))

    expect(h.create).not.toHaveBeenCalled()
    expect(h.getMedia).not.toHaveBeenCalled()
  })

  test("shows the scene the worker is on, from the job and not from polling", async () => {
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "video",
      progress: { done: 1, total: 3 },
      resultFileIds: [],
      resultFiles: [],
      status: "running",
    })
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))

    expect(document.body.textContent).toContain("scene 2 / 3")
    expect(button("Render video")?.hasAttribute("disabled")).toBe(true)
    expect(h.getMedia).toHaveBeenCalledTimes(1)
  })

  test("closing and reopening the screen shows the same job, not a new one", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))
    await act(() => root.unmount())
    root = createRoot(container)

    await render(step({ videoOnlyNames: ["TikTok page"] }))

    expect(h.getMedia).toHaveBeenLastCalledWith({ id: "job-1", workspaceId: W })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain("Rendering the video")
  })

  const readyVideo = {
    errorCode: null,
    id: "job-1",
    kind: "video",
    progress: { done: 3, total: 3 },
    resultFileIds: ["v1"],
    resultFiles: [FILE],
    status: "ready",
  }
  const OWN_IMAGE = {
    id: "own",
    kind: "image" as const,
    mimeType: "image/png",
    name: "own.png",
    url: "https://cdn.example.com/own.png",
  }

  test("a finished video becomes the own file of the pages that take video only, and the shared image stays", async () => {
    const onChange = vi.fn()
    const onVideoChange = vi.fn()
    h.getMedia.mockResolvedValue(readyVideo)
    await render(
      step({
        media: [OWN_IMAGE],
        onChange,
        onVideoChange,
        videoOnlyNames: ["TikTok page"],
      }),
    )
    await press(button("Render video"))

    expect(onVideoChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: "v1", kind: "video" }),
    ])
    expect(onChange).not.toHaveBeenCalled()
  })

  test("with no page that takes video only a video is the shared file only when the post has none", async () => {
    const onChange = vi.fn()
    h.getMedia.mockResolvedValue(readyVideo)
    await render(step({ media: [OWN_IMAGE], onChange }))
    await press(
      Array.from(
        document.body.querySelectorAll("[role=tab]"),
      )[2] as HTMLElement,
    )
    await press(button("Render video"))

    expect(onChange).not.toHaveBeenCalled()
    expect(h.toastInfo).toHaveBeenCalled()
  })

  test("a video that finishes after the seller changed the files never replaces them", async () => {
    const onVideoChange = vi.fn()
    await render(step({ onVideoChange, videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))
    h.getMedia.mockResolvedValue(readyVideo)

    await render(
      step({
        media: [OWN_IMAGE],
        onVideoChange,
        videoOnlyNames: ["TikTok page"],
      }),
    )
    await act(() =>
      h.handlers.aiMediaJobChanged?.({ data: { jobId: "job-1" } }),
    )
    await flush()

    expect(onVideoChange).not.toHaveBeenCalled()
    expect(h.toastInfo).toHaveBeenCalled()
  })

  test("a video the seller picks from the library must be a video", async () => {
    const onVideoChange = vi.fn()
    await render(step({ onVideoChange, videoOnlyNames: ["TikTok page"] }))
    const upload = Array.from(
      document.body.querySelectorAll("[data-testid=library]"),
    ).at(-1) as HTMLElement

    h.library.current = {
      id: "i1",
      mimeType: "image/png",
      name: "a.png",
      url: "https://cdn.example.com/a.png",
    }
    await press(upload)
    expect(onVideoChange).not.toHaveBeenCalled()
    expect(h.toastError).toHaveBeenCalled()

    h.library.current = {
      id: "v9",
      mimeType: "video/mp4",
      name: "mine.mp4",
      url: "https://cdn.example.com/mine.mp4",
    }
    await press(upload)
    expect(onVideoChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: "v9", kind: "video" }),
    ])
  })

  test("a failed job says why in plain words and a retry makes a fresh job", async () => {
    h.getMedia.mockResolvedValue({
      errorCode: "sceneImageMissing",
      id: "job-1",
      kind: "video",
      progress: { done: 0, total: 3 },
      resultFileIds: [],
      resultFiles: [],
      status: "failed",
    })
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))

    expect(document.body.textContent).toContain("removed from your library")

    await press(button("Try again"))

    expect(h.create).toHaveBeenCalledTimes(2)
    const keys = h.create.mock.calls.map(
      ([input]) => (input as { idempotencyKey: string }).idempotencyKey,
    )
    expect(new Set(keys).size).toBe(2)
  })

  test("Stop cancels the job", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))

    await press(button("Stop"))

    expect(h.cancel).toHaveBeenCalledWith({ id: "job-1", workspaceId: W })
  })

  test("a page that takes video only and has none gets a button to make one", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(
      Array.from(
        document.body.querySelectorAll("[role=tab]"),
      )[0] as HTMLElement,
    )

    expect(document.body.textContent).toContain("TikTok page takes video only")
    await press(button("Make a video"))
    expect(
      Array.from(document.body.querySelectorAll("[role=tab]"))[2]?.getAttribute(
        "aria-selected",
      ),
    ).toBe("true")
  })
})

describe("step 3 media jobs of the flow", () => {
  const request = {
    aspect: "1:1" as const,
    kind: "image" as const,
    text: "Salt coffee is here",
  }

  test("the flow never asks the server to attach: a resumed flow's save would be refused with 409 after it", async () => {
    await render(step({ scope: "post-9" }))
    await press(button("Create an image for this post"))
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty(
      "attachToSocialPostId",
    )

    await act(() => root.unmount())
    root = createRoot(container)
    sessionStorage.clear()
    h.create.mockClear()
    await render(step({ scope: "post-9", videoOnlyNames: ["TikTok page"] }))
    await press(button("Render video"))

    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty(
      "attachToSocialPostId",
    )
  })

  test("a resumed flow adopts the job it left running: the file goes into its own state", async () => {
    const onChange = vi.fn()
    rememberMediaJob(W, "post-9", "image", {
      context: mediaSignature([]),
      idempotencyKey: "k",
      jobId: "job-1",
      request,
      startedAt: Date.now(),
    })
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "image",
      progress: { done: 1, total: 1 },
      resultFileIds: ["i1"],
      resultFiles: [
        {
          aiGenerated: true,
          id: "i1",
          mimeType: "image/jpeg",
          name: "ai.jpg",
          url: "https://cdn.example.com/ai.jpg",
        },
      ],
      status: "ready",
    })

    await render(step({ onChange, scope: "post-9" }))

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ aiGenerated: true, id: "i1" }),
    ])
  })

  test("a file the AI made is labelled from the file's own flag", async () => {
    await render(
      step({
        media: [{ ...OWN_IMAGE_AI }],
      }),
    )

    expect(document.body.textContent).toContain("Drawn by AI")
  })

  test("Render video waits, and says why, when a scene needs drawing and no image AI is connected", async () => {
    await render(
      step({
        ai: { ...AI, canDrawImages: false },
        videoOnlyNames: ["TikTok page"],
      }),
    )

    expect(button("Render video")?.hasAttribute("disabled")).toBe(true)
    expect(document.body.textContent).toContain("needs an AI that can draw")
  })

  test("Render video waits while the image job runs, and the image button waits for the video", async () => {
    await render(step({ videoOnlyNames: ["TikTok page"] }))
    await press(
      Array.from(
        document.body.querySelectorAll("[role=tab]"),
      )[0] as HTMLElement,
    )
    await press(button("Create an image for this post"))
    await press(
      Array.from(
        document.body.querySelectorAll("[role=tab]"),
      )[2] as HTMLElement,
    )

    expect(button("Render video")?.hasAttribute("disabled")).toBe(true)
    expect(document.body.textContent).toContain("Another image or video")
  })

  test("a scene that has a picture needs no image AI", async () => {
    const withPictures = SCENES.map((scene) => ({
      ...scene,
      file: {
        id: "p1",
        kind: "image" as const,
        mimeType: "image/png",
        name: "p",
        url: "https://cdn.example.com/p.png",
      },
    }))
    await render(
      step({
        ai: { ...AI, canDrawImages: false },
        scenes: withPictures,
        videoOnlyNames: ["TikTok page"],
      }),
    )

    expect(button("Render video")?.hasAttribute("disabled")).toBe(false)
  })

  test("the tabs are a tablist that controls one panel", async () => {
    await render(step())

    const tab = document.body.querySelector("[role=tab]") as HTMLElement
    const panel = document.getElementById(
      tab.getAttribute("aria-controls") ?? "",
    )
    expect(panel?.getAttribute("role")).toBe("tabpanel")
  })
})

const OWN_IMAGE_AI = {
  aiGenerated: true,
  id: "ai1",
  kind: "image" as const,
  mimeType: "image/jpeg",
  name: "ai.jpg",
  url: "https://cdn.example.com/ai.jpg",
}

describe("step 3 AI image row", () => {
  test("creates one image from the post text only when pressed", async () => {
    await render(step())

    expect(h.create).not.toHaveBeenCalled()
    await press(button("Create an image for this post"))
    await press(button("Create an image for this post"))

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "1:1",
        kind: "image",
        text: "Salt coffee is here",
      }),
    )
  })

  test("a finished image is added when nothing is chosen and the row labels it AI", async () => {
    const onChange = vi.fn()
    h.getMedia.mockResolvedValue({
      errorCode: null,
      id: "job-1",
      kind: "image",
      progress: { done: 1, total: 1 },
      resultFileIds: ["i1"],
      resultFiles: [
        {
          aiGenerated: true,
          id: "i1",
          mimeType: "image/jpeg",
          name: "ai.jpg",
          url: "https://cdn.example.com/ai.jpg",
        },
      ],
      status: "ready",
    })
    await render(step({ onChange }))
    await press(button("Create an image for this post"))

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ aiGenerated: true, id: "i1", kind: "image" }),
    ])
  })

  test("without an image AI the row says how to connect one and creates nothing", async () => {
    await render(step({ ai: { ...AI, canDrawImages: false } }))

    expect(document.body.textContent).toContain("Connect an AI that can draw")
    expect(button("Create an image for this post")).toBeUndefined()
  })

  test("a refused request says why and the button works again", async () => {
    h.create.mockRejectedValueOnce(
      Object.assign(new Error("busy"), { code: "mediaJobInProgress" }),
    )
    await render(step())

    await press(button("Create an image for this post"))

    expect(button("Create an image for this post")).toBeDefined()
    await press(button("Create an image for this post"))
    expect(h.create).toHaveBeenCalledTimes(2)
  })
})

describe("composer card", () => {
  const actions = (over = {}) => ({
    canDrawImages: true,
    canMakeVideo: true,
    drawImage: vi.fn(),
    isBusy: false,
    makeVideo: vi.fn(),
    ...over,
  })
  const fix = (
    props: Partial<React.ComponentProps<typeof TargetAiFix>> = {},
  ) => (
    <TargetAiFix
      canWrite
      currentMedia={[]}
      destinationId="d1"
      destinationName="Page"
      disabled={false}
      language={null}
      onChange={vi.fn()}
      onUseMedia={vi.fn()}
      productImages={[]}
      provider="facebook"
      review={[{ code: "mediaRequired", destinationId: "d1", detail: "" }]}
      sourceText="Hello"
      target={{ customised: false, text: "" }}
      workspaceId={W}
      {...props}
    />
  )

  test("a page that needs an image offers to create one, once", async () => {
    const media = actions()
    await render(fix({ media }))

    await press(button("Create an image for this post"))

    expect(media.drawImage).toHaveBeenCalledTimes(1)
    expect(button("Create a video from this post")).toBeUndefined()
  })

  test("a page that takes video only and has none offers to create a video", async () => {
    const media = actions()
    await render(fix({ media, provider: "tiktok", review: [] }))

    await press(button("Create a video from this post"))

    expect(media.makeVideo).toHaveBeenCalledTimes(1)
    expect(button("Create an image for this post")).toBeUndefined()
  })

  test("a page with a video of its own does not offer another, whatever the shared files are", async () => {
    await render(
      fix({
        currentMedia: [],
        media: actions(),
        ownMedia: [
          {
            id: "v1",
            kind: "video",
            mimeType: "video/mp4",
            name: "v",
            url: "https://x/v.mp4",
          },
        ],
        provider: "tiktok",
        review: [],
      }),
    )

    expect(button("Create a video from this post")).toBeUndefined()
  })

  test("the buttons wait while a job runs and hide when the post already has the media", async () => {
    await render(fix({ media: actions({ isBusy: true }) }))
    expect(
      button("Create an image for this post")?.hasAttribute("disabled"),
    ).toBe(true)

    await render(
      fix({
        currentMedia: [
          {
            id: "v1",
            kind: "video",
            mimeType: "video/mp4",
            name: "v",
            url: "https://x/v.mp4",
          },
        ],
        media: actions(),
        provider: "tiktok",
        review: [],
      }),
    )
    expect(button("Create a video from this post")).toBeUndefined()
  })
})
