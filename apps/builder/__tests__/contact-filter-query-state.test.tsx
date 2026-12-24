// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ContactFilterCriteria } from "@/features/contact-filter/schema"

const { mockRouterReplace } = vi.hoisted(() => ({
  mockRouterReplace: vi.fn(),
}))

let searchParams = new URLSearchParams()

vi.mock("next/navigation", () => ({
  usePathname: () => "/space/workspace-1/contacts",
  useRouter: () => ({ replace: mockRouterReplace }),
  useSearchParams: () => searchParams,
}))

const { useContactFilterQueryState } = await import(
  "@/features/contact-filter/components/use-contact-filter-query-state"
)

const validFilter: ContactFilterCriteria = {
  operator: "and",
  conditions: [
    {
      field: "inbox",
      operator: "eq",
      value: ["inbox-1"],
    },
  ],
}

function FilterProbe({ onRender }: { onRender: (count: number) => void }) {
  const { filter, invalidQueryFilter, isActive, removeInvalidQueryFilter } =
    useContactFilterQueryState()
  onRender(filter.conditions.length)
  return (
    <>
      <output>{filter.conditions.length}</output>
      <span data-active={isActive} data-invalid={invalidQueryFilter} />
      <button onClick={removeInvalidQueryFilter} type="button" />
    </>
  )
}

describe("useContactFilterQueryState", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mockRouterReplace.mockReset()
    searchParams = new URLSearchParams()
    window.history.replaceState(
      { existing: true },
      "",
      "/space/workspace-1/contacts#contacts",
    )
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  test("consumes a valid URL filter and removes only that parameter without navigation", async () => {
    const filterJson = JSON.stringify(validFilter)
    searchParams = new URLSearchParams({
      contactFilter: filterJson,
      keyword: "Ada",
    })
    window.history.replaceState(
      { existing: true },
      "",
      `/space/workspace-1/contacts?${searchParams.toString()}#contacts`,
    )

    await act(async () => {
      root.render(<FilterProbe onRender={() => undefined} />)
      await Promise.resolve()
    })

    expect(container.textContent).toBe("1")
    expect(window.location.href).toContain("?keyword=Ada#contacts")
    expect(window.history.state).toEqual({ existing: true })
    expect(mockRouterReplace).not.toHaveBeenCalled()
  })

  test("keeps an unreadable URL filter as an invalid filter, never as no filter", async () => {
    // A Google key without `~`: the server would match nobody, so the list must not show everyone.
    const filterJson = JSON.stringify({
      operator: "and",
      conditions: [
        {
          field: "clickedAd",
          operator: "in",
          adClick: {
            network: "google",
            adKey: "700123",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
          },
        },
      ],
    })
    searchParams = new URLSearchParams({ contactFilter: filterJson })
    window.history.replaceState(
      { existing: true },
      "",
      `/space/workspace-1/contacts?${searchParams.toString()}#contacts`,
    )

    await act(async () => {
      root.render(<FilterProbe onRender={() => undefined} />)
      await Promise.resolve()
    })

    const flags = container.querySelector("span")
    expect(container.querySelector("output")?.textContent).toBe("0")
    expect(flags?.dataset.invalid).toBe("true")
    expect(flags?.dataset.active).toBe("true")
    expect(window.location.href).not.toContain("contactFilter")
    expect(mockRouterReplace).not.toHaveBeenCalled()

    await act(async () => container.querySelector("button")?.click())
    expect(flags?.dataset.invalid).toBe("false")
    expect(flags?.dataset.active).toBe("false")
  })

  test("treats a non-JSON URL filter the same way", async () => {
    searchParams = new URLSearchParams({ contactFilter: "{invalid" })

    await act(async () => {
      root.render(<FilterProbe onRender={() => undefined} />)
      await Promise.resolve()
    })

    expect(container.querySelector("span")?.dataset.invalid).toBe("true")
  })
})
