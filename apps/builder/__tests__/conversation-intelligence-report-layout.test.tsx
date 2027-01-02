// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { IntelligenceReports } from "@/features/conversation-intelligence/components/reports"

const mocks = vi.hoisted(() => ({
  tab: vi.fn(),
  findings: vi.fn(),
  layout: vi.fn(),
  save: vi.fn(),
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date", number: String }),
  useLocale: () => "en",
}))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.tab()),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { conversationIntelligenceAPI: { updateReportLayout: mocks.save } },
}))
vi.mock("@/lib/orpc/query", () => {
  const options = (key: string, queryFn: () => unknown) => ({
    queryOptions: () => ({ queryKey: [key], queryFn }),
  })
  return {
    orpc: {
      conversationIntelligenceAPI: {
        getCapabilities: options("capabilities", () => ({
          canCustomizeReports: true,
          canExportReports: false,
        })),
        getReportLayout: options("layout", mocks.layout),
        listFindings: {
          infiniteOptions: (options: object) => ({
            ...options,
            queryKey: ["findings"],
            queryFn: mocks.findings,
          }),
        },
        getReports: options("reports", () => ({
          cards: mocks.tab()
            ? [
                {
                  id: "B4",
                  unit: "count",
                  basis: "period",
                  rows: [],
                  value: 2,
                  change: { kind: "unavailable", value: null },
                },
              ]
            : [],
          updatedAt: new Date(),
        })),
      },
    },
  }
})
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: () => null,
    resolvePresetOption: () => "custom",
  }),
)

const saved = (version: number) => ({
  version,
  order: [],
  hidden: [],
  colors: { outcomes: {}, sentiments: {} },
})
let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
let cache: QueryClient
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  node = document.createElement("div")
  document.body.append(node)
  root = createRoot(node)
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  cache.clear()
  node.remove()
  vi.unstubAllGlobals()
})
const button = (label: string) =>
  Array.from(node.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  )
const click = async (label: string) => {
  await vi.waitFor(() => expect(button(label)?.disabled).toBe(false))
  await act(async () => button(label)?.click())
}

test("a draft saves against the version it started from, and a conflict shows the other layout", async () => {
  mocks.layout.mockResolvedValue(saved(3))
  await act(async () =>
    root.render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={cache}>
          <IntelligenceReports timezone="UTC" workspaceId="1" />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    ),
  )
  await click("customize")
  // Someone else saves, and a background refetch brings their version in.
  mocks.layout.mockResolvedValue(saved(4))
  await act(async () => {
    await cache.refetchQueries({ queryKey: ["layout"] })
  })
  mocks.save.mockRejectedValueOnce({ data: { reason: "conflict" } })
  await click("saveChanges")
  expect(mocks.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedVersion: 3 }),
  )
  expect(node.querySelector("[role=alert]")?.textContent).toBe("conflict")
  expect(button("saveChanges")).toBeUndefined()

  // Any other failure keeps the draft for another try.
  await click("customize")
  mocks.save.mockRejectedValueOnce(new Error("network"))
  await click("saveChanges")
  expect(mocks.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedVersion: 4 }),
  )
  mocks.save.mockResolvedValueOnce(saved(5))
  await click("saveChanges")
  expect(button("saveChanges")).toBeUndefined()
})

test("B4 continues through empty pages and retries a failed page", async () => {
  mocks.tab.mockReturnValue("tab=business")
  mocks.layout.mockResolvedValue(saved(1))
  mocks.findings
    .mockResolvedValueOnce({ rows: [], nextCursor: "abc" })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue({
      rows: [
        {
          rowId: "1:1",
          findingTitle: "Refund delayed",
          label: "delay",
          value: 1,
          series: null,
        },
      ],
      nextCursor: null,
    })
  await act(async () =>
    root.render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={cache}>
          <IntelligenceReports timezone="UTC" workspaceId="1" />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    ),
  )
  await click("loadMore")
  await click("reload")
  await vi.waitFor(() => expect(node.textContent).toContain("Refund delayed"))
  expect(mocks.findings).toHaveBeenLastCalledWith(
    expect.objectContaining({ pageParam: "abc" }),
  )
  expect(button("loadMore")).toBeUndefined()
})
