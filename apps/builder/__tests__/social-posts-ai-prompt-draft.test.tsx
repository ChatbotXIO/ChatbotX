// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ComposerMedia } from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  createMedia: vi.fn(),
  generate: vi.fn(),
  getMedia: vi.fn(),
  toast: vi.fn(),
  toastError: vi.fn(),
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
      privateCreateMediaAPI: mutation((input) => h.createMedia(input)),
      privateGeneratePostTextAPI: mutation((input) => h.generate(input)),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: () => undefined,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("sonner", () => ({
  toast: Object.assign((...args: unknown[]) => h.toast(...args), {
    error: (...args: unknown[]) => h.toastError(...args),
  }),
}))
vi.mock(
  "../src/features/media-library/components/media-library-trigger",
  () => ({
    MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
      children,
  }),
)

const { PromptDraftBanner } = await import(
  "../src/features/social-posts-ai/components/prompt-draft-banner"
)
const { MediaPendingBlock } = await import(
  "../src/features/social-posts-ai/components/media-pending-block"
)
const { FillFactDialog, MissingFactChips } = await import(
  "../src/features/social-posts-ai/components/missing-facts"
)
const { usePromptMedia } = await import(
  "../src/features/social-posts-ai/hooks/use-prompt-media"
)

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (ui: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {ui}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const byText = (text: string) =>
  Array.from(document.body.querySelectorAll("button, a")).find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLElement | undefined
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(() => {
  sessionStorage.clear()
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("PromptDraftBanner", () => {
  test("shows the sentence under the title", async () => {
    await render(<PromptDraftBanner prompt="salted coffee" />)

    expect(document.body.textContent).toContain(
      "AI wrote this from your sentence",
    )
    expect(document.body.textContent).toContain("“salted coffee”")
  })

  test("an empty box says only that the AI picked the idea", async () => {
    await render(<PromptDraftBanner prompt="" />)

    expect(document.body.textContent).toBe("AI picked an idea from your page")
    expect(document.body.textContent).not.toContain("from your sentence")
  })

  test('has no rewrite button: "Write it better" under the text does that', async () => {
    await render(<PromptDraftBanner prompt="salted coffee" />)

    expect(document.body.querySelectorAll("button")).toHaveLength(0)
  })
})

describe("MediaPendingBlock", () => {
  const block = (
    view: React.ComponentProps<typeof MediaPendingBlock>["view"],
    blockedNames: string[] = [],
  ) => (
    <MediaPendingBlock
      blockedNames={blockedNames}
      creation={{
        cancel: vi.fn(),
        errorCode: "",
        isCanceling: false,
        phase: view.kind === "preparing" ? "working" : "idle",
        progress: { done: 45, total: 100 },
      }}
      disabled={false}
      onChooseOwn={vi.fn()}
      onDrawAnother={h.createMedia}
      view={view}
      workspaceId="w1"
    />
  )

  test("while the image is prepared the text stays editable and the block says so", async () => {
    await render(block({ kind: "preparing", percent: 45 }))

    expect(document.body.textContent).toContain("Preparing the image…")
    expect(document.body.querySelector("[role=progressbar]")).not.toBeNull()
  })

  test("a finished image is labeled and can be drawn again or replaced with the seller's own", async () => {
    await render(block({ kind: "drawn" }))

    expect(document.body.textContent).toContain("Drawn by AI")
    expect(byText("Draw another image")).toBeDefined()
    expect(byText("Use my photo")).toBeDefined()
    await press(byText("Draw another image"))

    expect(h.createMedia).toHaveBeenCalledTimes(1)
  })

  test("a failed image says the post is written and offers Try again and Choose an image", async () => {
    await render(block({ kind: "failed" }, ["Facebook", "TikTok"]))

    expect(document.body.textContent).toContain(
      "The post is written. The image could not be created.",
    )
    expect(document.body.textContent).toContain("Facebook, TikTok")
    expect(byText("Try again")).toBeDefined()
    expect(byText("Choose an image")).toBeDefined()
  })

  test("no job and nothing to show renders nothing", async () => {
    await render(block({ kind: "none" }))

    expect(document.body.textContent).toBe("")
  })
})

describe("missing facts", () => {
  test("each gap is a button and the answer is applied only when it is not empty", async () => {
    const onSelect = vi.fn()
    const onApply = vi.fn()
    await render(
      <>
        <MissingFactChips
          disabled={false}
          names={["PRICE"]}
          onSelect={onSelect}
        />
        <FillFactDialog name="PRICE" onApply={onApply} onClose={vi.fn()} />
      </>,
    )

    await press(byText("Tap to fill in [PRICE]"))
    expect(onSelect).toHaveBeenCalledWith("PRICE")

    const apply = byText("Apply") as HTMLButtonElement
    expect(apply.disabled).toBe(true)
    const input = document.body.querySelector("input") as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, " 30k ")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(byText("Apply"))

    expect(onApply).toHaveBeenCalledWith("PRICE", "30k")
  })

  test("without gaps nothing is rendered", async () => {
    await render(
      <MissingFactChips disabled={false} names={[]} onSelect={vi.fn()} />,
    )

    expect(document.body.textContent).toBe("")
  })
})

describe("usePromptMedia", () => {
  let media: ComposerMedia[]
  let view: ReturnType<typeof usePromptMedia>
  const updateMedia = (change: (items: ComposerMedia[]) => ComposerMedia[]) => {
    media = change(media)
  }
  const file = (id: string) => ({
    aiGenerated: true,
    id,
    mimeType: "image/png",
    name: `${id}.png`,
    url: `https://cdn/${id}.png`,
  })
  const ready = (...ids: string[]) => ({
    progress: { done: 1, total: 1 },
    resultFileIds: ids,
    resultFiles: ids.map(file),
    status: "ready",
  })

  const Probe = ({ jobId }: { jobId: string | null }) => {
    view = usePromptMedia({
      language: null,
      draftJobId: jobId,
      media,
      postText: "Salted coffee",
      updateMedia,
      workspaceId: "w1",
    })
    return null
  }

  beforeEach(() => {
    media = []
  })

  test("a filmed video is not a drawn picture: it is never offered for redrawing, nor replaced by the seller's photo", async () => {
    const filmed = { ...file("v"), kind: "video" as const }
    media = [filmed]
    await render(<Probe jobId={null} />)

    expect(view.view).toEqual({ kind: "none" })
    await act(() => view.chooseOwn(file("own") as never))
    expect(media.map((item) => item.id)).toEqual(["v", "own"])
  })

  test("while the job runs the view is preparing with its progress", async () => {
    h.getMedia.mockResolvedValue({
      progress: { done: 1, total: 4 },
      resultFileIds: [],
      resultFiles: [],
      status: "running",
    })

    await render(<Probe jobId="9" />)

    expect(view.view).toEqual({ kind: "preparing", percent: 25 })
  })

  test("when the draft's job is ready its file is adopted into an empty composer", async () => {
    h.getMedia.mockResolvedValue(ready("f1"))

    await render(<Probe jobId="9" />)
    await flush()
    await render(<Probe jobId="9" />)

    expect(media).toEqual([
      {
        aiGenerated: true,
        id: "f1",
        kind: "image",
        mimeType: "image/png",
        name: "f1.png",
        url: "https://cdn/f1.png",
      },
    ])
    expect(view.view).toEqual({ kind: "drawn" })
  })

  test("a seller who already picked a file keeps it", async () => {
    media = [
      { id: "mine", kind: "image", mimeType: "image/png", name: "m", url: "u" },
    ]
    h.getMedia.mockResolvedValue(ready("f1"))

    await render(<Probe jobId="9" />)
    await flush()

    expect(media.map((item) => item.id)).toEqual(["mine"])
    expect(view.view).toEqual({ kind: "none" })
  })

  test("a ready job that comes back with no file keeps the current image and says so", async () => {
    media = [
      { id: "mine", kind: "image", mimeType: "image/png", name: "m", url: "u" },
    ]
    h.getMedia.mockResolvedValue({
      progress: { done: 1, total: 1 },
      resultFileIds: ["gone"],
      resultFiles: [],
      status: "ready",
    })
    h.createMedia.mockResolvedValue({ id: "10" })
    await render(<Probe jobId="9" />)
    await act(() => view.drawAnother())
    await flush()
    await render(<Probe jobId="9" />)
    await flush()

    expect(media.map((item) => item.id)).toEqual(["mine"])
    expect(h.toastError).toHaveBeenCalled()
  })

  test("a failed job reads as failed and Try again starts a new image job for the post text", async () => {
    h.getMedia.mockResolvedValue({
      progress: { done: 0, total: 1 },
      resultFileIds: [],
      resultFiles: [],
      status: "failed",
    })
    h.createMedia.mockResolvedValue({ id: "10" })

    await render(<Probe jobId="9" />)
    expect(view.view).toEqual({ kind: "failed" })
    await act(() => view.drawAnother())
    await flush()

    expect(h.createMedia.mock.calls[0]?.[0]).toMatchObject({
      aspect: "1:1",
      kind: "image",
      text: "Salted coffee",
      workspaceId: "w1",
    })
    expect(h.createMedia.mock.calls[0]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
  })

  test("a draw-another file comes with the job and replaces the AI image", async () => {
    media = [
      {
        aiGenerated: true,
        id: "f1",
        kind: "image",
        mimeType: "image/png",
        name: "a",
        url: "u1",
      },
    ]
    h.getMedia.mockImplementation(({ id }: { id: string }) =>
      id === "9" ? ready("f1") : ready("f2"),
    )
    h.createMedia.mockResolvedValue({ id: "10" })
    await render(<Probe jobId="9" />)
    await flush()

    await act(() => view.drawAnother())
    await flush()
    await render(<Probe jobId="9" />)
    await flush()

    expect(media.map((item) => item.id)).toEqual(["f2"])
  })

  test("no job and no draw means nothing to show", async () => {
    await render(<Probe jobId={null} />)

    expect(view.view).toEqual({ kind: "none" })
    expect(h.getMedia).not.toHaveBeenCalled()
  })
})
