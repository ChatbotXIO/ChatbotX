// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  create: vi.fn(),
  getMedia: vi.fn(),
  library: {
    current: {
      id: "lib-9",
      mimeType: "image/png",
      name: "chosen.png",
      url: "https://cdn.example.com/chosen.png",
    },
  },
  writePrompt: vi.fn(),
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

vi.mock("../src/features/social-posts-ai/components/ai-in-use-line", () => ({
  AiInUseLine: ({ task }: { task: string }) => <span>{`in use: ${task}`}</span>,
}))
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
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateSuggestCarouselAPI: mutation(() => ({})),
      privateWriteVideoPromptAPI: mutation((input) => h.writePrompt(input)),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: () => undefined,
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
  toast: Object.assign(vi.fn(), { error: vi.fn(), info: vi.fn() }),
}))

const { StepMedia } = await import(
  "../src/features/social-posts-ai/components/guided/step-media"
)
const { useGuidedMedia } = await import(
  "../src/features/social-posts-ai/hooks/use-guided-media"
)

const W = "ws-1"
const MODEL = {
  acceptsRealFaces: false,
  audio: true,
  defaultResolution: "720p" as const,
  defaultWatermark: false,
  watermark: true,
  id: "seedance-test-model",
  maxReferenceImages: 2,
  maxSeconds: 12,
  minSeconds: 4,
  ratios: ["9:16", "16:9"],
  resolutions: ["480p" as const, "720p" as const, "1080p" as const],
  secondsChoices: [5, 8, 10],
}
const connected = (model: Partial<typeof MODEL> = {}) => ({
  canMake: true,
  connected: true,
  model: { ...MODEL, ...model },
  reason: null,
  reasonCode: null,
})
const AI = {
  canDrawImages: true,
  canMakeVideo: true,
  canSpeak: true,
  canWrite: true,
  maxScenes: 6,
}
const photo = (id: string | null) => ({
  id,
  kind: "image" as const,
  mimeType: "image/png",
  name: `${id}.png`,
  url: `https://cdn.example.com/${id}.png`,
})
const AMOUNT = /[$€£₫¥]|\bUSD\b|\bVND\b|\d\s*(dollars|cents)/i
const PROMPT = "A close-up of a salted coffee, cream slowly pouring."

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
const promptBox = () =>
  document.body.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Shot description']",
  )
const type = async (box: HTMLTextAreaElement, value: string) => {
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set
    setter?.call(box, value)
    box.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
/** A ChoiceCard or chip by its title: a card also holds its hint, so its whole text is longer. */
const choice = (title: string) =>
  Array.from(
    document.body.querySelectorAll<HTMLElement>("button[aria-pressed]"),
  ).find(
    (element) =>
      (
        element.querySelector("span")?.textContent ?? element.textContent
      )?.trim() === title,
  )
const pressed = (text: string) =>
  choice(text)?.getAttribute("aria-pressed") === "true"
const createButton = () =>
  Array.from(document.body.querySelectorAll("button")).find((element) =>
    element.textContent?.startsWith("Film video"),
  ) as HTMLButtonElement | undefined

type HostProps = {
  aiVideo?: ReturnType<typeof connected> | Record<string, unknown> | null
  canMakeVideo?: boolean
  media?: ReturnType<typeof photo>[]
}

/** Step 3 as the flow runs it: the jobs and the shot description belong to the flow. */
const Host = ({
  aiVideo = connected(),
  canMakeVideo = true,
  media = [],
}: HostProps) => {
  const jobs = useGuidedMedia({
    language: null,
    postId: null,
    media,
    onCarouselChange: () => undefined,
    onChange: () => undefined,
    onVideoChange: () => undefined,
    postText: "Salted coffee is here",
    scope: "post-1",
    videoMedia: [],
    videoOnlyNames: [],
    workspaceId: W,
  })
  return (
    <StepMedia
      ai={{
        ...AI,
        ...(aiVideo ? { aiVideo: aiVideo as never } : {}),
        canMakeVideo,
        jobs,
      }}
      blockedNames={[]}
      carouselDestinations={[]}
      header={null}
      language={null}
      media={media}
      onCarouselChange={() => undefined}
      onChange={() => undefined}
      onNext={() => undefined}
      onScenesChange={() => undefined}
      postText="Salted coffee is here"
      productId={null}
      videoMedia={[]}
      videoOnlyNames={[]}
      workspaceId={W}
    />
  )
}
const showAiVideo = async (props: HostProps = {}) => {
  await render(<Host {...props} />)
  await press(button("Video"))
  await press(choice("AI films a video"))
}
/** Shows the AI video option and presses "Write the shot description", the paid call. */
const openAiVideo = async (props: HostProps = {}) => {
  await showAiVideo(props)
  await press(button("Write the shot description"))
}
const job = (extra: Record<string, unknown> = {}) => ({
  errorCode: null,
  errorDetail: null,
  id: "job-1",
  kind: "aiVideo",
  progress: { done: 0, total: 0 },
  resultFileIds: [],
  resultFiles: [],
  status: "running",
  ...extra,
})

beforeEach(() => {
  sessionStorage.clear()
  h.writePrompt.mockResolvedValue({ prompt: PROMPT })
  h.create.mockResolvedValue({ id: "job-1" })
  h.cancel.mockResolvedValue({})
  h.getMedia.mockResolvedValue(job())
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("the two ways to make a video", () => {
  test("assembling from images is the default and the AI is not asked until it is chosen", async () => {
    await render(<Host />)
    await press(button("Video"))

    expect(pressed("Assemble from images")).toBe(true)
    expect(pressed("AI films a video")).toBe(false)
    expect(h.writePrompt).not.toHaveBeenCalled()
    expect(createButton()).toBeUndefined()
  })

  test("a status without AI video shows only the slideshow", async () => {
    await render(<Host aiVideo={null} />)
    await press(button("Video"))

    expect(choice("AI films a video")).toBeUndefined()
    expect(button("Render video")).toBeDefined()
  })

  test("a server without the slideshow offers the AI video alone, with no choice to make", async () => {
    await render(<Host canMakeVideo={false} />)
    await press(button("Video"))

    expect(choice("Assemble from images")).toBeUndefined()
    expect(button("Render video")).toBeUndefined()
    expect(button("Write the shot description")).toBeDefined()
  })

  test("a server without the slideshow or AI video shows no video maker at all", async () => {
    await render(<Host aiVideo={null} canMakeVideo={false} />)
    await press(button("Video"))

    expect(choice("Assemble from images")).toBeUndefined()
    expect(button("Render video")).toBeUndefined()
    expect(document.body.textContent).not.toContain(
      "Videos cannot be made on this server yet",
    )
  })
})

describe("the shot description", () => {
  test("showing the AI video option asks nothing until the seller presses the button", async () => {
    await showAiVideo({ media: [photo("lib-1")] })
    expect(h.writePrompt).not.toHaveBeenCalled()

    await press(choice("Assemble from images"))
    await press(choice("AI films a video"))
    expect(h.writePrompt).not.toHaveBeenCalled()
    expect(button("Write the shot description")).toBeDefined()
  })

  test("pressing the button asks once for the description and lets the seller edit it", async () => {
    await openAiVideo({ media: [photo("lib-1")] })

    expect(h.writePrompt).toHaveBeenCalledTimes(1)
    expect(h.writePrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        hasStartImage: true,
        text: "Salted coffee is here",
        workspaceId: W,
      }),
    )
    expect(promptBox()?.value).toBe(PROMPT)

    await type(promptBox() as HTMLTextAreaElement, "My own shot")
    expect(promptBox()?.value).toBe("My own shot")

    await press(choice("Assemble from images"))
    await press(choice("AI films a video"))
    expect(h.writePrompt).toHaveBeenCalledTimes(1)
    expect(promptBox()?.value).toBe("My own shot")
  })
})

describe("the start image, the length and the frame", () => {
  test("starts from the post's library image, and the frame then follows it", async () => {
    await openAiVideo({ media: [photo("lib-1")] })

    expect(document.body.textContent).toContain("Start from this photo")
    expect(document.body.textContent).toContain("The frame follows your image.")
    expect(choice("9:16")).toBeUndefined()
  })

  test("without a start image the seller chooses the frame from the model's ratios", async () => {
    await openAiVideo()
    expect(document.body.textContent).not.toContain("The frame follows")
    expect(pressed("9:16")).toBe(true)

    await press(choice("16:9"))
    await press(createButton())
    await press(button("Yes, film it"))

    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "16:9",
        startMediaFileId: null,
      }),
    )
  })

  test("resolution and watermark are prefilled from the model's defaults", async () => {
    await openAiVideo()
    expect(pressed("720p")).toBe(true)
    expect(document.body.textContent).not.toContain("4k")

    await press(createButton())
    await press(button("Yes, film it"))
    expect(h.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ resolution: "720p", watermark: false }),
    )
  })

  test("a seller can choose another resolution and the watermark before filming", async () => {
    // jsdom has no PointerEvent, which the switch's click handler constructs.
    window.PointerEvent ??= MouseEvent as typeof PointerEvent
    await openAiVideo()
    await press(choice("1080p"))
    const toggle = document.querySelector<HTMLElement>('[role="switch"]')
    await press(toggle as HTMLElement)
    await press(createButton())
    await press(button("Yes, film it"))
    expect(h.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ resolution: "1080p", watermark: true }),
    )
  })

  test("reference mode sends the images as references (never with a start image) and honours the model's count", async () => {
    await openAiVideo({
      media: [photo("lib-1"), photo("lib-2"), photo("lib-3")],
    })
    await press(button("Reference images"))
    expect(document.body.textContent).toContain("2 of 2 images")
    expect(document.body.textContent).toContain("real person")
    await press(createButton())
    await press(button("Yes, film it"))
    const sent = h.create.mock.calls[0][0]
    expect(sent.referenceMediaFileIds).toEqual(["lib-1", "lib-2"])
    expect(sent.startMediaFileId).toBeNull()
    expect(sent.startImageUrl).toBeUndefined()
  })

  test("a seller can choose another start image or remove it", async () => {
    await openAiVideo({ media: [photo("lib-1")] })
    await press(button("Change"))
    await press(createButton())
    await press(button("Yes, film it"))
    expect(h.create.mock.calls[0][0].startMediaFileId).toBe("lib-9")

    h.create.mockClear()
    await act(() => root.unmount())
    root = createRoot(container)
    sessionStorage.clear()
    await openAiVideo({ media: [photo("lib-1")] })
    await press(button("No start image"))
    expect(document.body.textContent).not.toContain("The frame follows")
  })

  test("a picture known only by address (a product's) is sent by that address", async () => {
    await openAiVideo({ media: [photo(null)] })
    expect(document.body.textContent).toContain("Start from this photo")

    await press(createButton())
    await press(button("Yes, film it"))

    const sent = h.create.mock.calls[0][0]
    expect(sent.startImageUrl).toBe("https://cdn.example.com/null.png")
    expect(sent.startMediaFileId).toBeNull()
  })

  test("a start picture whose address no longer loads is skipped and never sent", async () => {
    // A catalog's picture links expire: the first one here is dead.
    await openAiVideo({ media: [photo(null), photo("lib-2")] })
    const dead = document.body.querySelector<HTMLImageElement>(
      'img[src="https://cdn.example.com/null.png"]',
    )
    await act(() => dead?.dispatchEvent(new Event("error")))
    await flush()

    expect(
      document.body.querySelector(
        'img[src="https://cdn.example.com/null.png"]',
      ),
    ).toBeNull()
    await press(createButton())
    await press(button("Yes, film it"))
    const sent = h.create.mock.calls[0][0]
    expect(sent.startMediaFileId).toBe("lib-2")
    expect(sent.startImageUrl).toBeUndefined()
  })

  test("a picture that failed to load can be picked again from the library", async () => {
    const before = h.library.current
    h.library.current = {
      id: "lib-1",
      mimeType: "image/png",
      name: "lib-1.png",
      url: "https://cdn.example.com/lib-1.png",
    }
    onTestFinished(() => {
      h.library.current = before
    })
    await openAiVideo({ media: [photo("lib-1")] })
    const dead = document.body.querySelector<HTMLImageElement>(
      'img[src="https://cdn.example.com/lib-1.png"]',
    )
    await act(() => dead?.dispatchEvent(new Event("error")))
    await flush()

    await press(button("Choose a photo"))
    await press(createButton())
    await press(button("Yes, film it"))
    expect(h.create.mock.calls[0][0].startMediaFileId).toBe("lib-1")
  })

  test("a library image is sent by id and never also by address", async () => {
    await openAiVideo({ media: [photo("lib-1")] })
    await press(createButton())
    await press(button("Yes, film it"))

    expect(h.create.mock.calls[0][0].startImageUrl).toBeUndefined()
  })

  test("the lengths come from the status and 5 is the default when it is allowed", async () => {
    await openAiVideo()
    expect(
      ["5 seconds", "8 seconds", "10 seconds"].map((text) => pressed(text)),
    ).toEqual([true, false, false])
    expect(choice("6 seconds")).toBeUndefined()
  })

  test("a model that allows other lengths shows those, with the first as default", async () => {
    await openAiVideo({ aiVideo: connected({ secondsChoices: [4, 6] }) })
    expect(pressed("4 seconds")).toBe(true)
    expect(choice("6 seconds")).toBeDefined()
    expect(choice("5 seconds")).toBeUndefined()
    expect(createButton()?.textContent).toContain("4 seconds")
  })
})

describe("the cost is confirmed before anything is sent", () => {
  test("the amber strip names the account and shows no amount", async () => {
    await openAiVideo()
    const text = document.body.textContent ?? ""

    expect(text).toContain("charged to your Seedance account")
    expect(text).not.toMatch(AMOUNT)
  })

  test("pressing create opens a confirmation and sends nothing", async () => {
    await openAiVideo()
    await press(createButton())

    expect(h.create).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Film this video?")
  })

  test("declining the confirmation sends nothing, even when pressed again and closed", async () => {
    await openAiVideo()
    await press(createButton())
    await press(button("Not yet"))
    await press(createButton())
    await press(button("Not yet"))

    expect(h.create).not.toHaveBeenCalled()
  })

  test("agreeing sends the request once with confirmedCost true", async () => {
    await openAiVideo({ media: [photo("lib-1")] })
    await type(promptBox() as HTMLTextAreaElement, "Pour the cream")
    await press(choice("8 seconds"))
    await press(createButton())
    await press(button("Yes, film it"))

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: true,
        confirmedCost: true,
        idempotencyKey: expect.any(String),
        kind: "aiVideo",
        prompt: "Pour the cream",
        seconds: 8,
        startMediaFileId: "lib-1",
        workspaceId: W,
      }),
    )
  })

  test("an empty description cannot be sent", async () => {
    h.writePrompt.mockResolvedValue({ prompt: "" })
    await openAiVideo()
    expect(createButton()?.disabled).toBe(true)
  })
})

describe("Seedance is not connected", () => {
  test("the card shows how to connect, with a link, and nothing can be created", async () => {
    await openAiVideo({
      aiVideo: {
        canMake: false,
        connected: false,
        model: null,
        reason: "Connect Seedance",
        reasonCode: "notConnected",
      },
    })

    expect(document.body.textContent).toContain("Connect Seedance")
    const link = button("Connect Seedance") as HTMLAnchorElement
    expect(link.getAttribute("href")).toBe("/space/ws-1/posts/ai-in-use")
    expect(createButton()).toBeUndefined()
    expect(h.writePrompt).not.toHaveBeenCalled()
    expect(pressed("Assemble from images")).toBe(false)
  })
})

describe("progress, cancel and failure", () => {
  const start = async () => {
    await openAiVideo()
    await press(createButton())
    await press(button("Yes, film it"))
  }

  test("stopping a running video asks first: keeping it cancels nothing", async () => {
    await start()
    await flush()
    expect(document.body.textContent).toContain("AI is filming")

    await press(button("Cancel video"))
    expect(document.body.textContent).toContain("Stop making the video?")
    expect(h.cancel).not.toHaveBeenCalled()

    await press(button("Keep going"))
    expect(h.cancel).not.toHaveBeenCalled()
  })

  test("agreeing to stop cancels the job", async () => {
    await start()
    await flush()

    await press(button("Cancel video"))
    await press(button("Stop it"))

    expect(h.cancel).toHaveBeenCalledWith({ id: "job-1", workspaceId: W })
  })

  test.each([
    ["videoRejected", "Nothing was charged"],
    ["videoModelNotOpen", "Nothing was charged"],
    ["videoOptionUnsupported", "Nothing was charged"],
    ["videoStartImageMissing", "Nothing was charged"],
    ["videoStartImageInvalid", "Nothing was charged"],
    ["videoReferenceImageInvalid", "Nothing was charged"],
    ["videoReferenceImageMissing", "Nothing was charged"],
    ["videoAccountOverdue", "Nothing was charged"],
    ["videoQuotaExceeded", "Nothing was charged"],
    ["videoRealFaceRejected", "real person"],
    ["videoContentRejected", "sensitive or copyrighted"],
    ["rateLimited", "Nothing was charged"],
    ["videoFailed", "may have been charged"],
    ["videoTimeout", "may have been charged"],
    ["resultUnknown", "may have been charged"],
    ["videoDownloadFailed", "was made and charged"],
    ["internalError", "may have been charged"],
    ["workerUnavailable", "may have been charged"],
    ["somethingNobodyKnows", "may have been charged"],
    ["", "may have been charged"],
  ])("%s says whether a charge happened", async (errorCode, expected) => {
    h.getMedia.mockResolvedValue(job({ errorCode, status: "failed" }))
    await start()
    await flush()

    expect(document.body.textContent).toContain(expected)
  })

  test("the provider's own words are shown under our message", async () => {
    h.getMedia.mockResolvedValue(
      job({
        errorCode: "videoFailed",
        errorDetail: "InternalServiceError: boom",
        status: "failed",
      }),
    )
    await start()
    await flush()

    expect(document.body.textContent).toContain("may have been charged")
    expect(document.body.textContent).toContain(
      "Provider says: InternalServiceError: boom",
    )
  })

  test("trying again after a failure asks for the confirmation again", async () => {
    h.getMedia.mockResolvedValue(
      job({ errorCode: "videoFailed", status: "failed" }),
    )
    await start()
    await flush()
    h.create.mockClear()

    await press(button("Try again"))

    expect(h.create).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Film this video?")
  })
})

describe("leaving and coming back", () => {
  const start = async () => {
    await openAiVideo()
    await press(createButton())
    await press(button("Yes, film it"))
  }

  test("a running video is still on screen when the step opens again", async () => {
    await start()
    await act(() => root.unmount())
    root = createRoot(container)
    await render(<Host />)

    expect(document.body.textContent).toContain("AI is filming")
    expect(pressed("AI films a video")).toBe(true)
  })

  test("a failed video is found in AI mode too, where Try again lives", async () => {
    h.getMedia.mockResolvedValue(
      job({ errorCode: "videoFailed", status: "failed" }),
    )
    await start()
    await act(() => root.unmount())
    root = createRoot(container)
    await render(<Host />)

    expect(document.body.textContent).toContain("may have been charged")
    expect(button("Try again")).toBeDefined()
  })

  test("a description still being written shows as writing after a tab change", async () => {
    h.writePrompt.mockReturnValue(new Promise(() => undefined))
    await openAiVideo()
    await press(button("One image"))
    await press(button("Video"))
    await press(choice("AI films a video"))

    expect(document.body.textContent).toContain("Writing the shot description")
    expect(h.writePrompt).toHaveBeenCalledTimes(1)
  })

  test("a failed description keeps its Try again after a tab change", async () => {
    h.writePrompt.mockRejectedValue(new Error("down"))
    await openAiVideo()
    expect(button("Try again")).toBeDefined()
    await press(button("One image"))
    await press(button("Video"))
    await press(choice("AI films a video"))

    expect(button("Try again")).toBeDefined()
    expect(h.writePrompt).toHaveBeenCalledTimes(1)
  })
})

describe("what the status says", () => {
  test("when it cannot be made the reason is worded from its code, not from the server's English", async () => {
    await openAiVideo({
      aiVideo: {
        ...connected(),
        canMake: false,
        reason: "SERVER ENGLISH ONLY",
        reasonCode: "off",
      },
    })

    expect(document.body.textContent).toContain("turned off on this server")
    expect(document.body.textContent).not.toContain("SERVER ENGLISH ONLY")
    expect(createButton()).toBeUndefined()
  })

  test("a server that cannot make it yet says so", async () => {
    await openAiVideo({
      aiVideo: {
        ...connected(),
        canMake: false,
        reason: "SERVER ENGLISH ONLY",
        reasonCode: "unavailable",
      },
    })

    expect(document.body.textContent).toContain("not available right now")
  })

  test("a connected account whose model is unknown does not say to connect", async () => {
    await openAiVideo({
      aiVideo: {
        canMake: false,
        connected: true,
        model: null,
        reason: "Connect Seedance",
        reasonCode: "notConnected",
      },
    })

    expect(document.body.textContent).toContain("not supported")
    expect(document.body.textContent).not.toContain("Connect Seedance")
  })

  test("the frame and length choices are named groups", async () => {
    await openAiVideo()

    expect(
      document.body.querySelector("fieldset[aria-label='Video shape']"),
    ).not.toBeNull()
    const names = [
      ...Array.from(
        document.body.querySelectorAll("fieldset[aria-labelledby]"),
      ),
    ].map(
      (group) =>
        document.getElementById(group.getAttribute("aria-labelledby") ?? "")
          ?.textContent,
    )
    expect(names).toContain("How long")
  })
})

describe("failures that need a connection", () => {
  const failWith = async (errorCode: string) => {
    h.getMedia.mockResolvedValue(job({ errorCode, status: "failed" }))
    await openAiVideo()
    await press(createButton())
    await press(button("Yes, film it"))
    await flush()
  }

  test("a missing account links to the AI settings instead of offering Try again", async () => {
    await failWith("aiVideoNotConnected")

    expect(button("Try again")).toBeUndefined()
    const link = Array.from(document.body.querySelectorAll("a")).find((a) =>
      a.getAttribute("href")?.endsWith("/posts/ai-in-use"),
    )
    expect(link).toBeDefined()
  })

  test("a rejected key links to the Seedance page", async () => {
    await failWith("integrationUnavailable")

    const hrefs = Array.from(document.body.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    )
    expect(hrefs).toContain("/space/ws-1/settings/integrations/seedance")
  })
})

describe("a read that failed is retried for free", () => {
  test("Try again after readFailed reads the job again and asks nothing", async () => {
    await openAiVideo()
    await press(createButton())
    await press(button("Yes, film it"))
    h.getMedia.mockRejectedValue(new Error("network"))
    await act(() => root.unmount())
    root = createRoot(container)
    await render(<Host />)
    await flush()
    h.create.mockClear()
    h.getMedia.mockClear()

    await press(button("Try again"))

    expect(h.getMedia).toHaveBeenCalled()
    expect(h.create).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("Film this video?")
  })
})

describe("the step opens while an AI video is being made", () => {
  test("it opens on the Video tab, in AI mode", async () => {
    await openAiVideo()
    await press(createButton())
    await press(button("Yes, film it"))
    await act(() => root.unmount())
    root = createRoot(container)

    await render(<Host />)

    expect(document.body.textContent).toContain("AI is filming")
    expect(pressed("AI films a video")).toBe(true)
  })
})

describe("the model in use", () => {
  test("shows the video AI in use (with its Change AI), never the model id", async () => {
    await showAiVideo()

    expect(document.body.textContent).toContain("in use: video")
    expect(document.body.textContent).not.toContain(MODEL.id)
  })
})
