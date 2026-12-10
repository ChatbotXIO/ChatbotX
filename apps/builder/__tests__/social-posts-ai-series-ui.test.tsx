// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  approve: vi.fn(),
  approveMany: vi.fn(),
  awaiting: vi.fn(),
  createSeries: vi.fn(),
  destinations: vi.fn(),
  endSeries: vi.fn(),
  handlers: {} as Record<string, (event: unknown) => void>,
  listSeries: vi.fn(),
  pauseSeries: vi.fn(),
  reject: vi.fn(),
  resumeSeries: vi.fn(),
  status: vi.fn(),
  updateSeries: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})
const infinite = (name: string, run: (input: unknown) => unknown) => ({
  infiniteOptions: ({
    input,
    ...rest
  }: {
    input: (cursor: unknown) => unknown
  }) => ({
    ...rest,
    queryFn: ({ pageParam }: { pageParam: unknown }) => run(input(pageParam)),
    queryKey: [name, input(undefined)],
  }),
  key: () => [name],
})
const mutation = (run: (input: unknown) => unknown) => ({
  key: () => ["mutation"],
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    publishDestinationsAPIs: {
      privateListPublishDestinationsAPI: query("destinations", () =>
        h.destinations(),
      ),
    },
    socialPostsAiAPIs: {
      privateGetPageProfileAPI: query("profile", () => ({
        language: null,
        languages: [],
      })),
      privateGetStatusAPI: query("status", () => h.status()),
    },
    socialPostsAiSeriesAPIs: {
      key: () => ["series"],
      privateCreateAiSeriesAPI: mutation((input) => h.createSeries(input)),
      privateEndAiSeriesAPI: mutation((input) => h.endSeries(input)),
      privateListAiSeriesAPI: infinite("series-list", (input) =>
        h.listSeries(input),
      ),
      privateListAwaitingApprovalSocialPostsAPI: infinite("awaiting", (input) =>
        h.awaiting(input),
      ),
      privatePauseAiSeriesAPI: mutation((input) => h.pauseSeries(input)),
      privateResumeAiSeriesAPI: mutation((input) => h.resumeSeries(input)),
      privateUpdateAiSeriesAPI: mutation((input) => h.updateSeries(input)),
    },
    socialPostsApprovalAPIs: {
      privateApproveManySocialPostsAPI: mutation((input) =>
        h.approveMany(input),
      ),
      privateApproveSocialPostAPI: mutation((input) => h.approve(input)),
      privateRejectSocialPostAPI: mutation((input) => h.reject(input)),
    },
    socialPostsAPIs: {
      privateCountSocialPostsAPI: { key: () => ["count"] },
      privateGetSocialPostAPI: { key: () => ["get-post"] },
      privateListSocialPostsAPI: { key: () => ["list-posts"] },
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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock("sonner", () => ({ toast: h.toast }))
// Saved sets of pages belong to the composer's own picker.
vi.mock("../src/features/social-posts/components/target-set-picker", () => ({
  TargetSetPicker: () => null,
}))
// The AI that draws the pictures is the AI-in-use feature's own screen.
vi.mock("../src/features/social-posts-ai/components/ai-in-use-line", () => ({
  AiInUseLine: () => <p>AI in use</p>,
}))

const { AiSeriesView } = await import(
  "../src/features/social-posts-ai/components/ai-series-view"
)
const { PendingApprovalList } = await import(
  "../src/features/social-posts-ai/components/pending-approval-list"
)
const { AwaitingApprovalBanner } = await import(
  "../src/features/social-posts-ai/components/awaiting-approval-banner"
)
const { useAwaitingTotal } = await import(
  "../src/features/social-posts-ai/hooks/use-approval"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const W = "ws-1"
// The banner takes its counts from the Posts page's own `useAwaitingTotal`.
const BannerProbe = () => (
  <AwaitingApprovalBanner awaiting={useAwaitingTotal(W)} workspaceId={W} />
)
const OVERSIZED = /\bw-full\b|\bh-1[0-9]\b|\bmin-h-1/
const APPROVE_ALL = /^Approve \d+ posts/
const PAGE_BUTTON = /Cafe Muối/
const ANY_APPROVE = /Approve/
const APPROVE_51 = /^Approve 51/
const NOW = new Date("2026-12-08T10:00:00Z")

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (ui: ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider
          locale="en"
          messages={messages}
          timeZone="Asia/Ho_Chi_Minh"
        >
          {ui}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const text = () => document.body.textContent ?? ""
const buttons = () => Array.from(document.querySelectorAll("button"))
const buttonNamed = (name: RegExp | string) => {
  const found = buttons().find((button) =>
    typeof name === "string"
      ? button.textContent?.trim() === name
      : name.test(button.textContent ?? ""),
  )
  if (!found) {
    throw new Error(
      `no button ${String(name)}; have: ${buttons()
        .map((b) => b.textContent?.trim())
        .join(" | ")}`,
    )
  }
  return found
}
const press = async (button: Element) => {
  await act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
  await flush()
}
const type = async (input: HTMLInputElement, value: string) => {
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const target = (name: string) => ({
  destination: { id: "d1", name },
  media: [
    { aiGenerated: true, kind: "image", url: "https://files.test/a.png" },
  ],
})
const waitingPost = (
  id: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  approvalSlotAt: new Date("2026-12-09T02:00:00Z"),
  approvalState: "pending",
  id,
  media: [
    { aiGenerated: true, kind: "image", url: "https://files.test/a.png" },
  ],
  targets: [target("Cafe Muối")],
  text: `Post ${id}\nsecond line`,
  updatedAt: new Date("2026-12-08T09:00:00.000Z"),
  ...over,
})
const page = (items: unknown[], nextCursor?: unknown) => ({
  items,
  nextCursor,
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  queryClient = makeQueryClient()
  for (const mock of Object.values(h)) {
    if (typeof mock === "function" && "mockReset" in mock) {
      mock.mockReset()
    }
  }
  h.toast.error.mockReset()
  h.toast.success.mockReset()
  h.handlers = {}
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
        ],
        provider: "facebook",
        truncated: false,
      },
    ],
  })
  h.status.mockResolvedValue({ ai: { canWrite: true } })
  h.listSeries.mockResolvedValue(page([]))
  h.awaiting.mockImplementation(async (input) =>
    (input as { state: string }).state === "pending" ? page([]) : page([]),
  )
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("the schedule form", () => {
  test("offers daily, days of the week and specific dates, and no monthly", async () => {
    await render(
      <AiSeriesView
        readOnly={false}
        timezone="Asia/Ho_Chi_Minh"
        workspaceId={W}
      />,
    )

    expect(text()).toContain("Every day")
    expect(text()).toContain("Days of the week")
    expect(text()).toContain("Specific dates")
    expect(text().toLowerCase()).not.toContain("monthly")
    expect(text()).toContain(
      "AI finishes writing 1 day before the post time and tells you. If you have not approved it by then, the post is not published.",
    )
  })

  test("the header is the title, with no breadcrumb or back arrow: the Plan tab leads here", async () => {
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    expect(document.querySelector("h1")?.textContent).toBe("Recurring AI posts")
    expect(document.querySelector("nav[aria-label=breadcrumb]")).toBeNull()
    expect(document.querySelector('a[aria-label="Back"]')).toBeNull()
  })

  test("shows only a skeleton while the page's facts load", async () => {
    h.destinations.mockReturnValue(new Promise(() => undefined))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    expect(document.querySelector("[aria-busy]")).not.toBeNull()
    expect(text()).not.toContain("Turn this schedule on")
    expect(text()).not.toContain("What to write about")
  })

  test("days of the week needs at least one day, and says so", async () => {
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )
    expect(buttonNamed("Turn this schedule on").disabled).toBe(false)

    // Monday, Wednesday and Friday are on by default: turn them all off.
    const days = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        "fieldset:not([aria-labelledby]) button",
      ),
    )
    expect(days).toHaveLength(7)
    for (const day of days.filter(
      (d) => d.getAttribute("aria-pressed") === "true",
    )) {
      await press(day)
    }

    expect(buttonNamed("Turn this schedule on").disabled).toBe(true)
    expect(text()).toContain("Pick at least one day.")
  })

  test("specific dates needs at least one date", async () => {
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )
    await press(buttonNamed("Specific dates"))

    expect(buttonNamed("Turn this schedule on").disabled).toBe(true)
    expect(text()).toContain("Pick at least one date.")
    expect(text()).toContain("Pick dates")
  })

  test("every schedule kind shows the paid AI work it means", async () => {
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    // The default is three weekdays: about 13 runs a month.
    expect(text()).toContain(
      "About 13 AI writing calls and up to 13 AI-drawn pictures a month",
    )

    await press(buttonNamed("Every day"))

    expect(text()).toContain(
      "About 30 AI writing calls and up to 30 AI-drawn pictures a month",
    )
  })

  test("without a writing AI it says how to connect one and cannot be turned on", async () => {
    h.status.mockResolvedValue({ ai: { canWrite: false } })
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )

    expect(text()).toContain(
      "Connect an AI that writes text to turn on a schedule.",
    )
    const link = Array.from(document.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Connect AI"),
    )
    expect(link?.getAttribute("href")).toBe(`/space/${W}/settings/integrations`)
    expect(buttonNamed("Turn this schedule on").disabled).toBe(true)
  })

  test("turning it on creates the series through the API's schedule shape and refreshes the list", async () => {
    h.createSeries.mockResolvedValue({
      id: "s1",
      nextRuns: ["2026-12-09T02:00:00.000Z"],
    })
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    await render(
      <AiSeriesView
        readOnly={false}
        timezone="Asia/Ho_Chi_Minh"
        workspaceId={W}
      />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "  Coffee tips  ",
    )

    await press(buttonNamed("Turn this schedule on"))

    expect(h.createSeries).toHaveBeenCalledExactlyOnceWith({
      destinations: ["d1"],
      idempotencyKey: expect.any(String),
      schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3, 5] },
      timezone: "Asia/Ho_Chi_Minh",
      topic: "Coffee tips",
      workspaceId: W,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["series"] })
    expect(h.toast.success).toHaveBeenCalledWith(
      expect.stringContaining("The schedule is on. The first post is for"),
    )
  })

  test("pressing again after a lost answer sends the same key, so the server returns the series it made instead of a second one", async () => {
    h.createSeries
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValue({ id: "s1", nextRuns: [] })
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )

    await press(buttonNamed("Turn this schedule on"))
    await press(buttonNamed("Turn this schedule on"))

    expect(h.createSeries).toHaveBeenCalledTimes(2)
    const [first, second] = h.createSeries.mock.calls.map(
      ([input]) => input.idempotencyKey,
    )
    expect(first).toEqual(expect.any(String))
    expect(second).toBe(first)
  })

  test("a refused series says why, in words", async () => {
    h.createSeries.mockRejectedValue(
      new ORPCError("aiSeriesLimitReached", { message: "limit" }),
    )
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )

    await press(buttonNamed("Turn this schedule on"))

    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "You already have the most schedules allowed",
    )
  })
})

describe("the schedules that exist", () => {
  const series = (state: string) => ({
    destinationIds: ["d1"],
    id: "s1",
    nextRunAt: new Date("2026-12-09T02:00:00Z"),
    schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3, 5] },
    state,
    timezone: "Asia/Tokyo",
    topic: "Coffee tips",
  })

  test("pausing does not ask", async () => {
    h.listSeries.mockResolvedValue(page([series("active")]))
    h.pauseSeries.mockResolvedValue(series("paused"))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    expect(text()).toContain("Coffee tips")
    expect(text()).toContain("Mon, Wed, Fri at 09:00")

    await press(buttonNamed("Pause"))

    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(h.pauseSeries).toHaveBeenCalledExactlyOnceWith({
      id: "s1",
      workspaceId: W,
    })
  })

  test("ending asks, states that waiting posts are kept, and only then ends", async () => {
    h.listSeries.mockResolvedValue(page([series("active")]))
    h.endSeries.mockResolvedValue(series("ended"))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    await press(buttonNamed("End"))

    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain("End this schedule?")
    expect(dialog?.textContent).toContain(
      "The schedule stops for good and cannot be reopened. Posts already waiting for your approval are kept.",
    )
    expect(h.endSeries).not.toHaveBeenCalled()

    await press(buttonNamed("End schedule"))

    expect(h.endSeries).toHaveBeenCalledExactlyOnceWith({
      id: "s1",
      workspaceId: W,
    })
  })

  test("Edit fills the same form with the schedule and saves the changes through update, then the form is new again", async () => {
    h.listSeries.mockResolvedValue(
      page([{ ...series("active"), language: "ja" }]),
    )
    h.updateSeries.mockResolvedValue(series("active"))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    await press(buttonNamed("Edit"))

    expect(text()).toContain("Edit schedule: Coffee tips")
    const topic = document.querySelector("#ai-series-topic") as HTMLInputElement
    expect(topic.value).toBe("Coffee tips")
    await type(topic, "Coffee tips for winter")
    await press(buttonNamed("Save changes"))

    expect(h.updateSeries).toHaveBeenCalledExactlyOnceWith({
      destinations: ["d1"],
      id: "s1",
      language: "ja",
      schedule: { kind: "weekdays", time: "09:00", weekdays: [1, 3, 5] },
      topic: "Coffee tips for winter",
      workspaceId: W,
    })
    expect(h.createSeries).not.toHaveBeenCalled()
    expect(h.toast.success).toHaveBeenCalledWith(
      "Schedule saved. Changes apply from the next post.",
    )
    expect(text()).not.toContain("Edit schedule:")
    expect(buttonNamed("Turn this schedule on")).toBeDefined()
  })

  test("Cancel leaves editing without saving", async () => {
    h.listSeries.mockResolvedValue(page([series("active")]))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    await press(buttonNamed("Edit"))
    await press(buttonNamed("Cancel"))

    expect(h.updateSeries).not.toHaveBeenCalled()
    expect(text()).not.toContain("Edit schedule:")
  })

  test("a schedule in another language says so, and a read-only member cannot edit it", async () => {
    h.listSeries.mockResolvedValue(
      page([{ ...series("active"), language: "ja" }]),
    )
    await render(<AiSeriesView readOnly timezone="UTC" workspaceId={W} />)

    expect(text()).toContain("Mon, Wed, Fri at 09:00 · Japanese")
    expect(buttonNamed("Edit").disabled).toBe(true)
  })

  test("a paused schedule can be resumed, an ended one has no buttons, and nothing renders when there is none", async () => {
    h.listSeries.mockResolvedValue(page([series("paused")]))
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    expect(buttons().some((b) => b.textContent === "Resume")).toBe(true)

    h.listSeries.mockResolvedValue(page([series("ended")]))
    await act(() => queryClient.invalidateQueries())
    await flush()
    expect(buttons().some((b) => b.textContent === "Resume")).toBe(false)
    expect(buttons().some((b) => b.textContent === "End")).toBe(false)
  })
})

describe("the list of posts waiting for approval", () => {
  const pendingPage = (nextCursor?: unknown) =>
    page(
      [
        waitingPost("p1"),
        waitingPost("p2", {
          approvalSlotAt: new Date("2026-12-11T02:00:00Z"),
          text: "Second post",
        }),
      ],
      nextCursor,
    )
  const expiredPost = waitingPost("p9", {
    approvalSlotAt: new Date("2026-12-07T02:00:00Z"),
    approvalState: "expired",
    text: "Why does salted coffee have salt?",
  })
  const serve = (pending: unknown, expired: unknown = page([])) =>
    h.awaiting.mockImplementation(async (input) =>
      (input as { state: string }).state === "pending" ? pending : expired,
    )

  test("shows only a skeleton while loading", async () => {
    h.awaiting.mockReturnValue(new Promise(() => undefined))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(document.querySelector("[aria-busy]")).not.toBeNull()
    expect(text()).toContain("Waiting for your approval")
    expect(buttons().some((b) => b.textContent === "Approve")).toBe(false)
  })

  test("each post shows when it goes out and how long is left, with its three buttons", async () => {
    serve(pendingPage(), page([expiredPost]))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("Post p1")
    expect(text()).toContain("Cafe Muối")
    expect(text()).toContain("AI-drawn picture")
    // 2026-12-09T02:00Z is 09:00 in Ho Chi Minh, 16 hours after the fake "now".
    expect(text()).toContain("Publishes Wed, 12/09 · 09:00 AM · 16 hours left")
    expect(buttons().filter((b) => b.textContent === "Approve")).toHaveLength(2)
    expect(
      buttons().filter((b) => b.textContent === "Discard this post"),
    ).toHaveLength(2)
    const edit = Array.from(document.querySelectorAll("a")).find(
      (a) => a.textContent === "View and edit",
    )
    expect(edit?.getAttribute("href")).toBe(`/space/${W}/posts/p1/edit`)
    expect(text()).toContain("Approve 2 posts still in time")
  })

  test("a post past its time is listed apart and is not approved as planned", async () => {
    serve(page([]), page([expiredPost]))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("Past its time")
    expect(text()).toContain(
      "This post was not published because it was not approved.",
    )
    expect(buttons().some((b) => b.textContent === "Pick another time")).toBe(
      true,
    )
    expect(buttons().some((b) => b.textContent === "Discard")).toBe(true)
    expect(buttons().some((b) => b.textContent === "Approve")).toBe(false)
    // Nothing is in time, so there is no approve-all button.
    expect(text()).not.toContain("still in time")

    await press(buttonNamed("Pick another time"))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Pick another time",
    )
  })

  test("pages by keyset: the next page is asked with the cursor, never everything at once", async () => {
    const cursor = "opaque-cursor-from-the-server"
    serve(pendingPage(cursor))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)
    expect(h.awaiting).toHaveBeenCalledWith({
      cursor: undefined,
      limit: 30,
      state: "pending",
      workspaceId: W,
    })

    h.awaiting.mockClear()
    serve(page([waitingPost("p3")]))
    await press(buttonNamed("Show more"))

    expect(h.awaiting).toHaveBeenCalledWith({
      cursor,
      limit: 30,
      state: "pending",
      workspaceId: W,
    })
  })

  test("approving sends the version the person saw and refreshes the lists", async () => {
    serve(pendingPage())
    h.approve.mockResolvedValue({ id: "p1" })
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(
      buttons().filter(
        (b) => b.textContent === "Approve",
      )[0] as HTMLButtonElement,
    )

    expect(h.approve).toHaveBeenCalledExactlyOnceWith({
      acknowledgeChanges: undefined,
      expectedUpdatedAt: "2026-12-08T09:00:00.000Z",
      id: "p1",
      scheduledAt: undefined,
      workspaceId: W,
    })
    const keys = invalidate.mock.calls.map(([filters]) =>
      JSON.stringify(filters?.queryKey),
    )
    expect(keys).toContain(JSON.stringify(["awaiting"]))
    expect(keys).toContain(JSON.stringify(["list-posts"]))
    expect(keys).toContain(JSON.stringify(["get-post"]))
  })

  test("a product that changed shows what changed and asks again, then approves with the acknowledgement", async () => {
    serve(pendingPage())
    h.approve
      .mockRejectedValueOnce(
        new ORPCError("factsChanged", {
          data: {
            available: 1,
            newName: "Salted coffee",
            newPrice: "45000",
            oldName: "Salted coffee",
            oldPrice: "39000",
          },
          message: "changed",
          status: 409,
        }),
      )
      .mockResolvedValueOnce({ id: "p1" })
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(
      buttons().filter(
        (b) => b.textContent === "Approve",
      )[0] as HTMLButtonElement,
    )

    expect(text()).toContain(
      "Salted coffee changed since this post was written (39000 → 45000)",
    )
    expect(h.toast.error).not.toHaveBeenCalled()

    await press(buttonNamed("Approve anyway"))

    expect(h.approve).toHaveBeenLastCalledWith(
      expect.objectContaining({ acknowledgeChanges: true, id: "p1" }),
    )
  })

  test("a post edited meanwhile says so, and the list is read again", async () => {
    serve(pendingPage())
    h.approve.mockRejectedValue(
      new ORPCError("socialPostChangedMeanwhile", {
        message: "x",
        status: 409,
      }),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)
    h.awaiting.mockClear()

    await press(
      buttons().filter(
        (b) => b.textContent === "Approve",
      )[0] as HTMLButtonElement,
    )

    expect(h.toast.error).toHaveBeenCalledWith(
      "This post changed while you were reading it. Read it again, then approve.",
    )
    expect(h.awaiting).toHaveBeenCalled()
  })

  test("a post with no picture cannot be approved where a picture is needed", async () => {
    serve(
      page([
        waitingPost("p1", {
          media: [],
          targets: [
            {
              contentType: "image",
              destination: { id: "d1", name: "Cafe Muối" },
              media: [],
              provider: "instagram",
            },
          ],
        }),
      ]),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("Needs a picture")
    expect(buttonNamed("Approve").disabled).toBe(true)
    expect(text()).not.toContain("still in time")
  })

  test("discarding asks with the exact wording and only then rejects", async () => {
    serve(pendingPage())
    h.reject.mockResolvedValue({ id: "p1" })
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(
      buttons().filter(
        (b) => b.textContent === "Discard this post",
      )[0] as HTMLButtonElement,
    )

    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain(
      "This post will not be published at Wed, 12/09 09:00 AM. The content stays in Drafts.",
    )
    expect(h.reject).not.toHaveBeenCalled()

    const confirm = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent === "Discard this post",
    )
    await press(confirm as Element)

    expect(h.reject).toHaveBeenCalledExactlyOnceWith({
      id: "p1",
      workspaceId: W,
    })
  })

  test("approve all lists every post and time, confirms once, then tells what happened to each", async () => {
    serve(pendingPage())
    h.approveMany.mockResolvedValue({
      results: [
        { id: "p1", ok: true },
        { id: "p2", ok: false, reason: "approvalSlotPassed" },
      ],
    })
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(buttonNamed("Approve 2 posts still in time"))

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain("Approve 2 posts?")
    expect(dialog?.textContent).toContain("Post p1")
    expect(dialog?.textContent).toContain("Second post")
    expect(h.approveMany).not.toHaveBeenCalled()

    await press(
      Array.from(dialog?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent === "Approve",
      ) as Element,
    )

    expect(h.approveMany).toHaveBeenCalledExactlyOnceWith({
      posts: [
        { id: "p1", updatedAt: "2026-12-08T09:00:00.000Z" },
        { id: "p2", updatedAt: "2026-12-08T09:00:00.000Z" },
      ],
      workspaceId: W,
    })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Approved 1 of 2",
    )
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "The time has passed",
    )
  })

  test("registers no realtime listener of its own: the Posts layout's one sync re-reads the lists", async () => {
    serve(pendingPage())
    h.handlers = {}
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(h.handlers.socialPostChanged).toBeUndefined()
  })

  test("has no back arrow: the Posts tabs above it are the way out", async () => {
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(document.querySelector('a[aria-label="Back"]')).toBeNull()
    expect(
      Array.from(document.querySelectorAll("a")).some(
        (a) => a.getAttribute("href") === `/space/${W}/posts`,
      ),
    ).toBe(false)
  })

  test("with nothing waiting it says when posts appear here and links to the recurring posts", async () => {
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain(
      "No posts are waiting for approval yet. Posts appear here when your recurring AI posts have one ready.",
    )
    expect(
      Array.from(document.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual([`/space/${W}/posts/ai-series`])
  })

  test("the approve-all button is a standard Button, not a full-width bar", async () => {
    serve(pendingPage())
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    const approveAll = buttons().find((b) =>
      APPROVE_ALL.test(b.textContent ?? ""),
    )
    expect(approveAll?.className).not.toMatch(OVERSIZED)
  })

  test("renders no filler text when nothing waits", async () => {
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).not.toContain("AI has written")
    expect(buttons().some((b) => ANY_APPROVE.test(b.textContent ?? ""))).toBe(
      false,
    )
  })
})

describe("the banner on the Posts page", () => {
  test("is not shown when no post waits", async () => {
    await render(<BannerProbe />)
    expect(text()).toBe("")
  })

  test("says how many wait and links to the list", async () => {
    h.awaiting.mockImplementation(async (input) =>
      (input as { state: string }).state === "pending"
        ? page([waitingPost("p1"), waitingPost("p2")])
        : page([]),
    )
    await render(<BannerProbe />)

    expect(text()).toContain("2 AI-written posts are waiting for your approval")
    expect(document.querySelector("a")?.getAttribute("href")).toBe(
      `/space/${W}/posts?show=awaiting`,
    )
  })

  test("marks a longer list of posts still in time with a plus", async () => {
    h.awaiting.mockImplementation(async (input) =>
      (input as { state: string }).state === "pending"
        ? page([waitingPost("p1")], "next-page")
        : page([]),
    )
    await render(<BannerProbe />)

    expect(text()).toContain("1+ AI-written post is waiting for your approval")
  })
})

describe("review fixes", () => {
  const serve = (pending: unknown, expired: unknown = page([])) =>
    h.awaiting.mockImplementation(async (input) =>
      (input as { state: string }).state === "pending" ? pending : expired,
    )
  const approveButtons = () =>
    buttons().filter((b) => b.textContent === "Approve")
  const changed = {
    available: 1,
    newName: "Salted coffee",
    newPrice: "45000",
    oldName: "Salted coffee",
    oldPrice: "39000",
  }

  test("the banner counts only posts still in time; the ones past their time are a smaller link of their own", async () => {
    serve(
      page([waitingPost("p1")]),
      page([waitingPost("p9", { approvalState: "expired" })]),
    )
    await render(<BannerProbe />)

    expect(text()).toContain("1 AI-written post is waiting for your approval")
    expect(text()).toContain("1 not approved in time")
    const links = Array.from(document.querySelectorAll("a"))
    expect(links).toHaveLength(2)
    expect(
      links.every(
        (a) => a.getAttribute("href") === `/space/${W}/posts?show=awaiting`,
      ),
    ).toBe(true)
  })

  test("with only expired posts the banner shows just that link", async () => {
    serve(page([]), page([waitingPost("p9", { approvalState: "expired" })]))
    await render(<BannerProbe />)

    expect(text()).toContain("1 not approved in time")
    expect(text()).not.toContain("waiting for your approval")
  })

  test("a changed product is shown on the card before any press, but only the server's answer to a press can be acknowledged", async () => {
    serve(page([waitingPost("p1", { factsChanged: changed })]))
    h.approve
      .mockRejectedValueOnce(
        new ORPCError("factsChanged", {
          data: { ...changed, newPrice: "50000" },
          message: "changed",
          status: 409,
        }),
      )
      .mockResolvedValueOnce({ id: "p1" })
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    // Shown from the list, display only: the button is the plain one.
    expect(text()).toContain(
      "Salted coffee changed since this post was written (39000 → 45000)",
    )
    expect(buttons().some((b) => b.textContent === "Approve anyway")).toBe(
      false,
    )

    await press(approveButtons()[0] as HTMLButtonElement)

    // The first press carries no acknowledgement ...
    expect(h.approve).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ acknowledgeChanges: undefined, id: "p1" }),
    )
    // ... the 409 then shows the values the server holds now ...
    expect(text()).toContain("(39000 → 50000)")
    expect(text()).not.toContain("(39000 → 45000)")

    await press(buttonNamed("Approve anyway"))

    // ... and only the press after it acknowledges those values.
    expect(h.approve).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ acknowledgeChanges: true, id: "p1" }),
    )
  })

  test("a pending post whose slot has passed is shown as past its time, with a way forward", async () => {
    serve(
      page([
        waitingPost("p1", { approvalSlotAt: new Date("2026-12-08T09:00:00Z") }),
      ]),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("Past its time")
    expect(approveButtons()).toHaveLength(0)
    expect(buttons().some((b) => b.textContent === "Pick another time")).toBe(
      true,
    )
    expect(text()).not.toContain("still in time")
  })

  test("a press the server refuses because the slot passed opens the time picker", async () => {
    serve(page([waitingPost("p1")]))
    h.approve.mockRejectedValue(
      new ORPCError("approvalSlotPassed", { message: "passed", status: 409 }),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(approveButtons()[0] as HTMLButtonElement)

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Pick another time",
    )
  })

  test("a past-time post with no picture cannot be given a new time until it has one", async () => {
    serve(
      page([]),
      page([
        waitingPost("p9", {
          approvalState: "expired",
          media: [],
          targets: [
            {
              contentType: "image",
              destination: { id: "d1", name: "Cafe Muối" },
              media: [],
              provider: "instagram",
            },
          ],
        }),
      ]),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    const pick = buttonNamed("Pick another time")
    expect(pick.disabled).toBe(true)
    expect(pick.getAttribute("aria-describedby")).toBe("needs-media-p9")
  })

  test("approve all says what it leaves out: posts with no picture and posts not loaded yet", async () => {
    const noPicture = waitingPost("p2", {
      media: [],
      targets: [
        {
          contentType: "image",
          destination: { id: "d1", name: "Cafe Muối" },
          media: [],
          provider: "instagram",
        },
      ],
    })
    serve(page([waitingPost("p1"), noPicture], "more"))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("Approve the 1 shown post still in time")
    expect(text()).toContain("1 post has no picture and is not included.")
    expect(text()).toContain("Only the posts shown are included")
  })

  test("a chunk that fails is reported as not sent, not as another error", async () => {
    const many = Array.from({ length: 51 }, (_, index) =>
      waitingPost(`q${index}`),
    )
    serve(page(many))
    h.approveMany
      .mockResolvedValueOnce({
        results: many.slice(0, 50).map((post) => ({ id: post.id, ok: true })),
      })
      .mockRejectedValueOnce(new Error("network"))
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    await press(buttonNamed(APPROVE_51))
    const dialog = document.querySelector('[role="dialog"]')
    await press(
      Array.from(dialog?.querySelectorAll("button") ?? []).find(
        (b) => b.textContent === "Approve",
      ) as Element,
    )

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Approved 50 of 51",
    )
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Not sent",
    )
    expect(
      document.querySelector('[role="dialog"]')?.textContent,
    ).not.toContain("Could not approve")
  })

  test("a series' next post is shown in the series' own time zone", async () => {
    h.listSeries.mockResolvedValue(
      page([
        {
          destinationIds: ["d1"],
          id: "s1",
          nextRunAt: new Date("2026-12-09T02:00:00Z"),
          schedule: { kind: "daily", time: "11:00" },
          state: "active",
          timezone: "Asia/Tokyo",
          topic: "Coffee tips",
        },
      ]),
    )
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )

    // 02:00 UTC is 11:00 in Tokyo.
    expect(text()).toContain("11:00 AM")
  })

  test("a refused series with a code the page knows is said in the page's words, not the server's", async () => {
    h.createSeries.mockRejectedValue(
      new ORPCError("aiRateLimited", {
        message: "Server English text",
        status: 429,
      }),
    )
    await render(
      <AiSeriesView readOnly={false} timezone="UTC" workspaceId={W} />,
    )
    await press(buttonNamed(PAGE_BUTTON))
    await type(
      document.querySelector<HTMLInputElement>(
        "#ai-series-topic",
      ) as HTMLInputElement,
      "Coffee tips",
    )

    await press(buttonNamed("Turn this schedule on"))

    expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(
      "Server English text",
    )
  })

  test("the intro counts only the posts still in time, not the ones past their time", async () => {
    serve(
      page([waitingPost("p1"), waitingPost("p2")]),
      page([waitingPost("p9", { approvalState: "expired" })]),
    )
    await render(<PendingApprovalList readOnly={false} workspaceId={W} />)

    expect(text()).toContain("AI has written 2 posts ahead")
    expect(text()).not.toContain("3 posts")
    expect(text()).toContain("Past its time")
  })
})
