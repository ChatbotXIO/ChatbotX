// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { CarouselDraft } from "../src/features/social-posts-ai/lib/carousel-slides"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  create: vi.fn(),
  getMedia: vi.fn(),
  handlers: [] as Record<string, (event: unknown) => void>[],
  suggest: vi.fn(),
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

vi.mock("../src/features/social-posts-ai/components/ai-in-use-line", () => ({
  AiInUseLine: () => null,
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
  MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: h.toastInfo,
    success: vi.fn(),
  }),
}))

const { StepMedia } = await import(
  "../src/features/social-posts-ai/components/guided/step-media"
)
const { useGuidedMedia } = await import(
  "../src/features/social-posts-ai/hooks/use-guided-media"
)

const W = "ws-1"
const AI = {
  canDrawImages: true,
  canMakeVideo: true,
  canSpeak: true,
  canWrite: true,
  maxScenes: 6,
}
const photo = (id: string) => ({
  id,
  kind: "image" as const,
  mimeType: "image/png",
  name: `${id}.png`,
  url: `https://cdn.example.com/${id}.png`,
})
const slides = (count: number, headline = "Slide") =>
  Array.from({ length: count }, (_, index) => ({
    body: null,
    headline: `${headline} ${index + 1}`,
  }))
const suggestion = (
  extra: Partial<{
    kind: string
    reason: string
    slides: { body: string | null; headline: string }[]
  }> = {},
) => ({
  kind: "sales",
  missingFacts: [],
  reason: "the post is about one item.",
  slides: slides(5),
  ...extra,
})
const FACEBOOK = { name: "FB page", provider: "facebook" as const }
const TIKTOK = { name: "TikTok page", provider: "tiktok" as const }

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
const kindCards = () =>
  Array.from(document.body.querySelectorAll("button[aria-pressed]"))
const pressedKind = () =>
  kindCards()
    .find((card) => card.getAttribute("aria-pressed") === "true")
    ?.querySelector("span")?.textContent

type HostProps = {
  postText?: string
  canWrite?: boolean
  destinations?: { name: string; provider: "facebook" | "tiktok" }[]
  media?: ReturnType<typeof photo>[]
  onChange?: (media: unknown[]) => void
}

/** Step 3 as the flow runs it: the carousel draft and the jobs belong to the flow. */
const Host = ({
  postText = "Salt coffee is here",
  canWrite = true,
  destinations = [FACEBOOK],
  media = [],
  onChange = () => undefined,
}: HostProps) => {
  const [carousel, setCarousel] = useState<CarouselDraft | undefined>()
  const jobs = useGuidedMedia({
    language: null,
    postId: null,
    media,
    onCarouselChange: setCarousel,
    onChange,
    onVideoChange: () => undefined,
    postText,
    scope: "post-1",
    videoMedia: [],
    videoOnlyNames: [],
    workspaceId: W,
  })
  return (
    <StepMedia
      ai={{ ...AI, canWrite, jobs }}
      blockedNames={[]}
      carousel={carousel}
      carouselDestinations={destinations}
      destinationId="d1"
      header={null}
      language={null}
      media={media}
      onCarouselChange={setCarousel}
      onChange={onChange}
      onNext={() => undefined}
      onScenesChange={() => undefined}
      postText={postText}
      productId={null}
      videoMedia={[]}
      videoOnlyNames={[]}
      workspaceId={W}
    />
  )
}
/** Opens the tab and presses the one button that asks the AI for the slides. */
const openCarousel = async (props: HostProps = {}) => {
  await render(<Host {...props} />)
  await press(button("Several images"))
  await press(button("Write the slides"))
}

beforeEach(() => {
  sessionStorage.clear()
  h.suggest.mockResolvedValue(suggestion())
  h.create.mockResolvedValue({ id: "job-1" })
  h.cancel.mockResolvedValue({})
  h.getMedia.mockResolvedValue({
    errorCode: null,
    id: "job-1",
    kind: "carousel",
    progress: { done: 1, total: 5 },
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

describe("step 3 carousel tab", () => {
  test("opening the tab asks nothing: the AI writes only when the seller presses Write the slides", async () => {
    await render(<Host />)
    await press(button("Several images"))
    expect(h.suggest).not.toHaveBeenCalled()

    await press(button("Write the slides"))

    expect(h.suggest).toHaveBeenCalledTimes(1)
    expect(h.suggest).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: "d1",
        idempotencyKey: expect.any(String),
        photoCount: 0,
        text: "Salt coffee is here",
        workspaceId: W,
      }),
    )
    expect(h.suggest.mock.calls[0][0].kind).toBeUndefined()
  })

  test("leaving the tab and coming back while the AI is still writing asks only once", async () => {
    let answer: (value: unknown) => void = () => undefined
    h.suggest.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await openCarousel()
    await press(button("One image"))
    await press(button("Several images"))
    await press(button("One image"))
    await press(button("Several images"))

    expect(h.suggest).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain("Writing the slides…")

    await act(() => answer(suggestion()))
    await flush()

    expect(document.body.textContent).not.toContain("Writing the slides…")
    expect(h.suggest).toHaveBeenCalledTimes(1)
    expect(kindCards()).toHaveLength(3)
  })

  test("after a failure the tab does not ask again on a remount, only on Try again", async () => {
    h.suggest.mockRejectedValueOnce(new Error("provider down"))
    await openCarousel()
    expect(h.suggest).toHaveBeenCalledTimes(1)

    await press(button("One image"))
    await press(button("Several images"))

    expect(h.suggest).toHaveBeenCalledTimes(1)
    await press(button("Try again"))
    expect(h.suggest).toHaveBeenCalledTimes(2)
    // A retry is a new request with a key of its own.
    expect(h.suggest.mock.calls[1][0].idempotencyKey).not.toBe(
      h.suggest.mock.calls[0][0].idempotencyKey,
    )
  })

  test("the AI's pick is pressed and has a reason line; the seller's photos come first and the rest are drawn", async () => {
    await openCarousel({ media: [photo("a"), photo("b")] })

    expect(h.suggest.mock.calls[0][0].photoCount).toBe(2)
    expect(kindCards()).toHaveLength(4)
    expect(pressedKind()).toBe("Selling")
    expect(document.body.textContent).toContain("the post is about one item.")
    // Real pictures first: slides 1 and 2 take the photos, slides 3 to 5 have none.
    const pictures = Array.from(document.body.querySelectorAll("li img"))
    expect(pictures.map((image) => image.getAttribute("src"))).toEqual([
      "https://cdn.example.com/a.png",
      "https://cdn.example.com/b.png",
    ])
    expect(document.body.textContent).toContain(
      "3 slides have no image. The AI draws them, which is paid.",
    )
  })

  test("1 photo and 6 slides: one slide has the photo and 5 are to be drawn, and a slide can be given to the AI", async () => {
    h.suggest.mockResolvedValue(suggestion({ slides: slides(6) }))
    await openCarousel({ media: [photo("a")] })

    expect(document.body.textContent).toContain(
      "5 slides have no image. The AI draws them, which is paid.",
    )
    await press(button("Let the AI draw this one"))

    expect(document.body.textContent).toContain(
      "6 slides have no image. The AI draws them, which is paid.",
    )
    expect(button("Let the AI draw this one")).toBeUndefined()
  })

  test("giving a slide's picture to the AI counts as an edit: a new kind asks first", async () => {
    await openCarousel({ media: [photo("a")] })
    await press(button("Let the AI draw this one"))

    await press(
      kindCards().find((card) =>
        card.textContent?.startsWith("Tell a story"),
      ) as HTMLElement,
    )

    expect(document.body.textContent).toContain("Write the slides again?")
    expect(h.suggest).toHaveBeenCalledTimes(1)
  })

  test("from photos is only offered with two or more photos", async () => {
    await openCarousel({ media: [photo("a")] })

    expect(kindCards()).toHaveLength(3)
  })

  test("changing the kind asks again with the new kind", async () => {
    await openCarousel()
    h.suggest.mockResolvedValue(
      suggestion({ kind: "story", reason: "it is a story." }),
    )

    await press(
      kindCards().find((card) =>
        card.textContent?.startsWith("Tell a story"),
      ) as HTMLElement,
    )

    expect(h.suggest).toHaveBeenCalledTimes(2)
    expect(h.suggest.mock.calls[1][0].kind).toBe("story")
    expect(pressedKind()).toBe("Tell a story")
  })

  test("after a hand edit, a new kind asks first and keeps the slides when declined", async () => {
    await openCarousel()
    await press(button("Edit text"))
    const headline = document.body.querySelector(
      "input[aria-label^='Headline']",
    ) as HTMLInputElement
    await act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setter?.call(headline, "My own words")
      headline.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const story = () =>
      kindCards().find((card) =>
        card.textContent?.startsWith("Tell a story"),
      ) as HTMLElement

    await press(story())

    expect(document.body.textContent).toContain("Write the slides again?")
    expect(h.suggest).toHaveBeenCalledTimes(1)
    await press(button("Keep my slides"))
    expect(h.suggest).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain("My own words")

    await press(story())
    await press(button("Write again"))
    expect(h.suggest).toHaveBeenCalledTimes(2)
    expect(h.suggest.mock.calls[1][0].kind).toBe("story")
  })

  test("slides cannot go below 2 or above the most the pages take", async () => {
    h.suggest.mockResolvedValue(suggestion({ slides: slides(8) }))
    await openCarousel()

    expect(button("Add a slide")?.hasAttribute("disabled")).toBe(true)
    h.suggest.mockResolvedValue(suggestion({ slides: slides(2) }))
    await press(
      kindCards().find((card) =>
        card.textContent?.startsWith("Share tips"),
      ) as HTMLElement,
    )

    expect(button("Add a slide")?.hasAttribute("disabled")).toBe(false)
    for (const remove of Array.from(
      document.body.querySelectorAll("button[aria-label^='Remove slide']"),
    )) {
      expect(remove.hasAttribute("disabled")).toBe(true)
    }
  })

  test("a page that takes video only is told to need a video, with a way to the Video tab", async () => {
    await openCarousel({ destinations: [FACEBOOK, TIKTOK] })

    expect(document.body.textContent).toContain(
      "TikTok page only take a video.",
    )
    expect(document.body.textContent).not.toContain("Not sent to")
    await press(button("Make a video"))

    expect(
      document.body
        .querySelector("[role=tab][aria-selected=true]")
        ?.textContent?.trim(),
    ).toBe("Video")
  })

  test("a gap in the words has a strip that opens that slide", async () => {
    h.suggest.mockResolvedValue(
      suggestion({
        slides: [...slides(3), { body: "Only [PRICE] today", headline: "Buy" }],
      }),
    )
    await openCarousel()

    expect(document.body.textContent).toContain("Slide 4 still needs PRICE.")
    await press(button("Fill in"))

    expect(
      document.body.querySelector("textarea[aria-label^='Line under']"),
    ).not.toBeNull()
  })

  test("Make the images creates one carousel job with the slides and their pictures", async () => {
    await openCarousel({ media: [photo("a")] })

    await press(button("Make the images"))
    await press(button("Make the images"))

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        kind: "carousel",
        slides: expect.arrayContaining([
          { body: null, headline: "Slide 1", mediaFileId: "a" },
        ]),
        workspaceId: W,
      }),
    )
    expect(h.create.mock.calls[0][0].slides).toHaveLength(5)
  })

  test("a product picture known by address goes as a url, and a slide with none draws nothing until pressed", async () => {
    const product = { ...photo("p"), id: null as unknown as string }
    await openCarousel({ media: [product] })
    await press(button("Make the images"))

    expect(h.create.mock.calls[0][0].slides[0]).toMatchObject({
      mediaFileId: null,
      url: "https://cdn.example.com/p.png",
    })
  })

  test("a slide picture whose address no longer loads is drawn by the AI instead, never sent", async () => {
    // A catalog's picture links expire.
    const product = { ...photo("p"), id: null as unknown as string }
    await openCarousel({ media: [product] })
    const dead = document.body.querySelector<HTMLImageElement>(
      'img[src="https://cdn.example.com/p.png"]',
    )
    await act(() => dead?.dispatchEvent(new Event("error")))
    await flush()

    await press(button("Make the images"))
    const first = h.create.mock.calls[0][0].slides[0]
    expect(first.mediaFileId).toBeNull()
    expect(first.url).toBeUndefined()
  })

  test("shows the slide the worker is on and waits for it", async () => {
    await openCarousel({ media: [photo("a")] })
    await press(button("Make the images"))

    expect(document.body.textContent).toContain("slide 2 / 5")
    expect(button("Make the images")?.hasAttribute("disabled")).toBe(true)
  })

  const ready = {
    errorCode: null,
    id: "job-1",
    kind: "carousel",
    progress: { done: 3, total: 3 },
    resultFileIds: ["s1", "s2", "s3"],
    resultFiles: ["s1", "s2", "s3"].map((id) => ({
      aiGenerated: false,
      id,
      mimeType: "image/png",
      name: `${id}.png`,
      url: `https://cdn.example.com/${id}.png`,
    })),
    status: "ready",
  }

  test("when done the slide images become the post's images, in order", async () => {
    const onChange = vi.fn()
    h.getMedia.mockResolvedValue(ready)
    await openCarousel({ media: [photo("a")], onChange })

    await press(button("Make the images"))

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({ id: "s2" }),
      expect.objectContaining({ id: "s3" }),
    ])
  })

  test("finished slides are shown under the button, so they are not made and paid for again", async () => {
    await openCarousel({ media: [photo("a")] })
    expect(document.body.textContent).not.toContain("In the post now")

    await render(<Host media={[photo("s1"), photo("s2")]} />)

    expect(document.body.textContent).toContain("In the post now")
  })

  test("slides that finish after the seller changed the files never replace them", async () => {
    const onChange = vi.fn()
    await openCarousel({ media: [photo("a")], onChange })
    await press(button("Make the images"))
    h.getMedia.mockResolvedValue(ready)

    await render(<Host media={[photo("b")]} onChange={onChange} />)
    await act(() => {
      for (const handlers of h.handlers) {
        handlers.aiMediaJobChanged?.({ data: { jobId: "job-1" } })
      }
    })
    await flush()

    expect(onChange).not.toHaveBeenCalled()
    expect(h.toastInfo).toHaveBeenCalled()
  })

  test("without an AI that writes, nothing is asked and an amber strip says why", async () => {
    await openCarousel({ canWrite: false })

    expect(h.suggest).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(
      "Connect an AI that can write to get slides suggested.",
    )
  })

  describe("when the post was rewritten after the slides were written", () => {
    const NOTE = "The post changed. Write the slides again?"
    const all = (text: string) =>
      Array.from(document.body.querySelectorAll("button")).filter(
        (element) => element.textContent?.trim() === text,
      ) as HTMLElement[]

    test("an amber note appears and nothing is asked by itself, even when the tab is opened again", async () => {
      await openCarousel()
      expect(document.body.textContent).not.toContain(NOTE)

      await render(<Host postText="A new text" />)
      await press(button("One image"))
      await press(button("Several images"))

      expect(document.body.textContent).toContain(NOTE)
      expect(h.suggest).toHaveBeenCalledTimes(1)
    })

    test("pressing Write again makes one call with a fresh key and the new text", async () => {
      await openCarousel()
      await render(<Host postText="A new text" />)

      await press(all("Write again")[0])

      expect(h.suggest).toHaveBeenCalledTimes(2)
      expect(h.suggest.mock.calls[1][0]).toMatchObject({
        kind: "sales",
        text: "A new text",
      })
      expect(h.suggest.mock.calls[1][0].idempotencyKey).not.toBe(
        h.suggest.mock.calls[0][0].idempotencyKey,
      )
      // The new slides are for the new text: the note is gone.
      expect(document.body.textContent).not.toContain(NOTE)
    })

    test("with hand-edited slides it asks first, and keeps them when declined", async () => {
      await openCarousel({ media: [photo("a")] })
      await press(button("Let the AI draw this one"))
      await render(<Host media={[photo("a")]} postText="A new text" />)

      await press(all("Write again")[0])

      expect(document.body.textContent).toContain("Write the slides again?")
      expect(h.suggest).toHaveBeenCalledTimes(1)
      await press(button("Keep my slides"))
      expect(h.suggest).toHaveBeenCalledTimes(1)

      await press(all("Write again")[0])
      await press(all("Write again").at(-1))
      expect(h.suggest).toHaveBeenCalledTimes(2)
    })
  })
})
