// @vitest-environment jsdom

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAttributedView } from "@/features/ads/components/ads-attributed-view"
import { AdsReportOutputActions } from "@/features/ads/components/ads-report-output-actions"
import { AdsTimeView } from "@/features/ads/components/ads-time-view"
import { attributedReport } from "./helpers/ads-attributed-fixtures"
import { timeMetrics, timeReport } from "./helpers/ads-time-fixtures"

const mocks = vi.hoisted(() => ({
  exportReport: vi.fn(),
  getAttributedAds: vi.fn(),
  getTimeReport: vi.fn(),
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
  updateEntityStatus: vi.fn(),
  getEntityRecommendations: vi.fn(),
  listDismissedAdvice: vi.fn(),
  dismissAdvice: vi.fn(),
  restoreAdvice: vi.fn(),
  saveBlob: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("@/features/channel-posts/lib/download-export", () => ({
  saveBlob: mocks.saveBlob,
}))
vi.mock("@/features/ads/components/ads-time-chart", () => ({
  AdsTimeChart: () => <div data-chart />,
}))
vi.mock("@/features/ads/components/ads-retarget-dialog", () => ({
  RetargetAudienceDialog: () => null,
  useRetargetDialogState: () => [null, vi.fn()],
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: () => null,
    resolvePresetOption: () => "last30",
  }),
)
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      exportReport: mocks.exportReport,
      getAttributedAds: mocks.getAttributedAds,
      listReportingAdAccounts: vi.fn().mockResolvedValue({
        data: [],
        otherNetworks: [],
        complete: true,
        sources: [],
      }),
      getTimeReport: mocks.getTimeReport,
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: mocks.updateViewPreferences,
      updateEntityStatus: mocks.updateEntityStatus,
      stageChange: vi.fn(),
      listStagedChanges: vi.fn(),
      getEntityRecommendations: mocks.getEntityRecommendations,
      listDismissedAdvice: mocks.listDismissedAdvice,
      dismissAdvice: mocks.dismissAdvice,
      restoreAdvice: mocks.restoreAdvice,
    },
  },
}))

const READY_FILE = {
  state: "ready",
  fileName: "ads-time-2026-12-10-2026-12-12.csv",
  mimeType: "text/csv;charset=utf-8",
  csv: '\uFEFF"rowType"\n',
  rowCount: 0,
  dataAsOf: "2026-12-24T00:00:00.000Z",
}
const INPUT = {
  workspaceId: "ws-1",
  tab: "time" as const,
  from: "2026-12-10T00:00:00+07:00",
  to: "2026-12-13T00:00:00+07:00",
  bucket: "day" as const,
  columns: ["phones"],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal("PointerEvent", MouseEvent)
  vi.resetAllMocks()
  mocks.getEntityRecommendations.mockResolvedValue({ results: [] })
  mocks.listDismissedAdvice.mockResolvedValue({ dismissed: [] })
  mocks.getViewPreferences.mockResolvedValue({
    columns: null,
    overviewCards: null,
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const button = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  )
const click = async (text: string) => {
  await act(async () => {
    button(text)?.click()
    // Let the download's request settle inside act.
    await Promise.resolve()
  })
}

describe("AdsReportOutputActions", () => {
  const render = (input: typeof INPUT | null) =>
    act(() => root.render(<AdsReportOutputActions input={input} />))

  test("Download asks for the file with the tab's input and saves it under its name", async () => {
    mocks.exportReport.mockResolvedValue(READY_FILE)
    render(INPUT)

    await click("ads.output.download")

    expect(mocks.exportReport).toHaveBeenCalledWith(INPUT)
    expect(mocks.saveBlob).toHaveBeenCalledOnce()
    const [blob, fileName] = mocks.saveBlob.mock.calls[0] ?? []
    expect(fileName).toBe(READY_FILE.fileName)
    expect(blob).toBeInstanceOf(Blob)
    expect((blob as Blob).type).toBe("text/csv;charset=utf-8")
    // The whole file, byte-order mark included (jsdom's Blob cannot be read back).
    expect((blob as Blob).size).toBe(
      new TextEncoder().encode(READY_FILE.csv).length,
    )
  })

  test("a report over a limit says why and saves nothing", async () => {
    mocks.exportReport.mockResolvedValue({
      state: "tooLarge",
      reason: "fileTooLarge",
    })
    render(INPUT)

    await click("ads.output.download")

    expect(mocks.toastError).toHaveBeenCalledWith(
      "ads.output.tooLarge.fileTooLarge",
    )
    expect(mocks.saveBlob).not.toHaveBeenCalled()
  })

  test("a failed request says so and saves nothing", async () => {
    mocks.exportReport.mockRejectedValue(new Error("boom"))
    render(INPUT)

    await click("ads.output.download")

    expect(mocks.toastError).toHaveBeenCalledWith("ads.output.downloadFailed")
    expect(mocks.saveBlob).not.toHaveBeenCalled()
  })

  test("Download waits for the report; Print prints the page", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined)
    render(null)

    expect(button("ads.output.download")?.disabled).toBe(true)
    await click("ads.output.print")

    expect(print).toHaveBeenCalledOnce()
    expect(mocks.exportReport).not.toHaveBeenCalled()
    // The buttons themselves are left off the paper.
    expect(container.firstElementChild?.classList).toContain("ads-print-hide")
  })
})

// The print stylesheet's rules, in the order the test reads them.
const PRINT_RULE_0 = /body:has\(\.ads-print-page\)\s*{\s*visibility: hidden/
const PRINT_RULE_1 = /\.ads-print-page \.ads-print-hide/
const PRINT_RULE_2 = /\.ads-print-page \.sticky\s*{\s*position: static/
const PRINT_RULE_3 = /\.ads-print-page thead\s*{\s*display: table-header-group/
const PRINT_RULE_4 = /max-height: none/

describe("print stylesheet", () => {
  const css = readFileSync(
    resolve(
      import.meta.dirname,
      "../src/features/ads/components/ads-print.css",
    ),
    "utf8",
  )

  test("prints only the page, hides controls, unpins the table and repeats its header", () => {
    expect(css).toContain("@media print")
    expect(css).toMatch(PRINT_RULE_0)
    expect(css).toMatch(PRINT_RULE_1)
    expect(css).toMatch(PRINT_RULE_2)
    expect(css).toMatch(PRINT_RULE_3)
    expect(css).toMatch(PRINT_RULE_4)
  })
})

describe("report pages", () => {
  const renderPage = (page: React.ReactNode) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter
            hasMemory
            searchParams="from=2026-12-10&to=2026-12-12"
          >
            {page}
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
  }

  test("Time: downloads the table's columns, one per network shown, with the page's input", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport({ totals: timeMetrics() }))
    mocks.exportReport.mockResolvedValue(READY_FILE)
    renderPage(
      <AdsTimeView
        inboxOptions={[]}
        workspaceCreatedAt={new Date(2026, 10, 1)}
        workspaceId="ws-1"
        workspaceTimezone="Asia/Ho_Chi_Minh"
      />,
    )
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    await click("ads.output.download")

    const timeInput = mocks.getTimeReport.mock.calls.at(-1)?.[0]
    const exportInput = mocks.exportReport.mock.calls.at(-1)?.[0]
    expect(exportInput).toEqual({
      ...timeInput,
      tab: "time",
      columns: expect.arrayContaining(["adConversations", "revenue"]),
    })
    expect(exportInput.columns[0]).toBe("adConversations")
    expect(exportInput.columns.at(-1)).toBe("revenue")
    expect(container.querySelector(".ads-print-page table")).not.toBeNull()
  })

  test("Ads: downloads the visible columns in the table's order with the page's filters and sort", async () => {
    mocks.getAttributedAds.mockResolvedValue(attributedReport())
    mocks.getViewPreferences.mockResolvedValue({
      // Saved with a network column first: the table shows ours first.
      columns: { visible: ["spend", "closed", "phone"] },
      overviewCards: null,
    })
    mocks.exportReport.mockResolvedValue(READY_FILE)
    renderPage(
      <AdsAttributedView
        adsInboxOptions={[]}
        canBroadcast={false}
        canExport={false}
        canManage={false}
        inboxOptions={[]}
        workspaceCreatedAt={new Date(2026, 10, 1)}
        workspaceId="ws-1"
        workspaceTimezone="Asia/Ho_Chi_Minh"
      />,
    )
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    await click("ads.output.download")

    const reportInput = mocks.getAttributedAds.mock.calls.at(-1)?.[0]
    expect(mocks.exportReport).toHaveBeenCalledWith({
      ...reportInput,
      status: "allButDeleted",
      tab: "attributed",
      columns: ["closed", "phone", "spend"],
    })
    // Paging is not printed; the table, its notices and filters are.
    const pager = container.querySelector(".ads-print-page .ads-print-hide")
    expect(pager).not.toBeNull()
    expect(container.querySelector(".ads-print-page table")).not.toBeNull()
  })
})
