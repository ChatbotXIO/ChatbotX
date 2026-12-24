// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type {
  ComposerMedia,
  ComposerState,
} from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  canWrite: { current: true },
  generate: vi.fn(),
  times: vi.fn(),
  toast: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateGenerateMutationKey: undefined,
      privateGeneratePostTextAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.generate(input),
        }),
      },
      privateGetAiChoicesAPI: query("choices", () => ({
        write: { current: h.canWrite.current ? { label: "OpenAI" } : null },
      })),
      privateSuggestTimesAPI: query("times", () => h.times()),
    },
  },
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("sonner", () => ({
  toast: Object.assign(h.toast, { error: vi.fn(), info: vi.fn() }),
}))

for (const name of [
  "tiktok-target-options",
  "target-schedule-field",
  "target-media-override",
]) {
  vi.doMock(`../src/features/social-posts/components/${name}`, () => ({
    TargetMediaOverride: () => null,
    TargetScheduleField: () => null,
    TikTokTargetOptions: () => null,
  }))
}

const { TargetAiFix } = await import(
  "../src/features/social-posts-ai/components/target-ai-fix"
)
const { FirstCommentSuggestion } = await import(
  "../src/features/social-posts-ai/components/first-comment-suggestion"
)
const { TimeSuggestionChips } = await import(
  "../src/features/social-posts-ai/components/time-suggestion-chips"
)
const { ReviewFooter } = await import(
  "../src/features/social-posts-ai/components/review-footer"
)
const { composerReviewOf } = await import(
  "../src/features/social-posts-ai/lib/composer-review"
)
const { TargetCard } = await import(
  "../src/features/social-posts/components/target-card"
)

const TZ = "UTC"
const issue = (code: "mediaRequired" | "tooLong", destinationId = "d1") => ({
  code,
  destinationId,
  detail: code,
})

let container: HTMLDivElement
let root: Root

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttons = () => Array.from(document.body.querySelectorAll("button"))
const byText = (text: string) =>
  buttons().find((element) => element.textContent?.trim() === text)
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}
const render = async (ui: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone={TZ}>
          {ui}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}

beforeEach(() => {
  h.canWrite.current = true
  h.generate.mockResolvedValue({
    hashtags: [],
    limit: 500,
    text: "Short",
    truncated: false,
    usage: { inputChars: 1, outputChars: 1 },
    variants: [{ limit: 500, provider: null, text: "Short", truncated: false }],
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

const media = (id: string): ComposerMedia => ({
  id: null,
  kind: "image",
  mimeType: "image/jpeg",
  name: `${id}.jpg`,
  url: `https://cdn.example/${id}.jpg`,
})

const FixHost = ({
  issues,
  onChange,
  onUseMedia,
  productImages = [],
  currentMedia = [],
  canWrite = true,
}: {
  canWrite?: boolean
  currentMedia?: ComposerMedia[]
  issues: ReturnType<typeof issue>[]
  onChange: (changes: { customised: boolean; text: string }) => void
  onUseMedia: (files: ComposerMedia[]) => void
  productImages?: ComposerMedia[]
}) => (
  <TargetAiFix
    canWrite={canWrite}
    currentMedia={currentMedia}
    destinationId="d1"
    destinationName="Threads shop"
    disabled={false}
    language={null}
    onChange={onChange}
    onUseMedia={onUseMedia}
    productImages={productImages}
    provider="threads"
    review={issues}
    sourceText="A very long text"
    target={{ customised: false, text: "" }}
    workspaceId="w1"
  />
)

describe("TargetAiFix", () => {
  test("a text that is too long offers a fix for this destination only, and pressing it fits that one destination", async () => {
    const onChange = vi.fn()
    await render(
      <FixHost
        issues={[issue("tooLong")]}
        onChange={onChange}
        onUseMedia={vi.fn()}
      />,
    )
    expect(h.generate).not.toHaveBeenCalled()

    await press(byText("Shorten for Threads shop"))

    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.generate.mock.calls[0]?.[0]).toMatchObject({
      destinationIds: ["d1"],
      mode: "fit",
      text: "A very long text",
      workspaceId: "w1",
    })
    expect(onChange).toHaveBeenCalledWith({ customised: true, text: "Short" })
  })

  test("the undo toast puts the old words back", async () => {
    const onChange = vi.fn()
    await render(
      <FixHost
        issues={[issue("tooLong")]}
        onChange={onChange}
        onUseMedia={vi.fn()}
      />,
    )

    await press(byText("Shorten for Threads shop"))
    const options = h.toast.mock.calls[0]?.[1] as {
      action: { onClick: () => void }
    }
    options.action.onClick()

    expect(onChange).toHaveBeenLastCalledWith({ customised: false, text: "" })
  })

  test("the button is disabled while the call runs, and a retry after a failure sends a fresh key", async () => {
    let fail = true
    let finish: (value: unknown) => void = () => undefined
    h.generate.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          if (fail) {
            reject(new Error("boom"))
          }
          finish = resolve
        }),
    )
    await render(
      <FixHost
        issues={[issue("tooLong")]}
        onChange={vi.fn()}
        onUseMedia={vi.fn()}
      />,
    )

    await press(byText("Shorten for Threads shop"))
    expect(document.body.querySelector("[role=alert]")).not.toBeNull()

    fail = false
    await press(byText("Try again"))
    expect(
      (byText("Shorten for Threads shop") as HTMLButtonElement).disabled,
    ).toBe(true)
    finish({
      variants: [{ limit: 1, provider: null, text: "x", truncated: false }],
    })
    await flush()

    const keys = h.generate.mock.calls.map(
      (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
    )
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  test("no fix button without a text problem or without a connected writing AI", async () => {
    await render(
      <FixHost
        canWrite={false}
        issues={[issue("tooLong")]}
        onChange={vi.fn()}
        onUseMedia={vi.fn()}
      />,
    )
    expect(buttons()).toHaveLength(0)

    await render(
      <FixHost issues={[]} onChange={vi.fn()} onUseMedia={vi.fn()} />,
    )
    expect(buttons()).toHaveLength(0)
  })

  test("a destination missing files offers the linked product's images and nothing is generated", async () => {
    const onUseMedia = vi.fn()
    const images = [media("a"), media("b")]
    await render(
      <FixHost
        issues={[issue("mediaRequired")]}
        onChange={vi.fn()}
        onUseMedia={onUseMedia}
        productImages={images}
      />,
    )
    expect(byText("Create an image for this post")).toBeUndefined()

    await press(byText("Use the product image"))

    expect(onUseMedia).toHaveBeenCalledWith(images)
    expect(h.generate).not.toHaveBeenCalled()
  })

  test("the product images are added to the seller's own files, never replacing them", async () => {
    const onUseMedia = vi.fn()
    const own = media("own")
    const [a, b] = [media("a"), media("b")]
    await render(
      <FixHost
        currentMedia={[own, a]}
        issues={[issue("mediaRequired")]}
        onChange={vi.fn()}
        onUseMedia={onUseMedia}
        productImages={[a, b]}
      />,
    )

    await press(byText("Use the product image"))

    expect(onUseMedia).toHaveBeenCalledWith([own, a, b])
  })

  test("a post not linked to a product shows no product button", async () => {
    await render(
      <FixHost
        issues={[issue("mediaRequired")]}
        onChange={vi.fn()}
        onUseMedia={vi.fn()}
      />,
    )

    expect(byText("Use the product image")).toBeUndefined()
  })
})

describe("FirstCommentSuggestion", () => {
  const Suggest = ({ onUse }: { onUse: (text: string) => void }) => (
    <FirstCommentSuggestion
      destinationId="d1"
      hidden={false}
      language={null}
      onUse={onUse}
      postText="Salted coffee is back"
      provider="facebook"
      workspaceId="w1"
    />
  )

  test("asks only when the chip is pressed, offers one suggestion, and pressing it fills the field", async () => {
    h.generate.mockResolvedValue({
      variants: [
        { limit: 500, provider: null, text: "Hot or iced?", truncated: false },
      ],
    })
    const onUse = vi.fn()
    await render(<Suggest onUse={onUse} />)
    await render(<Suggest onUse={onUse} />)

    expect(h.generate).not.toHaveBeenCalled()

    await press(byText("Suggest a first comment"))

    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.generate.mock.calls[0]?.[0]).toMatchObject({
      destinationIds: ["d1"],
      mode: "firstComment",
      text: "Salted coffee is back",
      workspaceId: "w1",
    })
    expect(h.generate.mock.calls[0]?.[0]).not.toHaveProperty("brief")
    expect(document.body.textContent).toContain("Hot or iced?")

    await press(
      document.body.querySelector(
        '[aria-label="Use the suggested comment: Hot or iced?"]',
      ) as HTMLElement,
    )

    expect(onUse).toHaveBeenCalledWith("Hot or iced?")
  })

  test("a failure says so in plain words and a retry sends a fresh key", async () => {
    h.generate.mockRejectedValueOnce(new Error("boom"))
    await render(<Suggest onUse={vi.fn()} />)
    await press(byText("Suggest a first comment"))
    expect(document.body.querySelector("[role=alert]")).not.toBeNull()

    await press(byText("Try again"))

    const keys = h.generate.mock.calls.map(
      (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
    )
    expect(keys[0]).not.toBe(keys[1])
  })
})

describe("TimeSuggestionChips", () => {
  const future = (hours: number) =>
    new Date(Date.now() + hours * 3_600_000).toISOString()

  const Chips = ({
    onPick,
    own,
  }: {
    onPick: (at: Date) => void
    own: () => void
  }) => {
    const [at, setAt] = useState<Date | undefined>()
    return (
      <TimeSuggestionChips
        autoPick={false}
        destinationId="d1"
        disabled={false}
        limit={2}
        onPick={(next) => {
          setAt(next)
          onPick(next)
        }}
        onPickOwn={own}
        scheduleInstant={at}
        timezone={TZ}
        workspaceId="w1"
      />
    )
  }

  test("shows two suggested times and a pick-my-own button; choosing one sets exactly that time", async () => {
    const times = [future(5), future(30), future(60)]
    h.times.mockResolvedValue({
      suggestions: times.map((at) => ({
        at,
        basis: "history",
        reason: "bestTime",
      })),
    })
    const onPick = vi.fn()
    const own = vi.fn()
    await render(<Chips onPick={onPick} own={own} />)

    const chips = Array.from(
      document.body.querySelectorAll("section button"),
    ) as HTMLButtonElement[]
    expect(chips).toHaveLength(3)
    expect(chips[2]?.textContent).toBe("Pick my own")
    expect(onPick).not.toHaveBeenCalled()

    await press(chips[1])
    expect(onPick).toHaveBeenCalledTimes(1)
    expect((onPick.mock.calls[0]?.[0] as Date).toISOString()).toBe(times[1])

    await press(chips[2])
    expect(own).toHaveBeenCalledTimes(1)
  })
})

describe("TimeSuggestionChips past times", () => {
  test("a time that has passed is never offered", async () => {
    h.times.mockResolvedValue({
      suggestions: [
        {
          at: new Date(Date.now() - 3_600_000).toISOString(),
          basis: "general",
          reason: "emptyDay",
        },
        {
          at: new Date(Date.now() + 5 * 3_600_000).toISOString(),
          basis: "general",
          reason: "emptyDay",
        },
      ],
    })
    await render(
      <TimeSuggestionChips
        autoPick={false}
        destinationId="d1"
        disabled={false}
        onPick={vi.fn()}
        scheduleInstant={undefined}
        timezone={TZ}
        workspaceId="w1"
      />,
    )

    expect(document.body.querySelectorAll("section button")).toHaveLength(1)
  })
})

describe("ReviewFooter", () => {
  test("two things left reads the plural, one the singular, none renders nothing", async () => {
    await render(<ReviewFooter count={2} />)
    expect(document.body.textContent).toContain("2 things left before posting")

    await render(<ReviewFooter count={1} />)
    expect(document.body.textContent).toContain("1 thing left before posting")

    await render(<ReviewFooter count={0} />)
    expect(document.body.textContent).not.toContain("left before posting")
  })
})

describe("composerReviewOf", () => {
  const item = (
    destinationId: string,
    provider: "facebook" | "threads",
    code: string,
    mediaCount = 0,
  ) =>
    ({
      destinationId,
      issues: [{ code, destinationId, field: "text", message: code }],
      mediaCount,
      provider,
    }) as never
  const state = (text: string): ComposerState => ({
    linkUrl: "",
    media: [],
    signatureId: null,
    targets: [],
    text,
    topics: [],
  })

  test("reads the preview with the server's rule and adds each [NAME] gap once", () => {
    const issues = composerReviewOf({
      includeMissingFacts: true,
      items: [
        item("d1", "threads", "textTooLong"),
        item("d2", "facebook", "mediaTooFew"),
      ],
      state: state("Only [PRICE] today, [PRICE] again"),
    })

    expect(issues.map((found) => [found.code, found.destinationId])).toEqual([
      ["tooLong", "d1"],
      ["mediaRequired", "d2"],
      ["missingFact", null],
    ])
  })

  test("a bracket in hand-written words is not a gap", () => {
    expect(
      composerReviewOf({
        includeMissingFacts: false,
        items: [],
        state: state("Only [PRICE] today"),
      }),
    ).toEqual([])
  })
})

describe("first comment through the target card", () => {
  const cardTarget = (firstComment: string) => ({
    contentType: null,
    customised: false,
    destinationId: "d1",
    firstComment,
    media: null,
    options: {},
    parts: [],
    scheduledAt: null,
    text: "",
  })
  const Card = ({
    disabled = false,
    firstComment = "",
    withHint = true,
  }: {
    disabled?: boolean
    firstComment?: string
    withHint?: boolean
  }) => (
    <TargetCard
      destination={{
        avatar: null,
        name: "Shop",
        provider: "facebook",
        socialAccountId: null,
        viaFacebook: false,
      }}
      disabled={disabled}
      hasLink={false}
      issues={[]}
      onChange={vi.fn()}
      onRemove={vi.fn()}
      partsRule={
        { firstComment: true, maxPartChars: 500, maxParts: 5 } as never
      }
      preview={undefined}
      renderFirstCommentHint={
        withHint
          ? (isEmpty) => (
              <FirstCommentSuggestion
                destinationId="d1"
                hidden={!isEmpty}
                language={null}
                onUse={vi.fn()}
                postText="Salted coffee is back"
                provider="facebook"
                workspaceId="w1"
              />
            )
          : undefined
      }
      rules={[]}
      shared={{ media: [], text: "" }}
      target={cardTarget(firstComment)}
      timezone={TZ}
      workspaceId="w1"
    />
  )
  const field = () =>
    document.body.querySelector(
      'textarea[aria-label="First comment"]',
    ) as HTMLTextAreaElement
  const focus = async () => {
    await act(() => field().focus())
    await flush()
  }

  test("opening an empty field offers the suggestion and asks only when it is pressed", async () => {
    await render(<Card />)
    expect(h.generate).not.toHaveBeenCalled()

    await focus()

    expect(h.generate).not.toHaveBeenCalled()

    await press(byText("Suggest a first comment"))

    expect(h.generate).toHaveBeenCalledTimes(1)
  })

  test("opening a field that already has text makes no paid call", async () => {
    await render(<Card firstComment="My own comment" />)

    await focus()

    expect(h.generate).not.toHaveBeenCalled()
  })

  test("a locked composer makes no paid call", async () => {
    await render(<Card disabled />)

    await focus()

    expect(h.generate).not.toHaveBeenCalled()
  })

  test("without a connected writing AI there is no call and no alert", async () => {
    await render(<Card withHint={false} />)

    await focus()

    expect(h.generate).not.toHaveBeenCalled()
    expect(document.body.querySelector("[role=alert]")).toBeNull()
  })
})
