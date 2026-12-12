import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { InboxUrlFilters } from "../src/features/conversations/lib/conversation-filter-url"

// The browser's timezone is the one thing the popover reads from the machine.
vi.mock(
  "../src/features/conversations/lib/date-range-presets",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../src/features/conversations/lib/date-range-presets")
    >()),
    browserTimeZone: () => "Asia/Ho_Chi_Minh",
  }),
)

const { DateFilter } = await import(
  "../src/features/conversations/components/filters/date-filter"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  // Thursday 10 December 2026, 03:00 in Ho Chi Minh City.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-09T20:00:00Z"))
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  vi.useRealTimers()
})

const click = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

const button = (name: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll("button")).find(
    (candidate) =>
      candidate.textContent === name ||
      candidate.getAttribute("aria-label") === name,
  )

const day = (year: number, month: number, date: number) =>
  document.querySelector<HTMLButtonElement>(
    `button[data-day="${new Date(year, month - 1, date).toLocaleDateString()}"]`,
  )

const renderFilter = (filters: InboxUrlFilters = {}, open = true) => {
  const onChange = vi.fn()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <DateFilter filters={filters} onChange={onChange} />
      </NextIntlClientProvider>,
    ),
  )
  if (open) {
    click(button("Date"))
  }
  return onChange
}

const hasText = (text: string): boolean =>
  document.body.textContent?.includes(text) ?? false

describe("the date popover", () => {
  test("Updated is the date a fresh draft reads, and Created stays available", () => {
    renderFilter()
    expect(button("Updated")?.getAttribute("aria-pressed")).toBe("true")
    expect(button("Created")?.getAttribute("aria-pressed")).toBe("false")
  })

  test("a preset only fills the draft: nothing is applied until Filter", () => {
    const onChange = renderFilter()
    click(button("Last 7 days"))
    expect(onChange).not.toHaveBeenCalled()
    expect(button("Last 7 days")?.getAttribute("aria-pressed")).toBe("true")

    click(button("Filter"))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      dateField: "updated",
      from: "2026-12-04T00:00:00+07:00",
      to: "2026-12-11T00:00:00+07:00",
      hourFrom: undefined,
      hourTo: undefined,
      timezone: undefined,
    })
  })

  test("two clicks on the calendar pick a range, in either order, and keep the other filters", () => {
    const onChange = renderFilter({ unread: true })
    click(day(2026, 12, 9))
    click(day(2026, 12, 3))
    click(button("Created"))
    click(button("Filter"))
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        unread: true,
        dateField: "created",
        from: "2026-12-03T00:00:00+07:00",
        to: "2026-12-10T00:00:00+07:00",
      }),
    )
  })

  test("one day picked twice is one whole day", () => {
    const onChange = renderFilter()
    click(day(2026, 12, 5))
    click(day(2026, 12, 5))
    click(button("Filter"))
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "2026-12-05T00:00:00+07:00",
        to: "2026-12-06T00:00:00+07:00",
      }),
    )
  })

  test("Filter is off until a range is picked", () => {
    renderFilter()
    expect(button("Filter")?.disabled).toBe(true)
    click(button("Today"))
    expect(button("Filter")?.disabled).toBe(false)
  })

  test("the hour window is set on the thumbs and sent with the timezone; the slider waits for a range", () => {
    const onChange = renderFilter()
    const start = document.querySelector<HTMLInputElement>(
      'input[aria-label="Start hour"]',
    )
    expect(start?.disabled).toBe(true)
    click(button("Today"))
    expect(start?.disabled).toBe(false)

    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(start, "9")
      start?.dispatchEvent(new Event("input", { bubbles: true }))
      start?.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(hasText("09:00 – 24:00")).toBe(true)
    click(button("Filter"))
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "2026-12-10T00:00:00+07:00",
        hourFrom: 9,
        hourTo: 24,
        timezone: "Asia/Ho_Chi_Minh",
      }),
    )
  })

  test("an applied range with an hour window opens as the draft and is applied with the timezone", () => {
    const applied: InboxUrlFilters = {
      dateField: "created",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-04T00:00:00+07:00",
      hourFrom: 9,
      hourTo: 17,
      timezone: "Asia/Ho_Chi_Minh",
    }
    const onChange = renderFilter(applied)
    expect(hasText("09:00 – 17:00")).toBe(true)
    expect(button("Created")?.getAttribute("aria-pressed")).toBe("true")
    click(button("Filter"))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining(applied))
  })

  test("closing without Filter drops the draft, and the popover reopens on what is applied", () => {
    const applied: InboxUrlFilters = {
      dateField: "created",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-04T00:00:00+07:00",
    }
    const onChange = renderFilter(applied)
    click(button("Last 30 days"))
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })
    click(button("Date"))
    expect(onChange).not.toHaveBeenCalled()
    expect(button("Last 30 days")?.getAttribute("aria-pressed")).toBe("false")
  })

  test("clearing the draft and pressing Filter removes the date filter and keeps the rest", () => {
    const onChange = renderFilter({
      kind: "comment",
      dateField: "updated",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-04T00:00:00+07:00",
      hourFrom: 9,
      hourTo: 17,
      timezone: "Asia/Ho_Chi_Minh",
    })
    click(button("Clear"))
    expect(button("Filter")?.disabled).toBe(false)
    click(button("Filter"))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      kind: "comment",
      dateField: undefined,
      from: undefined,
      to: undefined,
      hourFrom: undefined,
      hourTo: undefined,
      timezone: undefined,
    })
  })

  test("an Updated range over 92 days is explained and cannot be applied", () => {
    const onChange = renderFilter({
      dateField: "updated",
      from: "2026-06-01T00:00:00+07:00",
      to: "2026-12-01T00:00:00+07:00",
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Updated dates can span at most 92 days. Pick a shorter range.",
    )
    expect(button("Filter")?.disabled).toBe(true)
    click(button("Created"))
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(button("Filter")?.disabled).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  test("an hour window over 92 days is explained and cannot be applied", () => {
    renderFilter({
      dateField: "created",
      from: "2026-06-01T00:00:00+07:00",
      to: "2026-12-01T00:00:00+07:00",
      hourFrom: 9,
      hourTo: 17,
      timezone: "Asia/Ho_Chi_Minh",
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "With an hour window the range can span at most 92 days. Pick a shorter range.",
    )
    expect(button("Filter")?.disabled).toBe(true)
  })

  test("92 calendar days over a clock change that adds an hour are explained as that, not as more days", () => {
    renderFilter({
      dateField: "updated",
      from: "2026-09-01T00:00:00-04:00",
      to: "2026-12-02T00:00:00-05:00",
      hourFrom: 9,
      hourTo: 17,
      timezone: "America/New_York",
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "A clock change adds an hour, so this range is just over 92 days. Pick one day less.",
    )
    expect(button("Filter")?.disabled).toBe(true)
  })

  test("an applied window from another timezone is shown in that zone until the viewer edits it", () => {
    const applied: InboxUrlFilters = {
      dateField: "created",
      from: "2026-12-01T00:00:00-05:00",
      to: "2026-12-04T00:00:00-05:00",
      hourFrom: 9,
      hourTo: 17,
      timezone: "America/New_York",
    }
    const onChange = renderFilter(applied)
    expect(hasText("Dec 1, 2026 – Dec 3, 2026")).toBe(true)
    expect(hasText("America/New_York, the timezone of this link")).toBe(true)

    click(button("Filter"))
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining(applied))

    click(button("Date"))
    click(button("Today"))
    expect(hasText("Hours are read in your timezone (Asia/Ho_Chi_Minh)")).toBe(
      true,
    )
    click(button("Filter"))
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ timezone: "Asia/Ho_Chi_Minh" }),
    )
  })

  test("the toolbar icon is pressed while a date filter is applied", () => {
    renderFilter({ dateField: "created", from: "a", to: "b" }, false)
    expect(button("Date")?.getAttribute("aria-pressed")).toBe("true")
  })
})
