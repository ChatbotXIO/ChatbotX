import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ loadOverview: vi.fn() }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
vi.mock("next/navigation", () => ({ usePathname: () => "/templates" }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    messengerMessageTemplateAPIs: {
      listMessengerTemplateContentSetsOverviewInternalAPI: {
        queryOptions: (options: {
          input: unknown
          placeholderData?: unknown
        }) => ({
          queryKey: ["overview", JSON.stringify(options.input)],
          queryFn: () => mocks.loadOverview(options.input),
          placeholderData: options.placeholderData,
        }),
      },
    },
  },
}))
vi.mock(
  "@/features/integration-messenger/message-templates/content-sets-editor",
  () => ({
    ContentSetsEditor: ({ row }: { row: { name: string } }) => (
      <div data-testid="editor">{row.name}</div>
    ),
  }),
)

const { ContentSetsTab } = await import(
  "@/features/integration-messenger/message-templates/content-sets-tab"
)

const field = (key: string) => ({
  key,
  component: "body" as const,
  kind: "text" as const,
  required: true,
})
const coverageFor = (filled: number): "none" | "partial" | "full" => {
  if (filled === 0) {
    return "none"
  }
  return filled >= 4 ? "full" : "partial"
}
const row = (name: string, filled: number, fields = 2) => ({
  templateId: `id-${name}`,
  name,
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: `Body of ${name}` }],
  parameters: Array.from({ length: fields }, (_, index) =>
    field(`body.${index + 1}`),
  ),
  pageCount: 4,
  filledCount: filled,
  coverage: coverageFor(filled),
  setNames: filled > 0 ? ["Mặc định"] : [],
  hasMixedValues: filled === 2,
  hasOtherVersions: false,
})
const counts = { all: 3, none: 1, partial: 1, full: 1 }

let container: HTMLDivElement
let root: Root

const flush = async () => {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const render = async () => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <ContentSetsTab
          integrationMessenger={{ id: "im-1", workspaceId: "ws-1" }}
        />
      </QueryClientProvider>,
    )
  })
  await flush()
}

const openButton = (name: string) =>
  container.querySelector<HTMLButtonElement>(
    `button[aria-label*="fillAction"][aria-label*='"name":"${name}"']`,
  )
const buttonWith = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadOverview.mockResolvedValue({
    rows: [row("mau_01", 4), row("mau_02", 2), row("none", 0)],
    pageCount: 1,
    counts,
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("ContentSetsTab", () => {
  test("shows a skeleton while loading, never the empty text", async () => {
    mocks.loadOverview.mockReturnValue(new Promise(() => undefined))
    await render()

    expect(
      container.querySelector('[data-testid="content-set-skeleton"]'),
    ).not.toBeNull()
    expect(container.textContent).not.toContain("contentSets.empty")
  })

  test("a failed read shows the error with a retry", async () => {
    mocks.loadOverview.mockRejectedValueOnce(new Error("boom"))
    await render()

    expect(container.textContent).toContain("contentSets.listError")

    act(() => buttonWith("contentSets.retry")?.click())
    await flush()

    expect(container.textContent).toContain("mau_01")
  })

  test("reads the Page's templates through the workspace procedure with the first page", async () => {
    await render()

    expect(mocks.loadOverview).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationMessengerId: "im-1",
      search: undefined,
      filter: "all",
      page: 1,
      perPage: 10,
    })
  })

  test("lists each template as a table row with the columns, coverage and its set names", async () => {
    await render()

    const headers = Array.from(container.querySelectorAll("th")).map(
      (header) => header.textContent,
    )
    expect(headers).toEqual([
      "messenger.messageTemplate.contentSets.columns.template",
      "messenger.messageTemplate.contentSets.columns.content",
      "messenger.messageTemplate.contentSets.columns.pages",
      "messenger.messageTemplate.contentSets.columns.sets",
      "messenger.messageTemplate.contentSets.columns.filled",
      "messenger.messageTemplate.contentSets.columns.actions",
    ])
    const first = container.querySelectorAll("tbody tr")[0]
    const cells = Array.from(first?.querySelectorAll("td") ?? []).map(
      (cell) => cell.textContent,
    )
    expect(cells[0]).toContain("mau_01")
    expect(cells[0]).toContain("vi")
    expect(cells[1]).toBe("Body of mau_01")
    expect(cells[2]).toBe("4")
    expect(cells[3]).toBe("Mặc định")
    expect(cells[4]).toContain('contentSets.coverage {"filled":4,"total":4}')
    expect(container.textContent).toContain("contentSets.coverageNone")
  })

  test("the mixed-values text badge is a pencil icon with a label", async () => {
    await render()

    const icons = container.querySelectorAll(
      '[role="img"][aria-label="messenger.messageTemplate.contentSets.mixedBadge"]',
    )
    expect(icons).toHaveLength(1)
    expect(container.textContent).not.toContain("contentSets.mixedBadge")
  })

  test("the action is a pencil button named after the template", async () => {
    await render()

    const button = container.querySelector(
      'button[aria-label^="messenger.messageTemplate.contentSets.fillAction"]',
    )
    expect(button?.getAttribute("aria-label")).toContain('"name":"mau_01"')
  })

  test("a template without fields shows a dash and has no action", async () => {
    mocks.loadOverview.mockResolvedValue({
      rows: [row("static", 0, 0)],
      pageCount: 1,
      counts: { all: 1, none: 0, partial: 0, full: 0 },
    })
    await render()

    expect(container.querySelector("tbody")?.textContent).toContain("—")
    expect(
      container.querySelector('button[aria-label*="fillAction"]'),
    ).toBeNull()
  })

  test("a chip asks the server for that filter, from page 1, with the chip counts", async () => {
    await render()
    expect(container.textContent).toContain("contentSets.filters.full")

    act(() => buttonWith("filters.full")?.click())
    await flush()

    expect(mocks.loadOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: "full", page: 1 }),
    )
  })

  test("no match shows a way to clear the search and chip", async () => {
    await render()
    mocks.loadOverview.mockResolvedValue({
      rows: [],
      pageCount: 1,
      counts,
    })

    act(() => buttonWith("filters.none")?.click())
    await flush()

    expect(container.textContent).toContain("contentSets.noMatch")
    act(() => buttonWith("contentSets.clearFilters")?.click())
    await flush()
    expect(mocks.loadOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: "all" }),
    )
  })

  test("pagination moves between the server's pages", async () => {
    mocks.loadOverview.mockResolvedValue({
      rows: [row("mau_01", 4)],
      pageCount: 3,
      counts,
    })
    await render()

    act(() => buttonWith("contentSets.next")?.click())
    await flush()

    expect(mocks.loadOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    )
  })

  test("a Page with no templates shows the empty state", async () => {
    mocks.loadOverview.mockResolvedValue({
      rows: [],
      pageCount: 1,
      counts: { all: 0, none: 0, partial: 0, full: 0 },
    })
    await render()

    expect(container.textContent).toContain("contentSets.empty")
  })

  test("the opened editor stays when a save moves its row out of the filtered list", async () => {
    await render()
    act(() => openButton("none")?.click())
    expect(container.querySelector('[data-testid="editor"]')).not.toBeNull()

    mocks.loadOverview.mockResolvedValue({ rows: [], pageCount: 1, counts })
    act(() => buttonWith("filters.full")?.click())
    await flush()

    expect(container.querySelector('[data-testid="editor"]')?.textContent).toBe(
      "none",
    )
  })

  test("opening a row opens the editor for that template", async () => {
    await render()

    act(() => openButton("none")?.click())

    expect(container.querySelector('[data-testid="editor"]')?.textContent).toBe(
      "none",
    )
  })
})
