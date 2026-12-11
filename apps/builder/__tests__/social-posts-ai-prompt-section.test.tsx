// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ComposerState } from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ times: vi.fn(), submit: vi.fn() }))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})

vi.mock("../src/features/social-posts-ai/hooks/use-ai-studio-update", () => ({
  useAiStudioUpdate: () => ({ mutate: vi.fn() }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateCancelMediaAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      privateCreateMediaAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      privateGeneratePostTextAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      privateGetMediaAPI: query("media", () => null),
      privateSuggestTimesAPI: query("times", () => h.times()),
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
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}))
vi.mock(
  "../src/features/media-library/components/media-library-trigger",
  () => ({
    MediaLibraryTrigger: ({ children }: { children: React.ReactNode }) =>
      children,
  }),
)

const { PromptDraftSection } = await import(
  "../src/features/social-posts-ai/components/prompt-draft-section"
)
const { wallClockToInstant } = await import(
  "../src/components/calendar/calendar-grid"
)

const TZ = "UTC"
const target = (destinationId: string, text: string) => ({
  contentType: null,
  customised: true,
  destinationId,
  firstComment: "",
  media: null,
  options: {},
  parts: [],
  scheduledAt: null,
  text,
})
const stateOf = (text: string): ComposerState => ({
  linkUrl: "",
  media: [],
  signatureId: null,
  targets: [target("fb", text)],
  text,
  topics: [],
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

const FROM_PROMPT = { prompt: "salted coffee" }

const Host = ({
  aiFilled = false,
  repeating = false,
  status = "draft",
  studio = FROM_PROMPT,
  text,
}: {
  aiFilled?: boolean
  repeating?: boolean
  status?: "draft" | "scheduled"
  /** What the server keeps with the post (`aiStudio`). */
  studio?: { prompt?: string } | null
  text: string
}) => {
  const [state, setState] = useState(stateOf(text))
  const [scheduleAt, setScheduleAt] = useState<Date | undefined>()
  const scheduleInstant = scheduleAt
    ? wallClockToInstant(scheduleAt, TZ)
    : undefined
  return (
    <PromptDraftSection
      aiFilled={aiFilled}
      apply={setState}
      destinationName={() => "Page"}
      isRepeating={repeating}
      issues={[]}
      isTimeMode
      language={null}
      locked={false}
      onPickOwnTime={vi.fn()}
      providerOf={() => "facebook"}
      scheduleInstant={scheduleInstant}
      setScheduleAt={setScheduleAt}
      socialPost={{ aiStudio: studio, id: "55", status }}
      state={state}
      timezone={TZ}
      updateState={(change) => setState(change)}
      workspaceId="w1"
    >
      {(prompt) => (
        <div>
          {prompt.banner}
          {prompt.blocks}
          {prompt.timeChips}
          {prompt.footerNote}
          <p data-testid="text">{state.text}</p>
          <button
            onClick={() => prompt.askBeforeSchedule(h.submit)}
            type="button"
          >
            {prompt.scheduleLabel ?? "Schedule"}
          </button>
        </div>
      )}
    </PromptDraftSection>
  )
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
  // Only the clock is faked: the suggested times below stay in the future.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-05T08:00:00.000Z"))
  h.times.mockResolvedValue({
    suggestions: [
      { at: "2026-12-06T12:30:00.000Z", basis: "history", reason: "bestTime" },
      { at: "2026-12-07T04:30:00.000Z", basis: "general", reason: "emptyDay" },
    ],
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  vi.useRealTimers()
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

const chips = () =>
  Array.from(
    document.body.querySelectorAll("section button[data-time-chip]"),
  ) as HTMLButtonElement[]

describe("PromptDraftSection", () => {
  test("a post not written from the box gets none of it and keeps the composer's own button", async () => {
    await render(<Host studio={null} text="hello" />)

    expect(document.body.textContent).not.toContain("AI wrote this")
    expect(chips()).toHaveLength(0)
    expect(byText("Schedule")).toBeDefined()
    expect(h.times).not.toHaveBeenCalled()
  })

  test("the first suggested time is preselected and the primary button names it", async () => {
    await render(<Host text="hello" />)

    expect(document.body.textContent).toContain("salted coffee")
    expect(chips()).toHaveLength(2)
    expect(chips()[0]?.getAttribute("aria-pressed")).toBe("true")
    expect(chips()[1]?.getAttribute("aria-pressed")).toBe("false")
    // The chosen chip is tinted; the others are plain card surfaces.
    expect(chips()[0]?.className).toContain("bg-primary/10")
    expect(chips()[1]?.className).toContain("bg-card")
    expect(chips()[1]?.className).not.toContain("bg-primary/10")
    const label = buttons().find((element) =>
      element.textContent?.startsWith("Schedule for"),
    )
    expect(label?.textContent).toContain("12:30")
    expect(h.submit).not.toHaveBeenCalled()
  })

  test("choosing another time moves the selection and the button, and schedules nothing", async () => {
    await render(<Host text="hello" />)

    await press(chips()[1])

    expect(chips()[1]?.getAttribute("aria-pressed")).toBe("true")
    expect(
      buttons().find((element) =>
        element.textContent?.startsWith("Schedule for"),
      )?.textContent,
    ).toContain("04:30")
    expect(h.submit).not.toHaveBeenCalled()
  })

  test("repeating posts show no time chips", async () => {
    await render(<Host repeating text="hello" />)

    expect(chips()).toHaveLength(0)
  })

  test("scheduling with nothing missing goes straight through", async () => {
    await render(<Host text="hello" />)

    await press(
      buttons().find((element) =>
        element.textContent?.startsWith("Schedule for"),
      ),
    )

    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain(
      "Some details are still missing",
    )
  })

  test("scheduling with a gap asks once; cancel schedules nothing, confirm schedules once", async () => {
    await render(<Host text="Only [PRICE] today" />)
    const schedule = () =>
      buttons().find((element) =>
        element.textContent?.startsWith("Schedule for"),
      )

    await press(schedule())
    expect(document.body.textContent).toContain(
      "Some details are still missing",
    )
    expect(h.submit).not.toHaveBeenCalled()
    await press(byText("Cancel"))
    expect(h.submit).not.toHaveBeenCalled()

    await press(schedule())
    await press(byText("Schedule anyway"))

    expect(h.submit).toHaveBeenCalledTimes(1)
  })

  test("the footer counts the gaps with the Fill in button, and the answer replaces the gap everywhere", async () => {
    await render(<Host text="Only [PRICE] today" />)

    expect(document.body.textContent).toContain(
      "1 place still needs your input: PRICE",
    )
    await press(byText("Fill in"))
    const input = document.body.querySelector("input") as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "30k")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(byText("Apply"))

    expect(document.querySelector("[data-testid=text]")?.textContent).toBe(
      "Only 30k today",
    )
    expect(document.body.textContent).not.toContain("still needs your input")
  })

  test("a post that is no longer a draft shows no sentence", async () => {
    await render(<Host status="scheduled" text="hello" />)

    expect(document.body.textContent).not.toContain("salted coffee")
  })

  test("a text the idea cards filled shows its gaps, the footer and asks once, with none of the prompt extras", async () => {
    await render(<Host aiFilled studio={null} text="Only [GIÁ] today" />)

    expect(document.body.textContent).toContain(
      "1 place still needs your input: GIÁ",
    )
    expect(byText("Tap to fill in [GIÁ]")).toBeDefined()
    expect(document.body.textContent).not.toContain("AI wrote this")
    expect(chips()).toHaveLength(0)
    expect(h.times).not.toHaveBeenCalled()

    await press(byText("Schedule"))
    expect(document.body.textContent).toContain(
      "Some details are still missing",
    )
    expect(h.submit).not.toHaveBeenCalled()
    await press(byText("Schedule anyway"))
    expect(h.submit).toHaveBeenCalledTimes(1)
  })

  test("a hand-written post with brackets gets no chips, footer or question", async () => {
    await render(<Host studio={null} text="Only [GIÁ] today" />)

    expect(document.body.textContent).not.toContain("still needs your input")
    expect(byText("Tap to fill in [GIÁ]")).toBeUndefined()
    await press(byText("Schedule"))
    expect(h.submit).toHaveBeenCalledTimes(1)
  })
})
