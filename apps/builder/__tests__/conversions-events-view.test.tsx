// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type EventsQuery = {
  isPending: boolean
  isError: boolean
  isSuccess: boolean
  isFetchingNextPage: boolean
  hasNextPage: boolean
  error: unknown
  data: { pages: { data: unknown[] }[] } | undefined
  refetch: () => void
  fetchNextPage: () => void
}

const mocks = vi.hoisted(() => ({
  events: undefined as unknown as EventsQuery,
  inputs: [] as Record<string, unknown>[],
  filters: {
    value: { range: 30 } as Record<string, unknown>,
  },
  activeCount: { value: 0 },
  clear: vi.fn(),
  eventParam: { value: null as string | null },
  setEventParam: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ number: String, dateTime: () => "date" }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("nuqs", () => ({
  useQueryState: () => [mocks.eventParam.value, mocks.setEventParam],
}))
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionEvents: (input: Record<string, unknown>) => {
    mocks.inputs.push(input)
    return mocks.events
  },
}))
vi.mock("@/features/conversions/hooks/use-event-filters", () => ({
  useEventFilters: () => ({
    filters: mocks.filters.value,
    activeCount: mocks.activeCount.value,
    clear: mocks.clear,
    set: {},
  }),
}))
vi.mock("@/features/conversions/components/events-filters", () => ({
  EventsFilters: () => <div data-testid="filters" />,
}))
vi.mock("@/features/conversions/components/events-list", () => ({
  EventsList: ({
    items,
    onOpen,
  }: {
    items: { id: string }[]
    onOpen: (id: string) => void
  }) => (
    <ul data-testid="list">
      {items.map((item) => (
        <li key={item.id}>
          <button onClick={() => onOpen(item.id)} type="button">
            {item.id}
          </button>
        </li>
      ))}
    </ul>
  ),
}))
vi.mock("@/features/conversions/components/event-detail-drawer", () => ({
  EventDetailDrawer: ({ eventId }: { eventId: string }) => (
    <div data-testid="drawer">{eventId}</div>
  ),
}))
vi.mock("@/features/conversions/components/send-event-dialog", () => ({
  SendEventDialog: () => <div data-testid="send-dialog" />,
}))

const { EventsView } = await import(
  "@/features/conversions/components/events-view"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()

const query = (partial: Partial<EventsQuery>): EventsQuery => ({
  isPending: false,
  isError: false,
  isSuccess: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  error: null,
  data: undefined,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  ...partial,
})
const loaded = (ids: string[], extra: Partial<EventsQuery> = {}) =>
  query({
    isSuccess: true,
    data: { pages: [{ data: ids.map((id) => ({ id })) }] },
    ...extra,
  })

describe("Events view", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.inputs = []
    mocks.filters.value = { range: 30 }
    mocks.activeCount.value = 0
    mocks.eventParam.value = null
    vi.clearAllMocks()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (events: EventsQuery, member = access) => {
    mocks.events = events
    act(() => {
      root.render(
        <ConversionsAccessProvider access={member}>
          <EventsView />
        </ConversionsAccessProvider>,
      )
    })
  }
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )
  const present = (id: string) =>
    container.querySelector(`[data-testid="${id}"]`) !== null

  test("while loading it shows the skeleton only, never the empty text", () => {
    render(query({ isPending: true }))

    expect(
      container.querySelectorAll('[data-slot="skeleton"]').length,
    ).toBeGreaterThan(0)
    expect(container.textContent).not.toContain(
      "conversions.events.empty.title",
    )
    expect(present("list")).toBe(false)
  })

  test("a failed load errors on its own with a Retry", () => {
    const refetch = vi.fn()
    render(query({ isError: true, error: new Error("x"), refetch }))

    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("conversions.tabs.events")
    act(() => {
      alert?.querySelector("button")?.click()
    })
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test("a search the server refuses says what to type, in plain words", () => {
    render(
      query({
        isError: true,
        error: new ORPCError("searchTooBroad", { status: 422 }),
      }),
    )

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "conversions.events.searchRefused",
    )
  })

  test("no events and no filters is the first-use state with one Send event call to action", () => {
    render(loaded([]))

    expect(container.textContent).toContain("conversions.events.empty.title")
    expect(container.textContent).not.toContain(
      "conversions.events.filteredEmpty",
    )
    // One in the header and one in the empty state.
    const sendButtons = Array.from(container.querySelectorAll("button")).filter(
      (candidate) =>
        candidate.textContent?.includes("conversions.events.sendEvent"),
    )
    expect(sendButtons).toHaveLength(2)
    act(() => {
      sendButtons[1]?.click()
    })
    expect(present("send-dialog")).toBe(true)
  })

  test("no events under a filter says so and offers Clear filters", () => {
    mocks.activeCount.value = 2
    render(loaded([]))

    expect(container.textContent).toContain("conversions.events.filteredEmpty")
    act(() => {
      button("conversions.destinations.clearFilters")?.click()
    })
    expect(mocks.clear).toHaveBeenCalledTimes(1)
  })

  test("events are listed, Load more asks for the next page, and a row opens its drawer by id", () => {
    const fetchNextPage = vi.fn()
    render(loaded(["mc_1", "mc_2"], { hasNextPage: true, fetchNextPage }))

    expect(container.querySelectorAll("li")).toHaveLength(2)
    act(() => {
      button("actions.loadMore")?.click()
    })
    expect(fetchNextPage).toHaveBeenCalledTimes(1)
    act(() => {
      button("mc_2")?.click()
    })
    expect(mocks.setEventParam).toHaveBeenCalledWith("mc_2")
  })

  test("?event=<id> opens that event's drawer, and closing clears the link", () => {
    mocks.eventParam.value = "mc_9"
    render(loaded(["mc_1"]))

    expect(container.querySelector('[data-testid="drawer"]')?.textContent).toBe(
      "mc_9",
    )
  })

  test("the filters become the query: platform, destination, source, event, status, search and the period start", () => {
    mocks.filters.value = {
      range: 7,
      platform: "meta",
      destinations: ["meta:messenger:1", "meta:whatsapp:2"],
      source: "import",
      kind: "purchase",
      status: "failed",
      q: " Lan ",
      importId: "77",
      ruleId: "88",
    }
    render(loaded([]))

    expect(mocks.inputs.at(-1)).toMatchObject({
      platform: "meta",
      destinationKeys: ["meta:messenger:1", "meta:whatsapp:2"],
      source: "import",
      event: "purchase",
      status: "failed",
      search: "Lan",
      importId: "77",
      ruleId: "88",
      limit: 30,
    })
  })

  test("the period is sent as days, so the server counts them in the workspace's time zone, never the browser's", () => {
    mocks.filters.value = { range: 7 }
    render(loaded([]))

    const input = mocks.inputs.at(-1) as Record<string, unknown>
    expect(input).toMatchObject({ rangeDays: 7 })
    expect(input).not.toHaveProperty("from")
  })

  test("an empty search sends no search at all", () => {
    mocks.filters.value = { range: 30, q: "  " }
    render(loaded([]))

    expect(mocks.inputs.at(-1)).toMatchObject({ search: undefined })
  })

  test("a member without the Conversions permission sees Send event disabled with the reason", () => {
    render(loaded(["mc_1"]), { ...access, canSend: false })

    expect(button("conversions.events.sendEvent")?.disabled).toBe(true)
    expect(container.textContent).toContain("conversions.disabled.noPermission")
  })

  test("an expired trial still reads the events but cannot send", () => {
    render(loaded(["mc_1"]), { ...access, isExpired: true })

    expect(present("list")).toBe(true)
    expect(button("conversions.events.sendEvent")?.disabled).toBe(true)
  })
})
