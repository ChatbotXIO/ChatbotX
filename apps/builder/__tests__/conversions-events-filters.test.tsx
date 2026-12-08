// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  params: { value: {} as Record<string, string | string[] | null> },
  setParam: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("nuqs", () => ({
  parseAsArrayOf: () => ({}),
  parseAsString: { withDefault: (value: string) => ({ defaultValue: value }) },
  parseAsStringEnum: () => ({
    withDefault: (value: string) => ({ defaultValue: value }),
  }),
  useQueryState: (name: string, parser?: { defaultValue?: string }) => [
    mocks.params.value[name] ?? parser?.defaultValue ?? null,
    (value: string | string[] | null) => mocks.setParam(name, value),
  ],
}))
vi.mock(
  "@/features/conversions/components/overview-destination-filter",
  () => ({
    OverviewDestinationFilter: ({
      value,
      onChange,
    }: {
      value: string[]
      onChange: (next: string[]) => void
    }) => (
      <button
        data-testid="destination-filter"
        onClick={() => onChange(["meta:messenger:2"])}
        type="button"
      >
        {value.join(",")}
      </button>
    ),
  }),
)
vi.mock("@chatbotx.io/ui/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-testid="sheet">{children}</div> : null,
  SheetContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))

const { useEventFilters } = await import(
  "@/features/conversions/hooks/use-event-filters"
)
const { EventsFilters } = await import(
  "@/features/conversions/components/events-filters"
)

type FilterState = ReturnType<typeof useEventFilters>

describe("useEventFilters: the page URL holds the filters", () => {
  let container: HTMLDivElement
  let root: Root
  let state: FilterState

  const Harness = () => {
    state = useEventFilters()
    return null
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.params.value = {}
    mocks.setParam.mockClear()
    act(() => {
      root.render(<Harness />)
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("with an empty URL nothing narrows the list and the period is 30 days", () => {
    expect(state.filters).toMatchObject({ range: 30 })
    expect(state.activeCount).toBe(0)
  })

  test("each setter writes its own URL parameter; the period is a number of days", () => {
    state.set.platform("google")
    state.set.destinations(["meta:messenger:1", "meta:whatsapp:2"])
    state.set.source("import")
    state.set.kind("custom")
    state.set.status("processing")
    state.set.importId("77")
    state.set.ruleId("88")
    state.set.range(90)

    expect(mocks.setParam.mock.calls).toEqual([
      ["platform", "google"],
      ["destination", ["meta:messenger:1", "meta:whatsapp:2"]],
      ["source", "import"],
      ["kind", "custom"],
      ["status", "processing"],
      ["importId", "77"],
      ["ruleId", "88"],
      ["range", "90"],
    ])
  })

  test("emptying the destinations clears the parameter instead of leaving ?destination=", () => {
    state.set.destinations([])

    expect(mocks.setParam.mock.calls).toEqual([["destination", null]])
  })

  test("an emptied search clears its parameter instead of leaving ?q=", () => {
    state.set.q("")
    state.set.q("Lan")

    expect(mocks.setParam.mock.calls).toEqual([
      ["q", null],
      ["q", "Lan"],
    ])
  })

  test("the filters in the URL are read back and counted, without counting the period", () => {
    mocks.params.value = {
      platform: "meta",
      destination: ["meta:messenger:1", "meta:whatsapp:2"],
      status: "failed",
      importId: "77",
      range: "7",
    }
    act(() => {
      root.render(<Harness />)
    })

    expect(state.filters).toMatchObject({
      platform: "meta",
      destinations: ["meta:messenger:1", "meta:whatsapp:2"],
      status: "failed",
      importId: "77",
      range: 7,
    })
    expect(state.activeCount).toBe(4)
  })

  test("Clear removes every filter but keeps the period", () => {
    state.clear()

    expect(mocks.setParam.mock.calls.map(([name]) => name).sort()).toEqual([
      "destination",
      "importId",
      "kind",
      "platform",
      "q",
      "ruleId",
      "source",
      "status",
    ])
    expect(mocks.setParam.mock.calls.every(([, value]) => value === null)).toBe(
      true,
    )
  })
})

describe("EventsFilters", () => {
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

  const set = {
    platform: vi.fn(),
    destinations: vi.fn(),
    source: vi.fn(),
    kind: vi.fn(),
    status: vi.fn(),
    range: vi.fn(),
    q: vi.fn(),
    importId: vi.fn(),
    ruleId: vi.fn(),
  }
  const render = (activeCount: number, filters = {}) => {
    const clear = vi.fn()
    act(() => {
      root.render(
        <EventsFilters
          activeCount={activeCount}
          clear={clear}
          filters={{ range: 30, ...filters }}
          set={set}
        />,
      )
    })
    return clear
  }
  const pick = (trigger: Element | null, optionText: string) => {
    act(() => {
      ;(trigger as HTMLElement | null)?.click()
    })
    const option = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ).find((candidate) => candidate.textContent === optionText)
    act(() => {
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        option?.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true }),
        )
      }
    })
  }
  const trigger = (label: string) =>
    container.querySelector(`[aria-label="${label}"]`)

  test("status, source, event, platform and the period are dropdowns that write the filter", () => {
    render(0)

    pick(
      trigger("conversions.events.columns.status"),
      "conversions.events.status.failed",
    )
    pick(trigger("conversions.events.columns.source"), "actions.import")
    pick(
      trigger("conversions.events.columns.event"),
      "metaConversions.fields.eventType.purchase",
    )
    pick(
      trigger("conversions.overview.filters.platform"),
      "conversions.kind.google",
    )
    pick(
      trigger("conversions.overview.filters.range"),
      'conversions.overview.filters.days:{"count":7}',
    )

    expect(set.status).toHaveBeenCalledWith("failed")
    expect(set.source).toHaveBeenCalledWith("import")
    expect(set.kind).toHaveBeenCalledWith("purchase")
    expect(set.platform).toHaveBeenCalledWith("google")
    expect(set.range).toHaveBeenCalledWith(7)
  })

  test("choosing All clears that filter", () => {
    render(1, { status: "failed" })

    pick(
      trigger("conversions.events.columns.status"),
      "conversions.events.filters.statusAll",
    )

    expect(set.status).toHaveBeenCalledWith(null)
  })

  test("several destinations can be chosen; one from a link is held by its key", () => {
    render(1, { destinations: ["meta:messenger:1"] })

    const filter = container.querySelector('[data-testid="destination-filter"]')
    expect(filter?.textContent).toBe("meta:messenger:1")
    act(() => {
      ;(filter as HTMLElement).click()
    })
    expect(set.destinations).toHaveBeenCalledWith(["meta:messenger:2"])
  })

  test("two destinations are both kept", () => {
    render(1, { destinations: ["meta:messenger:1", "meta:whatsapp:2"] })

    const filter = container.querySelector('[data-testid="destination-filter"]')
    expect(filter?.textContent).toBe("meta:messenger:1,meta:whatsapp:2")
  })

  test("the status filter offers Google's processing state and the event filter the free-named ones", () => {
    render(0)

    pick(
      trigger("conversions.events.columns.status"),
      "conversions.events.googleStatus.processing",
    )
    pick(
      trigger("conversions.events.columns.event"),
      "conversions.event.custom",
    )

    expect(set.status).toHaveBeenCalledWith("processing")
    expect(set.kind).toHaveBeenCalledWith("custom")
  })

  test("a link that narrows the list to one import or rule shows a chip that removes it", () => {
    render(2, { importId: "77", ruleId: "88" })

    const chips = Array.from(container.querySelectorAll("button")).filter(
      (button) =>
        button
          .getAttribute("aria-label")
          ?.startsWith("conversions.events.filters.removeChip"),
    )
    expect(chips).toHaveLength(2)
    act(() => {
      chips[0]?.click()
      chips[1]?.click()
    })
    expect(set.importId).toHaveBeenCalledWith(null)
    expect(set.ruleId).toHaveBeenCalledWith(null)
  })

  test("the search box follows the URL when the filters are cleared elsewhere", () => {
    render(1, { q: "Lan" })
    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe(
      "Lan",
    )

    render(0, {})

    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("")
  })

  test("typing reports the search as it is typed", () => {
    render(0)

    const input = container.querySelector<HTMLInputElement>("input")
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setValue?.call(input, "Lan")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })

    expect(set.q).toHaveBeenCalledWith("Lan")
  })

  test("the phone sheet button carries the number of active filters and opens the filters", () => {
    render(3)

    const open = Array.from(container.querySelectorAll("button")).find(
      (candidate) =>
        candidate.textContent?.includes("conversions.events.filters.title"),
    )
    expect(open?.textContent).toContain("3")
    expect(container.querySelector('[data-testid="sheet"]')).toBeNull()
    act(() => {
      open?.click()
    })
    expect(container.querySelector('[data-testid="sheet"]')).not.toBeNull()
  })

  test("Clear filters shows only while a filter is active and clears them", () => {
    const clear = render(2)

    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) =>
        candidate.textContent === "conversions.destinations.clearFilters",
    )
    act(() => {
      button?.click()
    })
    expect(clear).toHaveBeenCalledTimes(1)

    render(0)
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (candidate) =>
          candidate.textContent === "conversions.destinations.clearFilters",
      ),
    ).toBe(false)
  })
})
