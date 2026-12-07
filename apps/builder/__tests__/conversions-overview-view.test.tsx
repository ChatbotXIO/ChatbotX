// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type OverviewQuery = {
  isPending: boolean
  isError: boolean
  data: unknown
  refetch: () => void
}

const mocks = vi.hoisted(() => ({
  overview: undefined as unknown as OverviewQuery,
  inputs: [] as Record<string, unknown>[],
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionsOverview: (input: Record<string, unknown>) => {
    mocks.inputs.push(input)
    return mocks.overview
  },
}))
vi.mock("@/features/conversions/components/overview-sections", () => ({
  StatusStrip: () => <div data-testid="strip" />,
  NeedsAttention: () => <div data-testid="attention" />,
  WorthConnecting: () => <div data-testid="worth" />,
}))
vi.mock(
  "@/features/conversions/components/overview-destination-filter",
  () => ({
    OverviewDestinationFilter: () => null,
  }),
)
vi.mock("@/features/conversions/components/overview-results", () => ({
  ResultsSkeleton: () => <div data-testid="results-skeleton" />,
  ResultsCards: ({
    eventLinks,
  }: {
    eventLinks: { all: string; failed: string }
  }) => (
    <div data-testid="results">
      <a href={eventLinks.all}>all</a>
      <a href={eventLinks.failed}>failed</a>
    </div>
  ),
  DailyChart: () => null,
  ResultsTables: () => null,
}))

const { OverviewView, ConversionsStatsView } = await import(
  "@/features/conversions/components/overview-view"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const fullAccess = makeConversionsAccess({ isSuperAdmin: true })

const withAccess = (access = fullAccess) => (
  <ConversionsAccessProvider access={access}>
    <OverviewView />
  </ConversionsAccessProvider>
)

const overviewData = (
  destinationStatus: Record<string, number> | null,
  connectedDestinations: number | null,
  sources: { part: string; status: "ok" | "error" }[] = [],
) => ({ destinationStatus, connectedDestinations, sources, series: [] })

const query = (partial: Partial<OverviewQuery>): OverviewQuery => ({
  isPending: false,
  isError: false,
  data: undefined,
  refetch: vi.fn(),
  ...partial,
})

describe("Overview view: each card loads on its own", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const present = (id: string) =>
    container.querySelector(`[data-testid="${id}"]`) !== null
  const render = (overview: OverviewQuery) => {
    mocks.overview = overview
    act(() => {
      root.render(withAccess())
    })
  }

  test("while the overview loads, its cards show skeletons and the destination lists still render", () => {
    render(query({ isPending: true }))

    expect(present("results-skeleton")).toBe(true)
    expect(present("attention")).toBe(true)
    expect(present("worth")).toBe(true)
    expect(present("results")).toBe(false)
  })

  test("a failed overview errors its own cards without blanking the destination lists", () => {
    const refetch = vi.fn()
    render(query({ isError: true, refetch }))

    const alerts = container.querySelectorAll('[role="alert"]')
    expect(alerts).toHaveLength(2)
    act(() => {
      ;(alerts[0]?.querySelector("button") as HTMLButtonElement).click()
    })
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(present("attention")).toBe(true)
    expect(present("worth")).toBe(true)
  })

  test("figures that loaded stay when only the destination counts failed", () => {
    render(query({ data: overviewData(null, null) }))

    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
    expect(present("strip")).toBe(false)
    expect(present("results")).toBe(true)
  })

  test("leaves the results out, never shows them as zero, when an aggregate source failed", () => {
    render(
      query({
        data: overviewData({ ready: 1 }, 1, [
          { part: "history", status: "error" },
        ]),
      }),
    )

    expect(container.querySelector('[data-testid="results"]')).toBeNull()
    expect(container.textContent).toContain(
      "conversions.overview.results.partial",
    )
  })

  test("Results are left out only when no destination is connected", () => {
    render(query({ data: overviewData({ notConnected: 3 }, 0) }))
    expect(present("strip")).toBe(true)
    expect(present("results")).toBe(false)

    render(query({ data: overviewData({ ready: 1, notConnected: 3 }, 1) }))
    expect(present("results")).toBe(true)
  })

  test("a workspace whose only destination failed its first connect gets the intro, not zero-filled Results", () => {
    render(query({ data: overviewData({ needsAttention: 1 }, 0) }))

    expect(present("strip")).toBe(true)
    expect(present("results")).toBe(false)
    expect(container.textContent).toContain("conversions.overview.empty.title")
  })

  test("a destination that needs attention but holds a connection keeps Results", () => {
    render(query({ data: overviewData({ needsAttention: 1 }, 1) }))

    expect(present("results")).toBe(true)
    expect(container.textContent).not.toContain(
      "conversions.overview.empty.title",
    )
  })
})

describe("Overview view in the Analytics dashboard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("reuses the Overview results with nothing but its filters above them, without the Conversions access provider", () => {
    mocks.overview = query({ data: overviewData({ ready: 1 }, 1) })

    act(() => {
      root.render(<ConversionsStatsView />)
    })

    expect(container.querySelector('[data-testid="results"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="attention"]')).toBeNull()
    // The section select names it: no title, no Manage link, no Results heading.
    expect(container.querySelector("h1, h2")).toBeNull()
    expect(
      container.querySelector('a[href="/space/ws-1/conversions"]'),
    ).toBeNull()
  })

  test("shows only the results skeleton while loading, never the empty state", () => {
    mocks.overview = query({ isPending: true })

    act(() => {
      root.render(<ConversionsStatsView />)
    })

    expect(
      container.querySelector('[data-testid="results-skeleton"]'),
    ).not.toBeNull()
    expect(container.textContent).not.toContain(
      "conversions.overview.empty.title",
    )
  })
})

describe("Overview view: range and platform are selects", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.inputs = []
    mocks.overview = query({ data: overviewData({ ready: 1 }, 1) })
    act(() => {
      root.render(withAccess())
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("both are labelled dropdowns, not rows of buttons", () => {
    const triggers = Array.from(container.querySelectorAll("button")).filter(
      (button) => button.getAttribute("role") === "combobox",
    )

    expect(
      triggers.map((trigger) => trigger.getAttribute("aria-label")),
    ).toEqual([
      "conversions.overview.filters.range",
      "conversions.overview.filters.platform",
    ])
    expect(triggers[0]?.textContent).toBe("conversions.overview.filters.days")
    expect(triggers[1]?.textContent).toBe(
      "conversions.overview.filters.platformAll",
    )
  })

  test("the range is sent as a day count for the server to resolve in the workspace time zone", () => {
    const last = mocks.inputs.at(-1)

    expect(last).toMatchObject({ rangeDays: 30 })
    expect(last).not.toHaveProperty("from")
    expect(last).not.toHaveProperty("to")
  })

  test("choosing another range asks for that many days", () => {
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="conversions.overview.filters.range"]',
    )
    act(() => {
      trigger?.click()
    })
    const options = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    )
    expect(options).toHaveLength(3)
    act(() => {
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        options[0]?.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true }),
        )
      }
    })

    expect(mocks.inputs.at(-1)).toMatchObject({ rangeDays: 7 })
  })
})

describe("Overview view: Events deep links", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.overview = query({ data: overviewData({ ready: 1 }, 1) })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = () =>
    act(() => {
      root.render(withAccess())
    })

  test("the result cards link to Events on this view's period, and failed events only", () => {
    render()

    const hrefs = Array.from(container.querySelectorAll("a")).map((link) =>
      link.getAttribute("href"),
    )
    expect(hrefs).toContain("/space/ws-1/conversions/events?range=30")
    expect(hrefs).toContain(
      "/space/ws-1/conversions/events?range=30&status=failed",
    )
  })
})
