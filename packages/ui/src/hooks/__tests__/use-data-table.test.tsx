import type { ColumnDef, Table } from "@tanstack/react-table"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { useDataTable } from "../use-data-table"

type Row = { email: string; name: string; createdAt: string }

const columns: ColumnDef<Row>[] = [
  { id: "email", enableColumnFilter: true, meta: { variant: "text" } },
  { id: "name", enableColumnFilter: true, meta: { variant: "text" } },
  { id: "createdAt", enableColumnFilter: true, meta: { variant: "dateRange" } },
]

const EMAIL = "sub@example.com"
const NAMES = ["Mary Jane Watson", "Nguyễn Văn Ánh"]

let table: Table<Row>

function Probe() {
  table = useDataTable<Row>({ columns, data: [], pageCount: 1 }).table
  return null
}

describe("useDataTable URL column filters", () => {
  let container: HTMLDivElement
  let root: Root
  let url: URLSearchParams

  const render = (searchParams: Record<string, string>) => {
    url = new URLSearchParams(searchParams)
    act(() => {
      root.render(
        <NuqsTestingAdapter
          hasMemory
          onUrlUpdate={(event) => {
            url = event.searchParams
          }}
          searchParams={searchParams}
        >
          <Probe />
        </NuqsTestingAdapter>,
      )
    })
  }

  const setFilter = (columnId: string, value: unknown) => {
    act(() => {
      table.getColumn(columnId)?.setFilterValue(value)
    })
  }

  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  const filterValue = (columnId: string) =>
    table.getColumn(columnId)?.getFilterValue()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
  })

  test.each(NAMES)("keeps an email and %s intact after load", (name) => {
    render({ email: EMAIL, name })

    expect(filterValue("email")).toBe(EMAIL)
    expect(filterValue("name")).toBe(name)
  })

  test.each(
    NAMES,
  )("changing another filter does not alter the email or %s", async (name) => {
    render({ email: EMAIL, name })

    setFilter("createdAt", ["1700000000000", "1700086400000"])
    await advance(1000)

    expect(url.get("email")).toBe(EMAIL)
    expect(url.get("name")).toBe(name)
    expect(url.get("createdAt")).toBe("1700000000000,1700086400000")
  })

  test("keeps an earlier clear when another filter changes within the debounce", async () => {
    render({ email: "old", name: "before" })

    setFilter("email", "")
    await advance(100)
    setFilter("name", "after")
    await advance(1000)

    expect(url.has("email")).toBe(false)
    expect(url.get("name")).toBe("after")
  })

  // A link to the same page changes the URL while the table stays mounted.
  test("keeps a filter set from outside when another filter changes", async () => {
    render({})
    render({ email: EMAIL })

    setFilter("name", "after")
    await advance(1000)

    expect(url.get("email")).toBe(EMAIL)
    expect(url.get("name")).toBe("after")
  })

  test("reads a dateRange as two endpoints", () => {
    render({ createdAt: "1700000000000,1700086400000" })

    expect(filterValue("createdAt")).toEqual(["1700000000000", "1700086400000"])
  })
})
