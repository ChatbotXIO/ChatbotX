// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useReducer } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  createMedia: vi.fn(),
  draft: vi.fn(),
  getMedia: vi.fn(),
  edit: vi.fn(),
  openings: vi.fn(),
  products: vi.fn(),
  snippets: vi.fn(),
  times: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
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
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateListPostSnippetsAPI: query("snippets", () => h.snippets()),
    },
    productsAPI: {
      listProductsAuthorizedAPI: query("products", (input) =>
        h.products(input),
      ),
    },
    socialPostsAiAPIs: {
      privateCancelMediaAPI: mutation(() => ({})),
      privateCreateMediaAPI: mutation((input) => h.createMedia(input)),
      privateDraftFromIdeaAPI: mutation((input) => h.draft(input)),
      privateGetMediaAPI: query("media", (input) => h.getMedia(input)),
      privateGeneratePostTextAPI: mutation((input) => h.edit(input)),
      privateSuggestOpeningsAPI: mutation((input) => h.openings(input)),
      privateSuggestTimesAPI: query("times", (input) => h.times(input)),
    },
  },
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: () => undefined,
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({
    onSelect,
  }: {
    onSelect: (file: unknown) => void
  }) => (
    <button
      data-testid="library"
      onClick={() =>
        onSelect({
          id: "f1",
          mimeType: "image/png",
          name: "shop.png",
          url: "https://example.com/shop.png",
        })
      }
      type="button"
    >
      library
    </button>
  ),
}))
vi.mock("../src/features/social-posts/components/destination-picker", () => ({
  DestinationPicker: ({ onToggle }: { onToggle: (id: string) => void }) => (
    <button onClick={() => onToggle("d2")} type="button">
      toggle-d2
    </button>
  ),
}))

const { guidedFlowReducer, initialGuidedFlowState } = await import(
  "../src/features/social-posts-ai/lib/guided-flow-state"
)
const { StepWrite } = await import(
  "../src/features/social-posts-ai/components/guided/step-write"
)
const { StepMedia } = await import(
  "../src/features/social-posts-ai/components/guided/step-media"
)
const { StepTime } = await import(
  "../src/features/social-posts-ai/components/guided/step-time"
)
const { StepReview } = await import(
  "../src/features/social-posts-ai/components/guided/step-review"
)
const { WorkingScreen } = await import(
  "../src/features/social-posts-ai/components/guided/working-screen"
)
const { ownIdea } = await import(
  "../src/features/social-posts-ai/lib/guided-idea"
)

type State = ReturnType<typeof initialGuidedFlowState>

const W = "ws-1"
const SUBMIT_LABEL = /Schedule for|Post now/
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
const future = (hours: number) =>
  new Date(Date.now() + hours * 3_600_000).toISOString()

/** A step with the real reducer behind it, as the flow runs it. */
const Harness = ({
  initial,
  render,
}: {
  initial: State
  render: (
    state: State,
    dispatch: React.Dispatch<Parameters<typeof guidedFlowReducer>[1]>,
  ) => React.ReactNode
}) => {
  const [state, dispatch] = useReducer(guidedFlowReducer, initial)
  return (
    <>
      {render(state, dispatch)}
      <pre data-testid="state">{JSON.stringify(state)}</pre>
    </>
  )
}
const stateOf = (): State =>
  JSON.parse(
    document.body.querySelector("[data-testid=state]")?.textContent ?? "{}",
  )

const base = (): State => ({
  ...initialGuidedFlowState(["d1", "d2"]),
  idea: ownIdea("Salt coffee"),
  step: 2,
})
const drafted = (): State => ({
  ...base(),
  missingFacts: ["PRICE"],
  opening: "one",
  openings: ["one", "two", "three"],
  variants: [
    { provider: "facebook", text: "FB price [PRICE]" },
    { provider: "instagram", text: "IG price [PRICE]" },
  ],
})

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  for (const mock of Object.values(h)) {
    mock.mockReset()
  }
  h.snippets.mockReturnValue({ items: [] })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

const radio = (label: string) =>
  Array.from(document.body.querySelectorAll("label"))
    .find((element) => element.textContent?.trim() === label)
    ?.querySelector("input") as HTMLInputElement | undefined
const writeStep = (initial: State, autoStart = false) => (
  <Harness
    initial={initial}
    render={(state, dispatch) => (
      <StepWrite
        autoStart={autoStart}
        dispatch={dispatch}
        header={null}
        onNext={vi.fn()}
        state={state}
        workspaceId={W}
      />
    )}
  />
)

describe("guided step 2", () => {
  test("right after the idea press it writes at once, without its own button", async () => {
    h.openings.mockResolvedValue({ openings: ["one", "two"] })
    h.draft.mockResolvedValue({ missingFacts: [], variants: [] })
    await mount(writeStep(base(), true))

    expect(h.openings).toHaveBeenCalledTimes(1)
    expect(button("Write with AI")).toBeUndefined()
  })

  test("asks nothing when shown again with openings or a draft missing, until the seller presses", async () => {
    h.openings.mockResolvedValue({ openings: ["one", "two"] })
    h.draft.mockResolvedValue({ missingFacts: [], variants: [] })
    await mount(writeStep(base()))
    expect(h.openings).not.toHaveBeenCalled()
    await act(() => root.unmount())
    root = createRoot(container)
    await mount(
      writeStep({ ...base(), opening: "one", openings: ["one", "two"] }),
    )
    expect(h.openings).not.toHaveBeenCalled()
    expect(h.draft).not.toHaveBeenCalled()

    await press(button("Write with AI"))
    expect(h.openings).not.toHaveBeenCalled()
    expect(h.draft).toHaveBeenCalledTimes(1)
  })

  test("a press asks for openings once, then for one draft, and selects the first opening", async () => {
    h.openings.mockResolvedValue({ openings: ["one", "two", "three"] })
    h.draft.mockResolvedValue({
      missingFacts: ["PRICE"],
      variants: [{ provider: "facebook", text: "FB price [PRICE]" }],
    })
    await mount(writeStep(base()))
    await press(button("Write with AI"))
    expect(h.openings).toHaveBeenCalledTimes(1)
    expect(h.draft).toHaveBeenCalledTimes(1)
    expect(button("Write with AI")).toBeUndefined()
    const cards = Array.from(
      document.body.querySelectorAll("button[aria-pressed]"),
    )
    expect(cards.map((card) => card.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
    ])
  })

  test("filling a gap updates every destination's words", async () => {
    await mount(writeStep(drafted()))
    await press(button("Tap to fill in [PRICE]"))
    const input = document.body.querySelector(
      "input[aria-label='PRICE']",
    ) as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "30k")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(button("Apply"))
    expect(stateOf().variants.map((variant) => variant.text)).toEqual([
      "FB price 30k",
      "IG price 30k",
    ])
    expect(stateOf().missingFacts).toEqual([])
  })

  test("Try again after a failure asks again with a new key", async () => {
    h.openings.mockRejectedValueOnce(new Error("down"))
    h.openings.mockResolvedValue({ openings: ["one"] })
    h.draft.mockResolvedValue({ missingFacts: [], variants: [] })
    await mount(writeStep(base()))
    await press(button("Write with AI"))
    expect(h.openings.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()
    await press(button("Try again"))
    expect(h.openings.mock.calls[1]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
  })

  test("a draft that arrives after another opening was picked is dropped", async () => {
    let resolveFirst: (value: unknown) => void = () => undefined
    h.draft
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve
        }),
      )
      .mockResolvedValue({
        missingFacts: [],
        variants: [{ provider: "facebook", text: "for two" }],
      })
    await mount(
      writeStep({
        ...base(),
        opening: "one",
        openings: ["one", "two"],
      }),
    )
    await press(button("Write with AI"))
    await press(button("two"))
    await act(() => {
      resolveFirst({
        missingFacts: [],
        variants: [{ provider: "facebook", text: "late answer for one" }],
      })
    })
    await flush()
    expect(stateOf().variants[0]?.text).toBe("for two")
  })

  test("a new draft ends with the default signature, and an AI edit leaves the signature alone", async () => {
    h.snippets.mockReturnValue({
      items: [
        { content: "Old shop", id: "s1", isDefault: false, kind: "signature" },
        { content: "My shop", id: "s2", isDefault: true, kind: "signature" },
      ],
    })
    h.openings.mockResolvedValue({ openings: ["one"] })
    h.draft.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "facebook", text: "long words" }],
    })
    h.edit.mockResolvedValue({ text: "words" })
    await mount(writeStep(base()))
    await press(button("Write with AI"))
    expect(stateOf().variants[0]?.text).toBe("long words\n\nMy shop")

    await press(button("Shorter"))
    expect(h.edit.mock.calls[0]?.[0]).toMatchObject({ text: "long words" })
    expect(stateOf().variants[0]?.text).toBe("words\n\nMy shop")

    await press(button("Rewrite"))
    expect(h.draft.mock.calls.at(-1)?.[0]).toMatchObject({
      previous: ["words"],
    })
  })

  test("the post style picked in step 1 goes with the draft written right after the idea press", async () => {
    h.openings.mockResolvedValue({ openings: ["one"] })
    h.draft.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "facebook", text: "words" }],
    })

    await mount(writeStep({ ...base(), length: "long" }, true))

    expect(h.draft.mock.calls[0]?.[0]).toMatchObject({ format: "long" })
  })

  test("the post style picked in step 1 also goes with Rewrite, and step 2 has no style chips of its own", async () => {
    h.openings.mockResolvedValue({ openings: ["one"] })
    h.draft.mockResolvedValue({
      missingFacts: [],
      variants: [{ provider: "facebook", text: "words" }],
    })
    await mount(writeStep({ ...base(), length: "short" }))
    expect(radio("Short")).toBeUndefined()

    await press(button("Write with AI"))
    await press(button("Rewrite"))

    expect(h.draft.mock.calls[0]?.[0]).toMatchObject({ format: "short" })
    expect(h.draft.mock.calls[1]?.[0]).toMatchObject({ format: "short" })
  })

  test("the seller's own request edits the page shown, and needs words first", async () => {
    h.edit.mockResolvedValue({ text: "a longer post" })
    await mount(writeStep(drafted()))
    const ask = () => button("Ask AI") as HTMLButtonElement
    expect(ask().disabled).toBe(true)

    const box = document.body.querySelector(
      "input[aria-label='Ask AI to change the post']",
    ) as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(box, "make it longer")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(ask())

    expect(h.edit.mock.calls[0]?.[0]).toMatchObject({
      instruction: "make it longer",
      mode: "rewrite",
      providers: ["facebook"],
      text: "FB price [PRICE]",
    })
    expect(stateOf().variants[0]?.text).toBe("a longer post")
  })

  test("shorter on one page sends only that page and ignores an answer for words that changed", async () => {
    let resolveEdit: (value: unknown) => void = () => undefined
    h.edit.mockReturnValue(
      new Promise((resolve) => {
        resolveEdit = resolve
      }),
    )
    await mount(writeStep(drafted()))
    await press(button("Shorter"))
    expect(h.edit.mock.calls[0]?.[0]).toMatchObject({
      mode: "shorten",
      providers: ["facebook"],
      text: "FB price [PRICE]",
    })
    await press(button("Edit the words"))
    const box = document.body.querySelector("textarea") as HTMLTextAreaElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(box, "my own words")
      box.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => {
      resolveEdit({ text: "short" })
    })
    await flush()
    expect(stateOf().variants[0]?.text).toBe("my own words")
  })

  describe("picking another opening", () => {
    const typeWords = async (words: string) => {
      await press(button("Edit the words"))
      const box = document.body.querySelector("textarea") as HTMLTextAreaElement
      await act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )?.set?.call(box, words)
        box.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }

    test("switches at once, with no question, while the seller has not edited the words", async () => {
      h.draft.mockResolvedValue({ missingFacts: [], variants: [] })
      await mount(writeStep(drafted()))
      await press(button("two"))

      expect(document.body.textContent).not.toContain("Use another opening?")
      expect(stateOf().opening).toBe("two")
    })

    test("asks first once the words were edited: Cancel keeps the opening, the confirm writes again", async () => {
      h.draft.mockResolvedValue({ missingFacts: [], variants: [] })
      await mount(writeStep(drafted()))
      await typeWords("my own words")
      await press(button("two"))

      expect(document.body.textContent).toContain("Use another opening?")
      expect(stateOf().opening).toBe("one")
      await press(button("Cancel"))
      expect(stateOf().opening).toBe("one")
      expect(stateOf().variants[0]?.text).toBe("my own words")

      await press(button("two"))
      await press(button("Write again"))
      expect(stateOf().opening).toBe("two")
    })
  })
})

/** The flow's media jobs with nothing running: these tests are about the picker, not the jobs. */
const idleJob = {
  cancel: vi.fn(),
  errorCode: "",
  isCanceling: false,
  isRunning: false,
  phase: "idle",
  progress: null,
  reread: vi.fn(),
  start: vi.fn(),
}
const idleJobs = {
  aiVideo: idleJob,
  aiVideoPrompt: {},
  carousel: idleJob,
  carouselSuggestion: { error: null, isPending: false },
  drawImage: vi.fn(),
  extras: [],
  image: idleJob,
  isBusy: false,
  otherBusy: { aiVideo: false, carousel: false, image: false, video: false },
  placeVideo: vi.fn(),
  video: idleJob,
} as never

describe("guided step 3", () => {
  const media = (
    props: Partial<React.ComponentProps<typeof StepMedia>> = {},
  ) => (
    <StepMedia
      ai={{
        canDrawImages: false,
        canMakeVideo: false,
        canSpeak: false,
        canWrite: false,
        jobs: idleJobs,
        maxScenes: 6,
      }}
      blockedNames={[]}
      carouselDestinations={[]}
      header={null}
      language={null}
      media={[]}
      onCarouselChange={vi.fn()}
      onChange={vi.fn()}
      onNext={vi.fn()}
      onScenesChange={vi.fn()}
      postText=""
      productId={null}
      videoMedia={[]}
      videoOnlyNames={[]}
      workspaceId={W}
      {...props}
    />
  )

  test("shows the amber strip only while a page needs a file and none is chosen", async () => {
    await mount(media({ blockedNames: ["Instagram"] }))
    expect(document.body.textContent).toContain("Instagram")
    await mount(
      media({
        blockedNames: ["Instagram"],
        media: [
          {
            id: "f1",
            kind: "image",
            mimeType: "image/png",
            name: "a",
            url: "https://example.com/a.png",
          },
        ],
      }),
    )
    expect(document.body.textContent).not.toContain("Not ready to publish")
  })

  test("offers the product's image, the library and no image, and only the built option", async () => {
    h.products.mockResolvedValue({
      data: [
        {
          id: "p1",
          images: [{ type: "link", url: "https://example.com/p.jpg" }],
        },
      ],
      pageCount: 1,
    })
    const onChange = vi.fn()
    await mount(media({ onChange, productId: "p1" }))
    await press(
      document.body.querySelector(
        "[role=tabpanel] button[aria-pressed=false]",
      ) as HTMLElement,
    )
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ url: "https://example.com/p.jpg" }),
    ])
    await act(() =>
      (
        document.body.querySelector("[data-testid=library]") as HTMLElement
      ).click(),
    )
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: "f1" }),
    ])
  })

  test("a catalog image that no longer loads shows a placeholder, cannot be picked, is dropped, and names its product and catalog", async () => {
    const url = "https://cdn.example.com/expired.jpg"
    h.products.mockResolvedValue({
      data: [
        {
          id: "p1",
          images: [{ type: "link", url }],
          importedFromCatalog: "Shop catalog",
          name: "Black jeans",
        },
      ],
      pageCount: 1,
    })
    const onChange = vi.fn()
    // A product image the flow picked: it has no file id of its own.
    const chosen = {
      id: null,
      kind: "image" as const,
      mimeType: "image/jpeg",
      name: "p",
      url,
    }
    await mount(media({ media: [chosen], onChange, productId: "p1" }))
    const image = document.body.querySelector(
      `[role=tabpanel] img[src="${url}"]`,
    ) as HTMLImageElement
    await act(() => image.dispatchEvent(new Event("error")))

    expect(
      document.body.querySelector(`[role=tabpanel] img[src="${url}"]`),
    ).toBeNull()
    const tile = document.body.querySelector(
      "[role=tabpanel] ul button",
    ) as HTMLButtonElement
    expect(tile.disabled).toBe(true)
    expect(onChange).toHaveBeenLastCalledWith([])
    expect(document.body.textContent).toContain(
      "The image of “Black jeans” from the Meta catalog “Shop catalog” no longer loads.",
    )
  })

  test("an upload in Several images joins the images already chosen, without videos or duplicates", async () => {
    const image = (id: string, url: string) => ({
      id,
      kind: "image" as const,
      mimeType: "image/png",
      name: id,
      url,
    })
    const onChange = vi.fn()
    await mount(
      media({
        media: [
          image("f1", "https://example.com/shop.png"),
          image("a", "https://example.com/a.png"),
          {
            id: "v",
            kind: "video",
            mimeType: "video/mp4",
            name: "v",
            url: "https://example.com/v.mp4",
          },
        ],
        onChange,
      }),
    )
    await press(button("Several images"))
    await press(
      document.body.querySelector("[data-testid=library]") as HTMLElement,
    )

    expect(onChange.mock.calls.at(-1)?.[0]).toEqual([
      expect.objectContaining({ id: "a" }),
      expect.objectContaining({ id: "f1" }),
    ])
  })
})

describe("guided step 4", () => {
  const timeStep = (time: State["time"] = null) => (
    <Harness
      initial={{ ...base(), step: 4, time }}
      render={(state, dispatch) => (
        <StepTime
          destinationId="d1"
          header={null}
          onChange={(next) => dispatch({ time: next, type: "setTime" })}
          onNext={vi.fn()}
          time={state.time}
          workspaceId={W}
        />
      )}
    />
  )
  const suggestion = (hours: number, over = {}) => ({
    at: future(hours),
    basis: "history",
    reason: "bestTime",
    ...over,
  })

  test("shows three cards with a reason and preselects the first", async () => {
    const first = suggestion(5)
    h.times.mockResolvedValue({
      suggestions: [
        first,
        suggestion(30, { reason: "nextFreeSlot" }),
        suggestion(60, { reason: "emptyDay" }),
      ],
    })
    await mount(timeStep())
    expect(document.body.textContent).toContain("usually get more reactions")
    expect(document.body.textContent).toContain(
      "next time your page usually posts",
    )
    expect(document.body.textContent).toContain("no post on this day")
    expect(stateOf().time).toEqual({ at: first.at })
  })

  test("a general suggestion says there is not enough history", async () => {
    h.times.mockResolvedValue({
      suggestions: [suggestion(5, { basis: "general" })],
    })
    await mount(timeStep())
    expect(document.body.textContent).toContain(
      "does not have enough past posts",
    )
  })

  test("Post now and Later replace the time", async () => {
    h.times.mockResolvedValue({ suggestions: [suggestion(5)] })
    await mount(timeStep())
    await press(button("Post now"))
    expect(stateOf().time).toBe("now")
    await press(button("Later"))
    expect(stateOf().time).toBe("unscheduled")
  })

  test("the chosen way to post is the pressed one, a time of the seller's own included", async () => {
    h.times.mockResolvedValue({ suggestions: [suggestion(5)] })
    await mount(timeStep({ at: future(40) }))
    const isPressed = (text: string) =>
      button(text)?.getAttribute("aria-pressed") === "true"
    expect(isPressed("Pick a time")).toBe(true)
    expect(isPressed("Post now")).toBe(false)

    await press(button("Post now"))
    expect(isPressed("Post now")).toBe(true)
    expect(isPressed("Pick a time")).toBe(false)
  })

  test("a suggestion that has already passed is never offered", async () => {
    h.times.mockResolvedValue({ suggestions: [suggestion(-2), suggestion(5)] })
    await mount(timeStep({ at: future(-1) }))
    expect(
      document.body.querySelectorAll("button[aria-pressed]").length,
    ).toBeGreaterThan(0)
    expect(stateOf().time).toEqual({ at: expect.any(String) })
    expect(
      new Date((stateOf().time as { at: string }).at).getTime(),
    ).toBeGreaterThan(Date.now())
  })

  test("a failure says so in plain words and retries", async () => {
    h.times.mockRejectedValueOnce(new Error("down"))
    h.times.mockResolvedValue({ suggestions: [suggestion(5)] })
    await mount(timeStep())
    expect(document.body.textContent).toContain("could not load posting times")
    await press(button("Try again"))
    expect(h.times).toHaveBeenCalledTimes(2)
  })
})

describe("guided step 5", () => {
  const review = (
    state: State,
    over: Partial<React.ComponentProps<typeof StepReview>> = {},
  ) => (
    <Harness
      initial={state}
      render={(current, dispatch) => (
        <StepReview
          dispatch={dispatch}
          groups={[]}
          header={null}
          isSaving={false}
          issues={[]}
          onSaveDraft={vi.fn()}
          onSubmit={vi.fn()}
          state={current}
          workspaceId={W}
          {...over}
        />
      )}
    />
  )

  test("asks once before posting with gaps left, for both a time and Post now", async () => {
    for (const time of [{ at: future(5) }, "now"] as const) {
      const onSubmit = vi.fn()
      await mount(review({ ...drafted(), step: 5, time }, { onSubmit }))
      await press(
        Array.from(document.body.querySelectorAll("button")).find((element) =>
          SUBMIT_LABEL.test(element.textContent ?? ""),
        ),
      )
      expect(onSubmit).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain(
        "Some details are still missing",
      )
      await press(button("Schedule anyway"))
      expect(onSubmit).toHaveBeenCalledTimes(1)
    }
  })

  test("a draft with no time saves without asking", async () => {
    const onSubmit = vi.fn()
    await mount(
      review({ ...drafted(), step: 5, time: "unscheduled" }, { onSubmit }),
    )
    await press(button("Save draft"))
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  test("a passed time is shown as a draft, never as Schedule for a past time", async () => {
    await mount(review({ ...drafted(), step: 5, time: { at: future(-3) } }))
    expect(document.body.textContent).not.toContain("Schedule for")
  })

  test("a file a page needs sends the seller back to the picture step", async () => {
    await mount(
      review(
        { ...drafted(), missingFacts: [], step: 5, time: "unscheduled" },
        {
          issues: [{ code: "mediaRequired", destinationId: "d1", detail: "" }],
        },
      ),
    )
    await press(button("Choose an image"))
    expect(stateOf().step).toBe(3)
  })

  describe("a page that takes video only", () => {
    const group = (provider: string) => [
      {
        destinations: [{ id: "d1", name: "Tok", provider }],
        provider,
      },
    ]
    const tiktok = (): State => ({
      ...base(),
      destinationIds: ["d1"],
      media: [
        {
          id: "i1",
          kind: "image",
          mimeType: "image/png",
          name: "a.png",
          url: "https://cdn.example.com/a.png",
        },
      ],
      missingFacts: [],
      step: 5,
      time: "unscheduled",
      variants: [{ provider: "tiktok", text: "video words" }],
    })
    const render = (state: State) =>
      review(state, {
        groups: group("tiktok") as never,
        issues: [
          { code: "channelUnsupported", destinationId: "d1", detail: "" },
        ],
      })

    test("shows no image for it, says it needs a video, and sends the seller to make one", async () => {
      await mount(render(tiktok()))

      expect(document.body.querySelector("img")).toBeNull()
      expect(document.body.textContent).toContain("needs a video")
      await press(button("Render video"))
      expect(stateOf().step).toBe(3)
    })

    test("once the video is made the page needs nothing more", async () => {
      await mount(
        render({
          ...tiktok(),
          videoMedia: [
            {
              id: "v1",
              kind: "video",
              mimeType: "video/mp4",
              name: "v.mp4",
              url: "https://cdn.example.com/v.mp4",
            },
          ],
        }),
      )

      expect(document.body.textContent).not.toContain("needs a video")
      expect(button("Render video")).toBeUndefined()
      // Its own video, never the shared image.
      expect(document.body.querySelector("img")).toBeNull()
      expect(document.body.querySelector("video")?.getAttribute("src")).toBe(
        "https://cdn.example.com/v.mp4",
      )
    })
  })

  describe("the preview of each network", () => {
    const groups = [
      {
        destinations: [{ id: "d1", name: "FB page", provider: "facebook" }],
        provider: "facebook",
      },
      {
        destinations: [{ id: "d2", name: "IG page", provider: "instagram" }],
        provider: "instagram",
      },
    ]
    const tabNames = () =>
      Array.from(document.body.querySelectorAll("[role=tab]")).map(
        (tab) => tab.textContent,
      )
    const file = (kind: "image" | "video", n: number) => ({
      id: `${kind}${n}`,
      kind,
      mimeType: kind === "image" ? "image/png" : "video/mp4",
      name: `${kind}${n}`,
      url: `https://cdn.example.com/${kind}${n}`,
    })
    const chosen = (over: Partial<State>): State => ({
      ...drafted(),
      missingFacts: [],
      step: 5,
      time: "unscheduled",
      ...over,
    })

    test("has no tab for a network whose pages are no longer chosen", async () => {
      await mount(
        review(
          chosen({
            destinationIds: ["d1", "d2"],
            variants: [
              { provider: "facebook", text: "FB words" },
              { provider: "instagram", text: "IG words" },
              { provider: "tiktok", text: "TT words" },
            ],
          }),
          { groups: groups as never },
        ),
      )

      expect(tabNames()).toEqual(["Facebook", "Instagram"])
    })

    test("gives a chosen network without its own version the first version's words", async () => {
      await mount(
        review(
          chosen({
            destinationIds: ["d1", "d2"],
            variants: [{ provider: "facebook", text: "FB words" }],
          }),
          { groups: groups as never },
        ),
      )
      expect(tabNames()).toEqual(["Facebook", "Instagram"])
      await press(
        Array.from(
          document.body.querySelectorAll<HTMLElement>("[role=tab]"),
        )[1],
      )

      expect(document.body.textContent).toContain("FB words")
    })

    test("shows every shared image, and a shared video as a video", async () => {
      await mount(
        review(
          chosen({
            destinationIds: ["d1"],
            media: [file("image", 1), file("image", 2), file("image", 3)],
            variants: [{ provider: "facebook", text: "FB words" }],
          }),
          { groups: groups as never },
        ),
      )
      expect(document.body.querySelectorAll("img")).toHaveLength(3)
    })

    test("shows a shared video as a video", async () => {
      await mount(
        review(
          chosen({
            destinationIds: ["d1"],
            media: [file("video", 1)],
            variants: [{ provider: "facebook", text: "FB words" }],
          }),
          { groups: groups as never },
        ),
      )
      expect(document.body.querySelector("video")?.getAttribute("src")).toBe(
        "https://cdn.example.com/video1",
      )
    })
  })

  test("changing the pages edits the destinations", async () => {
    await mount(review({ ...drafted(), step: 5, time: "unscheduled" }))
    await press(button("Change"))
    await press(button("toggle-d2"))
    expect(stateOf().destinationIds).toEqual(["d1"])
  })
})

describe("working screen", () => {
  test("lists the stages and Stop is available", async () => {
    const onStop = vi.fn()
    await mount(
      <WorkingScreen
        error={null}
        onRetry={vi.fn()}
        onStop={onStop}
        workspaceId={W}
      />,
    )
    for (const stage of [
      "Choosing an idea",
      "Writing the post",
      "Choosing the picture",
      "Choosing the time",
    ]) {
      expect(document.body.textContent).toContain(stage)
    }
    await press(button("Stop"))
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  test("an AI disconnected meanwhile leads to the AI settings, not to another try", async () => {
    await mount(
      <WorkingScreen
        error={new ORPCError("aiNotConnected")}
        onRetry={vi.fn()}
        onStop={vi.fn()}
        workspaceId={W}
      />,
    )
    expect(button("Try again")).toBeUndefined()
    expect(
      document.body.querySelector(`a[href="/space/${W}/posts/ai-in-use"]`),
    ).not.toBeNull()
  })

  test("an error says so and offers Try again", async () => {
    const onRetry = vi.fn()
    await mount(
      <WorkingScreen
        error={new Error("down")}
        onRetry={onRetry}
        onStop={vi.fn()}
        workspaceId={W}
      />,
    )
    await press(button("Try again"))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
