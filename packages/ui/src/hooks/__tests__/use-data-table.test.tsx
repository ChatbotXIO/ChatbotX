import type { ColumnDef, Table } from "@tanstack/react-table"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { useDataTable } from "../use-data-table"

type Row = {
  email: string
  name: string
  createdAt: string
  amount: number
}

const columns: ColumnDef<Row>[] = [
  { id: "email", enableColumnFilter: true, meta: { variant: "text" } },
  { id: "name", enableColumnFilter: true, meta: { variant: "text" } },
  { id: "createdAt", enableColumnFilter: true, meta: { variant: "dateRange" } },
  { id: "amount", enableColumnFilter: true, meta: { variant: "number" } },
]

const accessorColumns: ColumnDef<Row>[] = [
  {
    accessorKey: "email",
    enableColumnFilter: true,
    meta: { variant: "text" },
  },
  {
    accessorKey: "name",
    enableColumnFilter: true,
    meta: { variant: "text", filterKey: "q" },
  },
]

const EMAIL = "sub@example.com"
const NAMES = ["Mary Jane Watson", "Nguyễn Văn Ánh"]

let table: Table<Row>

// What the email filter input would have shown on each render.
let renderedEmails: unknown[] = []

function Probe({ columns }: { columns: ColumnDef<Row>[] }) {
  table = useDataTable<Row>({ columns, data: [], pageCount: 1 }).table
  renderedEmails.push(table.getColumn("email")?.getFilterValue())
  return null
}

describe("useDataTable URL column filters", () => {
  let container: HTMLDivElement
  let root: Root
  let url: URLSearchParams

  const render = (
    searchParams: Record<string, string>,
    probeColumns = columns,
  ) => {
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
          <Probe columns={probeColumns} />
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

  test.each([
    ["email", "email"],
    ["name", "q"],
  ])("writes and reads back the accessorKey-only column %s as ?%s=", async (columnId, urlKey) => {
    render({}, accessorColumns)

    setFilter(columnId, "jane")
    await advance(1000)

    expect(url.get(urlKey)).toBe("jane")

    render({ [urlKey]: "john" }, accessorColumns)

    expect(filterValue(columnId)).toBe("john")
  })

  test("keeps the sort on an accessorKey-only column after load", () => {
    const sorting = [{ id: "email", desc: true }]

    render({ sort: JSON.stringify(sorting) }, accessorColumns)

    expect(table.getState().sorting).toEqual(sorting)
  })

  test("follows a filter changed from outside", () => {
    render({ email: "old" })
    render({ email: "new" })

    expect(filterValue("email")).toBe("new")

    render({})

    expect(filterValue("email")).toBeUndefined()
  })

  test("does not overwrite a URL changed while a write is pending", async () => {
    render({ email: "old" })

    setFilter("email", "typed")
    setFilter("name", "draft")
    await advance(100)
    render({ email: "linked" })
    await advance(1000)

    expect(url.toString()).toBe("email=linked")
    expect(filterValue("email")).toBe("linked")
    expect(filterValue("name")).toBeUndefined()

    // The dropped draft must not ride along with the next write.
    setFilter("amount", "5")
    await advance(1000)

    expect(url.get("email")).toBe("linked")
    expect(url.has("name")).toBe(false)
  })

  test("does not revive a dropped draft when the URL returns", async () => {
    render({ email: "old" })

    setFilter("email", "typed")
    await advance(100)
    render({ email: "linked" })
    render({ email: "old" })
    await advance(1000)

    expect(filterValue("email")).toBe("old")
    expect(url.get("email")).toBe("old")
  })

  test("resets a filter that came from a link", async () => {
    render({})
    render({ email: EMAIL })

    act(() => {
      table.resetColumnFilters()
    })
    await advance(1000)

    expect(url.has("email")).toBe(false)
    expect(filterValue("email")).toBeUndefined()
  })

  test("does not flash the old value when the write completes", async () => {
    render({ email: "old" })
    renderedEmails = []

    setFilter("email", "typed")
    // Two acts, so the render between the debounce and the URL update is seen.
    await advance(300)
    await advance(700)

    expect(url.get("email")).toBe("typed")
    expect(renderedEmails.length).toBeGreaterThan(0)
    expect(new Set(renderedEmails)).toEqual(new Set(["typed"]))
  })

  test("does not cut a negative decimal", () => {
    render({ amount: "-1.5" })

    expect(filterValue("amount")).toBe("-1.5")
  })

  test("reads a range as two numbers", () => {
    const rangeColumns: ColumnDef<Row>[] = [
      { id: "amount", enableColumnFilter: true, meta: { variant: "range" } },
    ]

    render({ amount: "-1.5,2.5" }, rangeColumns)

    expect(filterValue("amount")).toEqual([-1.5, 2.5])
  })

  test.each(["a,b", ",100", " ,100", ""])("does not read %j as a range", (amount) => {
    const rangeColumns: ColumnDef<Row>[] = [
      { id: "amount", enableColumnFilter: true, meta: { variant: "range" } },
    ]

    render({ amount }, rangeColumns)

    for (const item of [filterValue("amount") ?? []].flat()) {
      expect(typeof item).toBe("string")
    }
  })

  test("reads and writes a multiSelect as a list", async () => {
    const options = ["a", "b", "c"].map((value) => ({ label: value, value }))
    const selectColumns: ColumnDef<Row>[] = [
      {
        id: "name",
        enableColumnFilter: true,
        meta: { variant: "multiSelect", options },
      },
    ]
    render({ name: "a,b" }, selectColumns)

    expect(filterValue("name")).toEqual(["a", "b"])

    setFilter("name", ["a", "b", "c"])
    await advance(1000)

    expect(url.get("name")).toBe("a,b,c")
  })

  test("derives the id of a nested accessorKey the way the table does", async () => {
    const nestedColumns: ColumnDef<Row>[] = [
      {
        accessorKey: "owner.email",
        enableColumnFilter: true,
        meta: { variant: "text" },
      },
    ]
    render({ owner_email: "old" }, nestedColumns)

    expect(filterValue("owner_email")).toBe("old")

    setFilter("owner_email", "new")
    await advance(1000)

    expect(url.get("owner_email")).toBe("new")
  })

  test("keeps the position of a dateRange end without a start", () => {
    render({ createdAt: ",1700086400000" })

    expect(filterValue("createdAt")).toEqual(["", "1700086400000"])
  })
})
