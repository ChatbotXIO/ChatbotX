import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { BroadcastStatusPanel } from "@/features/broadcasts/components/broadcast-status-panel"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const setQuery = vi.fn()
let currentStatus: string | null = null
let currentKind: string | null = null
vi.mock("nuqs", () => ({
  parseAsInteger: { withDefault: () => ({}) },
  parseAsString: {},
  parseAsStringEnum: () => ({ withDefault: () => ({}) }),
  useQueryStates: () => [
    { status: currentStatus, kind: currentKind, page: 1 },
    setQuery,
  ],
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderPanel(ui: React.ReactElement) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(ui)
  })
  return container
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  container?.remove()
  container = null
  root = null
  setQuery.mockReset()
  currentStatus = null
  currentKind = null
})

describe("BroadcastStatusPanel", () => {
  test("renders All, the six design filters and Repeating in order", () => {
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    const labels = Array.from(el.querySelectorAll("aside button")).map((b) =>
      b.textContent?.trim(),
    )
    expect(labels).toEqual([
      "broadcasts.filters.all",
      "broadcasts.status.draft",
      "broadcasts.status.scheduled",
      "broadcasts.status.sending",
      "broadcasts.status.sent",
      "broadcasts.status.failed",
      "broadcasts.status.cancelled",
      "broadcasts.status.recurring",
    ])
  })

  test("Repeating filters by kind, not by status, and is the only active item then", () => {
    currentKind = "repeating"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    expect(
      el.querySelectorAll('aside button[aria-pressed="true"]'),
    ).toHaveLength(1)
    expect(
      el
        .querySelector('aside button[aria-pressed="true"]')
        ?.textContent?.trim(),
    ).toBe("broadcasts.status.recurring")

    const draft = Array.from(el.querySelectorAll("aside button")).find(
      (b) => b.textContent?.trim() === "broadcasts.status.draft",
    ) as HTMLButtonElement
    act(() => {
      draft.click()
    })
    expect(setQuery).toHaveBeenCalledWith({
      status: "draft",
      kind: null,
      page: 1,
    })
  })

  test("clicking Repeating clears the status filter", () => {
    currentStatus = "failed"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    const repeating = Array.from(el.querySelectorAll("aside button")).find(
      (b) => b.textContent?.trim() === "broadcasts.status.recurring",
    ) as HTMLButtonElement
    act(() => {
      repeating.click()
    })
    expect(setQuery).toHaveBeenCalledWith({
      status: null,
      kind: "repeating",
      page: 1,
    })
  })

  test("marks the active filter and resets the page on click", () => {
    currentStatus = "failed"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    expect(
      el
        .querySelector('aside button[aria-pressed="true"]')
        ?.textContent?.trim(),
    ).toBe("broadcasts.status.failed")

    const draft = Array.from(el.querySelectorAll("aside button")).find(
      (b) => b.textContent?.trim() === "broadcasts.status.draft",
    ) as HTMLButtonElement
    act(() => {
      draft.click()
    })
    expect(setQuery).toHaveBeenCalledWith({
      status: "draft",
      kind: null,
      page: 1,
    })
  })

  test("shows a rail of named dots when closed, and keeps the row", () => {
    currentStatus = "failed"
    const el = renderPanel(
      <BroadcastStatusPanel navId="filters" open={false} />,
    )
    const rail = Array.from(el.querySelectorAll("aside button"))

    expect(rail).toHaveLength(8)
    for (const button of rail) {
      expect(button.querySelector("span + span")?.classList).toContain(
        "sr-only",
      )
    }
    expect(
      el.querySelector('aside button[aria-pressed="true"]')?.textContent,
    ).toBe("broadcasts.status.failed")
    // Narrow screens keep their row, whatever the cookie says.
    expect(el.querySelectorAll(":scope > nav button")).toHaveLength(8)
  })

  test("does not re-query when the active filter is clicked", () => {
    currentStatus = "failed"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)

    const active = el.querySelector(
      'aside button[aria-pressed="true"]',
    ) as HTMLButtonElement
    act(() => {
      active.click()
    })
    expect(setQuery).not.toHaveBeenCalled()
  })
})

describe("BroadcastStatusPanel row below lg", () => {
  const row = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>(":scope > nav button"))
  const column = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>("aside button"))

  test("lists the same filters and marks the same one as the column", () => {
    currentStatus = "failed"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    const state = (buttons: HTMLButtonElement[]) =>
      buttons.map((b) => [b.textContent, b.getAttribute("aria-pressed")])

    expect(state(row(el))).toEqual(state(column(el)))
    expect(row(el)).toHaveLength(8)
  })

  test("filters and returns to the first page, and ignores the active one", () => {
    currentStatus = "failed"
    const el = renderPanel(<BroadcastStatusPanel navId="filters" open />)
    const button = (label: string) =>
      row(el).find((b) => b.textContent === label)

    act(() => button("broadcasts.status.failed")?.click())
    expect(setQuery).not.toHaveBeenCalled()

    act(() => button("broadcasts.status.recurring")?.click())
    expect(setQuery).toHaveBeenCalledWith({
      status: null,
      kind: "repeating",
      page: 1,
    })
  })
})
