// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  destinations: vi.fn(),
  getPlan: vi.fn(),
  handlers: {} as Record<string, (event: unknown) => void>,
  listPlans: vi.fn(),
  listPosts: vi.fn(),
  replace: vi.fn(),
  replaceRoute: vi.fn(),
  restore: vi.fn(),
  skip: vi.fn(),
  start: vi.fn(),
  canWrite: true,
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

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateCreatePostTargetSetAPI: mutation(() => null),
      privateDeletePostTargetSetAPI: mutation(() => null),
      privateListPostTargetSetsAPI: query("target-sets", () => ({ items: [] })),
      privateUpdatePostTargetSetAPI: mutation(() => null),
    },
    socialPostsAPIs: {
      privateListSocialPostsAPI: query("posts", () => h.listPosts()),
    },
    publishDestinationsAPIs: {
      privateListPublishDestinationsAPI: query("destinations", () =>
        h.destinations(),
      ),
    },
    socialPostsAiAPIs: {
      privateCreatePlanAPI: mutation((input) => h.create(input)),
      privateGetPageProfileAPI: query("profile", () => ({
        language: null,
        languages: [],
      })),
      privateGetStatusAPI: query("ai-status", () => ({
        ai: { canWrite: h.canWrite },
      })),
      privateGetPlanAPI: query("plan", (input) => h.getPlan(input)),
      privateListPlansAPI: query("plans", (input) => h.listPlans(input)),
      privateReplacePlanItemAPI: mutation((input) => h.replace(input)),
      privateRestorePlanItemAPI: mutation((input) => h.restore(input)),
      privateSkipPlanItemAPI: mutation((input) => h.skip(input)),
      privateStartPlanDraftsAPI: mutation((input) => h.start(input)),
    },
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.replaceRoute, replace: h.replaceRoute }),
}))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.handlers = handlers
  },
}))

const { PlanView } = await import(
  "../src/features/social-posts-ai/components/plan-view"
)

const W = "ws-1"
const OVERSIZED = /\bw-full\b|\bmin-h-1[0-9]\b|\bh-1[0-9]\b/
// 2026-12-09 is a Wednesday: "this week" starts on Monday the 7th.
const TODAY = new Date("2026-12-09T03:00:00Z")

const idea = (title: string, extra: Record<string, unknown> = {}) => ({
  brief: "b",
  channelPostId: null,
  claims: [],
  id: `idea-${title}`,
  needsInput: null,
  productId: null,
  source: "product",
  title,
  ...extra,
})
const item = (
  id: string,
  date: string,
  extra: Record<string, unknown> = {},
) => ({
  date,
  errorCode: null,
  format: "image",
  id,
  idea: idea(`Post ${id}`),
  socialPostId: null,
  status: "planned",
  time: "11:00",
  ...extra,
})
const plan = (over: Record<string, unknown> = {}) => ({
  createdAt: "2026-12-09T03:00:00.000Z",
  days: 30,
  destinationIds: ["d1"],
  draftingLeaseExpiresAt: null,
  id: "plan-1",
  items: [
    item("1", "2026-12-09"),
    item("2", "2026-12-11", {
      format: "carousel",
      idea: idea("Sale day", {
        needsInput: "Which offer?",
        source: "occasion",
      }),
    }),
    item("3", "2026-12-16", { format: "video" }),
  ],
  postsPerWeek: 3,
  status: "ready",
  stalled: false,
  timezone: "Asia/Ho_Chi_Minh",
  updatedAt: "2026-12-09T03:00:00.000Z",
  ...over,
})

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (props: { planId?: string; readOnly?: boolean } = {}) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <PlanView timezone="UTC" workspaceId={W} {...props} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
  await flush()
}
const text = () => document.body.textContent ?? ""
const find = (label: string) =>
  Array.from(document.body.querySelectorAll("button, a")).filter((element) =>
    element.textContent?.trim().startsWith(label),
  ) as HTMLElement[]
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
  await flush()
}

beforeEach(() => {
  h.canWrite = true
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  })
  vi.setSystemTime(TODAY)
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.destinations.mockResolvedValue({
    items: [
      {
        destinations: [
          {
            avatar: null,
            id: "d1",
            name: "Cafe Muối",
            provider: "facebook",
            state: "ready",
          },
          {
            avatar: null,
            id: "d2",
            name: "Other",
            provider: "facebook",
            state: "ready",
          },
        ],
        provider: "facebook",
      },
    ],
  })
  h.listPosts.mockResolvedValue({
    items: [{ targets: [{ destination: { id: "d1" } }] }],
  })
  h.listPlans.mockResolvedValue({ nextCursor: null, plans: [{ id: "plan-1" }] })
  h.getPlan.mockResolvedValue(plan())
  h.create.mockResolvedValue({ needsBusinessDescription: false, plan: plan() })
  h.start.mockResolvedValue(plan({ status: "drafting" }))
  h.skip.mockResolvedValue(item("1", "2026-12-09", { status: "skipped" }))
  h.restore.mockResolvedValue(item("1", "2026-12-09"))
  h.replace.mockResolvedValue(item("1", "2026-12-09"))
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe("PlanView: reading", () => {
  test("the header is the title, with no breadcrumb or back arrow: the Planning tab leads here", async () => {
    await render()

    expect(document.querySelector("h1")?.textContent).toBe("Posting plan")
    expect(document.querySelector("nav[aria-label=breadcrumb]")).toBeNull()
    expect(document.querySelector('a[aria-label="Back"]')).toBeNull()
  })

  test("while the plan loads it shows the skeleton only: no form, no empty text, no lines", async () => {
    h.listPlans.mockReturnValue(new Promise(() => undefined))

    await render()

    expect(document.body.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(find("Create plan")).toHaveLength(0)
    expect(text()).not.toContain("Choose how long")
  })

  test("with no plan yet the form is the screen", async () => {
    h.listPlans.mockResolvedValue({ nextCursor: null, plans: [] })

    await render()

    expect(find("Create plan")).toHaveLength(1)
    expect(text()).toContain("Choose how long and how often")
    expect(h.getPlan).not.toHaveBeenCalled()
  })

  test("reopens the newest plan: lines by week, with their kind and where the idea came from", async () => {
    await render()

    expect(text()).toContain("This week")
    expect(text()).toContain("Next week")
    expect(text()).toContain("One image · From a product")
    expect(text()).toContain("Several images · Coming up")
    expect(text()).toContain("Video · From a product")
    expect(text()).toContain("3 posts from 12/09 to 12/16.")
    expect(find("Change")).toHaveLength(3)
  })

  test("a plan named in the address is read without asking for the newest", async () => {
    await render({ planId: "plan-9" })

    expect(h.listPlans).not.toHaveBeenCalled()
    expect(h.getPlan).toHaveBeenCalledWith({ id: "plan-9", workspaceId: W })
  })

  test("a failed read says so and retries", async () => {
    h.getPlan.mockRejectedValueOnce(new Error("boom"))

    await render()
    expect(text()).toContain("Try again")
    await press(find("Try again")[0])

    expect(text()).toContain("This week")
  })

  test("a long plan shows the first lines, how many are left, and all of them on request", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: ["09", "10", "11", "12", "14", "15"].map((day, index) =>
          item(String(index), `2026-12-${day}`),
        ),
      }),
    )

    await render()
    expect(find("Change")).toHaveLength(4)
    expect(text()).toContain("2 more posts")
    await press(find("See all")[0])

    expect(find("Change")).toHaveLength(6)
    expect(find("Show less")).toHaveLength(1)
  })
})

describe("PlanView: the amber strip and the button", () => {
  test("a line that needs a fact has an amber note and the strip counts exactly those lines", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: [
          item("1", "2026-12-09", {
            idea: idea("A", { needsInput: "Which offer?" }),
          }),
          item("2", "2026-12-10", {
            idea: idea("B", { needsInput: "Which price?" }),
            status: "skipped",
          }),
          item("3", "2026-12-11", {
            idea: idea("C", { needsInput: "Which date?" }),
          }),
          item("4", "2026-12-12"),
        ],
      }),
    )

    await render()

    expect(text()).toContain("Which offer?")
    expect(text()).toContain("2 posts need a fact from you.")
  })

  test("the button counts the lines still to write, not the skipped ones, and one line says singular", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: [
          item("1", "2026-12-09"),
          item("2", "2026-12-10", { status: "skipped" }),
        ],
      }),
    )

    await render()

    expect(find("Create 1 draft")).toHaveLength(1)
    expect(text()).toContain("AI writes the text and lines the posts up")
  })

  test("pressing it starts the drafts of that plan once", async () => {
    await render()

    await press(find("Create 3 drafts")[0])

    expect(h.start).toHaveBeenCalledOnce()
    expect(h.start).toHaveBeenCalledWith({ id: "plan-1", workspaceId: W })
  })

  test("with nothing left to write there is no write button", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: [item("1", "2026-12-09", { status: "skipped" })],
      }),
    )

    await render()

    expect(find("Create 0 drafts")).toHaveLength(0)
    expect(find("Plan again").length).toBeGreaterThan(0)
  })

  test("a workspace that cannot write (read only) disables every action", async () => {
    await render({ readOnly: true })

    expect((find("Create 3 drafts")[0] as HTMLButtonElement).disabled).toBe(
      true,
    )
    for (const button of find("Change")) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
  })
})

describe("PlanView: drafting", () => {
  const drafting = (written: number) =>
    plan({
      items: [
        item("1", "2026-12-09", { socialPostId: "post-1", status: "drafted" }),
        ...(written > 1
          ? [
              item("2", "2026-12-10", {
                socialPostId: "post-2",
                status: "drafted",
              }),
            ]
          : [item("2", "2026-12-10", { status: "drafting" })]),
        item("3", "2026-12-11"),
      ],
      status: "drafting",
    })

  test("shows the progress and a link to each finished draft, in place of the write button", async () => {
    h.getPlan.mockResolvedValue(drafting(1))

    await render()

    expect(text()).toContain("Written 1 / 3")
    const link = find("Open draft")[0] as HTMLAnchorElement
    expect(link.getAttribute("href")).toBe(`/space/${W}/posts/post-1/edit`)
    expect(find("Create 1 draft")).toHaveLength(0)
  })

  test("is updated by the realtime event and never polled", async () => {
    h.getPlan.mockResolvedValue(drafting(1))
    await render()
    const reads = h.getPlan.mock.calls.length

    h.getPlan.mockResolvedValue(drafting(2))
    await act(() =>
      h.handlers.socialPostPlanChanged?.({
        data: { planId: "other-plan", status: "drafting" },
      }),
    )
    await flush()
    expect(h.getPlan.mock.calls.length).toBe(reads)

    await act(() =>
      h.handlers.socialPostPlanChanged?.({
        data: { planId: "plan-1", status: "drafting" },
      }),
    )
    await flush()

    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    expect(text()).toContain("Written 2 / 3")
  })

  test("a plan whose worker stopped says so and can be started again", async () => {
    h.getPlan.mockResolvedValue({ ...drafting(1), stalled: true })

    await render()
    expect(text()).toContain("Writing stopped.")
    expect(text()).not.toContain("Written 1 / 3")
    await press(find("Start again")[0])

    expect(h.start).toHaveBeenCalledWith({ id: "plan-1", workspaceId: W })
  })

  test("a finished plan says how many drafts were written and links to the calendar", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: [
          item("1", "2026-12-09", { socialPostId: "p1", status: "drafted" }),
          item("2", "2026-12-10", { socialPostId: "p2", status: "drafted" }),
        ],
        status: "done",
      }),
    )

    await render()

    expect(text()).toContain("2 drafts written.")
    expect(
      (find("See on the calendar")[0] as HTMLAnchorElement).getAttribute(
        "href",
      ),
    ).toBe(`/space/${W}/posts/calendar`)
  })

  test("a line that could not be written says so and can be changed", async () => {
    h.getPlan.mockResolvedValue(
      plan({
        items: [
          item("1", "2026-12-09", {
            errorCode: "validation",
            status: "failed",
          }),
        ],
        status: "done",
      }),
    )

    await render()

    expect(text()).toContain("Could not be written")
    expect(find("Change")).toHaveLength(1)
  })

  test("a start refused because another plan is being written says why", async () => {
    h.start.mockRejectedValue(new ORPCError("planDraftsInProgress"))

    await render()
    await press(find("Create 3 drafts")[0])

    expect(text()).toContain(
      "Another plan of this workspace is already being written",
    )
  })
})

describe("PlanView: the plan's destinations", () => {
  test("shows where the posts go, only the plan's own destinations", async () => {
    await render()

    expect(text()).toContain("Cafe Muối")
    expect(text()).not.toContain("Other")
  })
})

describe("PlanView: why a line failed", () => {
  const failed = (errorCode: string | null) =>
    plan({
      items: [item("1", "2026-12-09", { errorCode, status: "failed" })],
      status: "done",
    })

  test.each([
    ["workerLost", "The writing stopped before this post was done"],
    ["integrationUnavailable", "Your AI connection was refused"],
    ["aiNotConnected", "No AI is connected"],
    ["aiRateLimited", "The AI was too busy"],
    ["aiRequestInProgress", "The AI was too busy"],
    [
      "aiDailyLimitReached",
      "The AI limit for today is used up. Create the drafts again tomorrow.",
    ],
    ["timeout", "The AI took too long. Create the drafts again."],
    ["draftFailed", "Could not be written this time. Create the drafts again."],
    ["validation", "Could not be written. Change it to try again."],
    [null, "Could not be written. Change it to try again."],
  ])("%s says: %s", async (code, expected) => {
    h.getPlan.mockResolvedValue(failed(code))

    await render()

    expect(text()).toContain(expected)
  })

  test("the day's limit also says what happens to the rest of the plan", async () => {
    h.getPlan.mockResolvedValue(failed("aiDailyLimitReached"))

    await render()

    expect(text()).toContain("The posts not written yet stay in the plan")
  })

  test("another failure shows no daily limit note", async () => {
    h.getPlan.mockResolvedValue(failed("workerLost"))

    await render()

    expect(text()).not.toContain("The posts not written yet stay in the plan")
  })
})

describe("PlanView: the lease timer", () => {
  const drafting = (leaseIn: number | null, stalled = false) =>
    plan({
      draftingLeaseExpiresAt:
        leaseIn === null ? null : new Date(Date.now() + leaseIn).toISOString(),
      items: [item("1", "2026-12-09", { status: "drafting" })],
      stalled,
      status: "drafting",
    })

  test("reads the plan once when it is stalled (the hold ran out and a whole lease more), not before, and never again by itself", async () => {
    h.getPlan.mockResolvedValue(drafting(60_000))
    await render()
    const reads = h.getPlan.mock.calls.length

    // The hold runs out at 60 s: that alone is not a stalled plan yet.
    await act(() => vi.advanceTimersByTimeAsync(100_000))
    expect(h.getPlan.mock.calls.length).toBe(reads)

    h.getPlan.mockResolvedValue(drafting(-1, true))
    await act(() => vi.advanceTimersByTimeAsync(270_000))
    await flush()
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    expect(text()).toContain("Writing stopped.")

    await act(() => vi.advanceTimersByTimeAsync(600_000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
  })

  test("if the read still finds the same hold, one more read follows 30 s later, and no more", async () => {
    const same = drafting(60_000)
    h.getPlan.mockResolvedValue(same)
    await render()
    const reads = h.getPlan.mock.calls.length

    // First timer: lease (60 s) + one lease (300 s) + 2 s.
    await act(() => vi.advanceTimersByTimeAsync(363_000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    await act(() => vi.advanceTimersByTimeAsync(27_000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 2)

    await act(() => vi.advanceTimersByTimeAsync(3_600_000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 2)
  })

  test("a screen that goes away during the first read sets no second read", async () => {
    const same = drafting(60_000)
    h.getPlan.mockResolvedValue(same)
    await render()
    const reads = h.getPlan.mock.calls.length
    // The read the first timer makes stays pending until the screen is gone.
    let finish: (value: unknown) => void = () => undefined
    h.getPlan.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )

    await act(() => vi.advanceTimersByTimeAsync(363_000))
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    await act(() => root.unmount())
    // It answers with the same hold: a mounted screen would read once more.
    finish(same)
    await flush()
    await act(() => vi.advanceTimersByTimeAsync(3_600_000))

    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
    root = createRoot(container)
  })

  test("a new hold (a settled line) resets the timer", async () => {
    h.getPlan.mockResolvedValue(drafting(60_000))
    await render()
    const reads = h.getPlan.mock.calls.length

    h.getPlan.mockResolvedValue(drafting(300_000))
    await act(() =>
      h.handlers.socialPostPlanChanged?.({
        data: { planId: "plan-1", status: "drafting" },
      }),
    )
    await flush()
    await act(() => vi.advanceTimersByTimeAsync(100_000))

    // Only the event's read: the old timer was cleared.
    expect(h.getPlan.mock.calls.length).toBe(reads + 1)
  })

  test("a plan that is not drafting sets no timer", async () => {
    await render()
    const reads = h.getPlan.mock.calls.length

    await act(() => vi.advanceTimersByTimeAsync(3_600_000))

    expect(h.getPlan.mock.calls.length).toBe(reads)
  })
})

describe("PlanView: changing a line", () => {
  test("Change opens the choice; another idea asks the AI once with a fresh key and closes", async () => {
    await render()

    await press(find("Change")[0])
    expect(text()).toContain("Change this post")
    await press(find("Another idea")[0])

    expect(h.replace).toHaveBeenCalledOnce()
    expect(h.replace.mock.calls[0][0]).toMatchObject({
      id: "plan-1",
      itemId: "1",
      workspaceId: W,
    })
    expect(h.replace.mock.calls[0][0].idempotencyKey).toEqual(
      expect.any(String),
    )
    // The dialog leaves with a transition jsdom never finishes: it is closed, not open.
    expect(
      document.body.querySelector("[role=dialog]")?.hasAttribute("data-open") ??
        false,
    ).toBe(false)
  })

  test("each press of another idea is a new paid call with a new key", async () => {
    await render()

    await press(find("Change")[0])
    await press(find("Another idea")[0])
    await press(find("Change")[0])
    await press(find("Another idea")[0])

    const keys = h.replace.mock.calls.map((call) => call[0].idempotencyKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  test("skipping leaves the line out and asks nothing of the AI; a skipped line can be restored", async () => {
    await render()
    await press(find("Change")[0])

    await press(find("Skip this post")[0])

    expect(h.skip).toHaveBeenCalledWith({
      id: "plan-1",
      itemId: "1",
      workspaceId: W,
    })
    expect(h.replace).not.toHaveBeenCalled()

    h.getPlan.mockResolvedValue(
      plan({ items: [item("1", "2026-12-09", { status: "skipped" })] }),
    )
    await act(() => queryClient.invalidateQueries())
    await flush()
    await press(find("Restore")[0])

    expect(h.restore).toHaveBeenCalledWith({
      id: "plan-1",
      itemId: "1",
      workspaceId: W,
    })
  })

  test("a refused change keeps the dialog open and says why", async () => {
    h.replace.mockRejectedValue(new ORPCError("planItemNotEditable"))
    await render()

    await press(find("Change")[0])
    await press(find("Another idea")[0])

    expect(text()).toContain(
      "This post is being written or is already written.",
    )
    expect(text()).toContain("Change this post")
  })
})

describe("PlanView: making a plan", () => {
  beforeEach(() => {
    h.listPlans.mockResolvedValue({ nextCursor: null, plans: [] })
  })

  test("the form is three labelled fields and a normal-size Create plan button", async () => {
    await render()

    const create = find("Create plan")[0] as HTMLButtonElement
    expect(create.className).not.toMatch(OVERSIZED)
    expect(create.className).toContain("h-8")
    expect(document.body.textContent).toContain("Length of the plan")
    expect(document.body.textContent).toContain("Posts per week")
    expect(document.querySelector("select")).toBeNull()
  })

  test("asks once, with the chosen length and pace and a fresh key, then opens the new plan", async () => {
    await render()
    await press(find("1 week")[0])
    await act(() => {
      document.body
        .querySelector<HTMLElement>('[data-slot="select-trigger"]')
        ?.click()
    })
    const five = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((option) => option.textContent?.trim() === "5 posts a week")
    await act(() => {
      // Base UI selects on the pointer sequence, not on a bare click().
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        five?.dispatchEvent(new MouseEvent(type, { bubbles: true }))
      }
    })

    await press(find("Create plan")[0])

    expect(h.create).toHaveBeenCalledOnce()
    expect(h.create.mock.calls[0][0]).toMatchObject({
      days: 7,
      postsPerWeek: 5,
      workspaceId: W,
    })
    expect(h.create.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String))
    expect(h.replaceRoute).toHaveBeenCalledWith(
      `/space/${W}/posts/plan?plan=plan-1`,
    )
  })

  test("the defaults are a month and three a week", async () => {
    await render()

    await press(find("Create plan")[0])

    expect(h.create.mock.calls[0][0]).toMatchObject({
      days: 30,
      postsPerWeek: 3,
    })
  })

  test("shows the pages the posts are for, and plans for the ones picked", async () => {
    await render()
    const page = (name: string) =>
      Array.from(document.body.querySelectorAll("button")).find((button) =>
        button.textContent?.includes(name),
      )
    expect(page("Cafe Muối")?.getAttribute("aria-pressed")).toBe("true")
    expect(page("Other")?.getAttribute("aria-pressed")).toBe("false")

    await press(page("Other"))
    await press(page("Cafe Muối"))
    await press(find("Create plan")[0])

    expect(h.create.mock.calls[0][0].destinations).toEqual(["d2"])
  })

  test("no page picked: nothing can be planned, and the form says why", async () => {
    await render()

    await press(
      Array.from(document.body.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("Cafe Muối"),
      ),
    )

    expect((find("Create plan")[0] as HTMLButtonElement).disabled).toBe(true)
    expect(text()).toContain(messages.socialPostsAi.series.reason.destination)
  })

  test("while it runs the button is disabled and the wait is explained", async () => {
    h.create.mockReturnValue(new Promise(() => undefined))
    await render()

    await press(find("Create plan")[0])

    expect((find("Create plan")[0] as HTMLButtonElement).disabled).toBe(true)
    expect(text()).toContain("AI is planning your posts")
    expect(h.create).toHaveBeenCalledOnce()
  })

  test("a page with nothing to build from sends the seller to tell AI about it", async () => {
    h.create.mockResolvedValue({ needsBusinessDescription: true, plan: null })
    await render()

    await press(find("Create plan")[0])

    expect(text()).toContain("AI needs to know what your page is about first.")
    expect(
      (find("Tell AI about your page")[0] as HTMLAnchorElement).getAttribute(
        "href",
      ),
    ).toBe(`/space/${W}/posts/ai-profile`)
    expect(h.replaceRoute).not.toHaveBeenCalled()
  })

  test("a failure is said in plain words and pressing again is a new call", async () => {
    h.create.mockRejectedValueOnce(new ORPCError("planNoFreeSlot"))
    await render()

    await press(find("Create plan")[0])
    expect(text()).toContain("No posting time is free in this period.")
    await press(find("Create plan")[0])

    const keys = h.create.mock.calls.map((call) => call[0].idempotencyKey)
    expect(keys[0]).not.toBe(keys[1])
  })

  test("without an AI it says how to connect one and nothing can be pressed", async () => {
    h.canWrite = false
    await render()

    expect((find("Create plan")[0] as HTMLButtonElement).disabled).toBe(true)
    expect(
      document.body.querySelector('a[href$="/settings/integrations"]'),
    ).not.toBeNull()
  })

  test("a read-only workspace cannot make a plan", async () => {
    await render({ readOnly: true })

    expect((find("Create plan")[0] as HTMLButtonElement).disabled).toBe(true)
  })

  test("Plan again on an open plan shows the form for a new one", async () => {
    h.listPlans.mockResolvedValue({
      nextCursor: null,
      plans: [{ id: "plan-1" }],
    })
    await render()

    await press(find("Plan again")[0])

    expect(find("Create plan")).toHaveLength(1)
  })
})
