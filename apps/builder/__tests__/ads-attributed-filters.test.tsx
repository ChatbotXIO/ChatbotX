// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAttributedView } from "@/features/ads/components/ads-attributed-view"
import {
  ATTRIBUTED_RANGE,
  attributedReport,
  attributedRow,
} from "./helpers/ads-attributed-fixtures"

const mocks = vi.hoisted(() => ({
  getAttributedAds: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  exportReport: vi.fn(),
  getViewPreferences: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: ({
      onChange,
    }: {
      onChange: (range: { from: Date; to: Date }) => void
    }) => (
      <button
        data-testid="pick-range"
        onClick={() =>
          onChange({ from: new Date(2026, 10, 1), to: new Date(2026, 11, 20) })
        }
        type="button"
      >
        range
      </button>
    ),
    resolvePresetOption: () => "last30",
  }),
)
vi.mock("@/features/ads/components/ads-retarget-dialog", () => ({
  RetargetAudienceDialog: () => null,
  useRetargetDialogState: () => [null, vi.fn()],
}))
// A native select: the Base UI popup is not what these tests are about.
vi.mock("@/components/filter-select", () => ({
  FilterSelect: ({
    disabled,
    label,
    onChange,
    options,
    value,
  }: {
    disabled?: boolean
    label: string
    onChange: (value: string) => void
    options: readonly { value: string; label: string }[]
    value: string
  }) => (
    <select
      aria-label={label}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getAttributedAds: mocks.getAttributedAds,
      listReportingAdAccounts: mocks.listReportingAdAccounts,
      exportReport: mocks.exportReport,
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: vi.fn(),
      updateEntityStatus: vi.fn(),
      stageChange: vi.fn(),
      listStagedChanges: vi.fn(),
      dismissAdvice: vi.fn(),
      restoreAdvice: vi.fn(),
      getEntityRecommendations: vi.fn().mockResolvedValue({ results: [] }),
      listDismissedAdvice: vi.fn().mockResolvedValue({ dismissed: [] }),
    },
  },
}))
vi.mock("@/features/channel-posts/lib/download-export", () => ({
  saveBlob: vi.fn(),
}))

const STATUS = "ads.campaigns.filters.status"
const ACCOUNT = "ads.campaigns.filters.account"
const COUNTS = { on: 5, off: 108, deleted: 2, unknown: 1 }
const ACCOUNTS = {
  data: [
    { id: "act_1", name: "Rio", currency: "VND" },
    { id: "act_2", name: "Rio 2", currency: "VND" },
  ],
  otherNetworks: [],
  complete: true,
  sources: [],
}

describe("Ads tab filters: status, ad account, counted-from notices", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    window.localStorage.clear()
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.getViewPreferences.mockResolvedValue({
      columns: null,
      overviewCards: null,
    })
    mocks.getAttributedAds.mockResolvedValue(
      attributedReport({ statusCounts: COUNTS }),
    )
    mocks.listReportingAdAccounts.mockResolvedValue(ACCOUNTS)
    onUrlUpdate = vi.fn<OnUrlUpdateFunction>()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (searchParams = "from=2026-12-10&to=2026-12-12") => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retryDelay: 0 } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter
            hasMemory
            onUrlUpdate={onUrlUpdate}
            searchParams={searchParams}
          >
            <AdsAttributedView
              adsInboxOptions={[]}
              canBroadcast={false}
              canExport
              canManage
              inboxOptions={[]}
              workspaceCreatedAt={new Date(2026, 10, 1)}
              workspaceId="ws-1"
              workspaceTimezone="Asia/Ho_Chi_Minh"
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
  }
  const select = (label: string) =>
    container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  const waitForSelect = (label: string) =>
    vi.waitFor(() => expect(select(label)).not.toBeNull())
  const waitForTable = () =>
    vi.waitFor(() => expect(container.querySelector("table")).not.toBeNull())
  const choose = (label: string, value: string) => {
    const element = select(label)
    act(() => {
      if (element) {
        element.value = value
        element.dispatchEvent(new Event("change", { bubbles: true }))
      }
    })
  }
  const lastQuery = () =>
    new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString)
  const lastInput = () => mocks.getAttributedAds.mock.calls.at(-1)?.[0]
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(text),
    )
  const optionTexts = (label: string) =>
    Array.from(select(label)?.options ?? []).map((option) => option.textContent)

  describe("status", () => {
    test("asks for all but deleted by default and shows the counts of on, off and deleted", async () => {
      render()
      await waitForTable()
      await vi.waitFor(() =>
        expect(optionTexts(STATUS)).toContain(
          'ads.attributed.statusFilter.withCount {"status":"ads.attributed.statusFilter.on","count":5}',
        ),
      )

      expect(lastInput().status).toBe("allButDeleted")
      expect(select(STATUS)?.value).toBe("allButDeleted")
      expect(optionTexts(STATUS)).toEqual([
        "ads.performance.statusFilter.all",
        'ads.attributed.statusFilter.withCount {"status":"ads.attributed.statusFilter.on","count":5}',
        'ads.attributed.statusFilter.withCount {"status":"ads.attributed.statusFilter.off","count":108}',
        'ads.attributed.statusFilter.withCount {"status":"ads.performance.status.deleted","count":2}',
        "ads.attributed.statusFilter.all",
      ])
    })

    test("the choices show no count until a report is there", () => {
      mocks.getAttributedAds.mockReturnValue(new Promise(() => undefined))

      render()

      expect(optionTexts(STATUS)).toEqual([
        "ads.performance.statusFilter.all",
        "ads.attributed.statusFilter.on",
        "ads.attributed.statusFilter.off",
        "ads.performance.status.deleted",
        "ads.attributed.statusFilter.all",
      ])
    })

    test("a choice is sent to the report, goes back to page 1 and stays in the URL", async () => {
      render("from=2026-12-10&to=2026-12-12&page=3")
      await waitForTable()

      choose(STATUS, "off")

      await vi.waitFor(() => expect(lastInput().status).toBe("off"))
      expect(lastInput().page).toBe(1)
      await vi.waitFor(() => expect(lastQuery().get("status")).toBe("off"))
      await vi.waitFor(() => expect(lastQuery().get("page")).toBeNull())
    })

    test("back to the default leaves the URL", async () => {
      render("from=2026-12-10&to=2026-12-12&status=on")
      await waitForTable()

      choose(STATUS, "allButDeleted")

      await vi.waitFor(() => expect(lastInput().status).toBe("allButDeleted"))
      await vi.waitFor(() => expect(lastQuery().get("status")).toBeNull())
    })

    test("a reload or Back with the status in the URL asks for it", async () => {
      render("from=2026-12-10&to=2026-12-12&status=deleted")
      await waitForTable()

      expect(lastInput().status).toBe("deleted")
      expect(select(STATUS)?.value).toBe("deleted")
    })

    test("a malformed status in the URL falls back to the default", async () => {
      render("from=2026-12-10&to=2026-12-12&status=banana")
      await waitForTable()

      expect(lastInput().status).toBe("allButDeleted")
      expect(select(STATUS)?.value).toBe("allButDeleted")
    })

    test("a new date range keeps the status", async () => {
      render("from=2026-12-10&to=2026-12-12&status=off")
      await waitForTable()

      await act(async () =>
        container
          .querySelector<HTMLButtonElement>("[data-testid=pick-range]")
          ?.click(),
      )

      await vi.waitFor(() => expect(lastQuery().get("from")).toBe("2026-11-01"))
      await vi.waitFor(() => expect(lastQuery().get("status")).toBe("off"))
    })

    test("clear filters, offered when nothing matches, returns to the default status and every account", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
        }),
      )
      render("from=2026-12-10&to=2026-12-12&status=on&account=act_1")
      await waitForTable()

      await act(async () => button("ads.performance.clearFilters")?.click())

      await vi.waitFor(() => expect(lastInput().status).toBe("allButDeleted"))
      expect(lastInput().adAccountId).toBeUndefined()
      await vi.waitFor(() => expect(lastQuery().get("status")).toBeNull())
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
    })

    test("a status with no rows while other statuses have some offers them in one click", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 4, deleted: 0, unknown: 0 },
        }),
      )

      render("from=2026-12-10&to=2026-12-12&status=on")
      await waitForTable()

      expect(container.textContent).toContain(
        "ads.attributed.statusFilter.emptyBody",
      )
      expect(button("ads.performance.clearFilters")).toBeUndefined()
      await act(async () =>
        button("ads.attributed.statusFilter.showAll")?.click(),
      )
      await vi.waitFor(() => expect(lastInput().status).toBe("all"))
      await vi.waitFor(() => expect(lastQuery().get("status")).toBe("all"))
    })

    test("the default status with only deleted rows in the range offers them too", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 3, unknown: 0 },
        }),
      )

      render()
      await waitForTable()

      expect(container.textContent).toContain(
        "ads.attributed.statusFilter.emptyBody",
      )
      expect(container.textContent).not.toContain("ads.time.empty.title")
      await act(async () =>
        button("ads.attributed.statusFilter.showAll")?.click(),
      )
      await vi.waitFor(() => expect(lastInput().status).toBe("all"))
    })

    test("a status with no rows and none in other statuses offers to clear the filters", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
        }),
      )

      render("from=2026-12-10&to=2026-12-12&status=on")
      await waitForTable()

      expect(button("ads.attributed.statusFilter.showAll")).toBeUndefined()
      expect(button("ads.performance.clearFilters")).toBeDefined()
    })

    test("with every status chosen there is nothing more to offer", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
        }),
      )

      render("from=2026-12-10&to=2026-12-12&status=all")
      await waitForTable()

      expect(button("ads.attributed.statusFilter.showAll")).toBeUndefined()
    })

    test("the row's badge reads its own state, also when the network numbers are missing", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          level: "campaign",
          rows: [
            attributedRow({
              entityStatus: {
                status: "paused",
                configuredStatus: "PAUSED",
                effectiveStatus: "CAMPAIGN_PAUSED",
              },
              networkData: null,
            }),
          ],
          totalCount: 1,
        }),
      )

      render()
      await waitForTable()

      expect(container.querySelector("tbody th")?.textContent).toContain(
        'ads.attributed.status.delivery {"status":"ads.performance.status.paused"}',
      )
    })

    test("the export gets the status and the account of the table", async () => {
      mocks.exportReport.mockResolvedValue({
        state: "ready",
        csv: "",
        mimeType: "text/csv",
        fileName: "a.csv",
      })
      render("from=2026-12-10&to=2026-12-12&status=off&account=act_1")
      await waitForTable()

      await act(async () => button("ads.output.download")?.click())

      await vi.waitFor(() => expect(mocks.exportReport).toHaveBeenCalled())
      expect(mocks.exportReport.mock.calls[0]?.[0]).toMatchObject({
        tab: "attributed",
        status: "off",
        adAccountId: "act_1",
      })
    })
  })

  test("the export gets the creative the table is narrowed to (ad level only)", async () => {
    mocks.exportReport.mockResolvedValue({
      state: "ready",
      csv: "",
      mimeType: "text/csv",
      fileName: "a.csv",
    })
    render("from=2026-12-10&to=2026-12-12&level=ad&account=act_1&creative=cr_1")
    await waitForTable()
    expect(mocks.getAttributedAds.mock.calls.at(-1)?.[0].creativeId).toBe(
      "cr_1",
    )

    await act(async () => button("ads.output.download")?.click())

    await vi.waitFor(() => expect(mocks.exportReport).toHaveBeenCalled())
    expect(mocks.exportReport.mock.calls[0]?.[0]).toMatchObject({
      tab: "attributed",
      level: "ad",
      adAccountId: "act_1",
      creativeId: "cr_1",
    })
  })

  describe("ad account picker", () => {
    test("is left out when the workspace has no Meta account and none is chosen", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        data: [],
      })

      render()
      await waitForTable()
      await vi.waitFor(() =>
        expect(mocks.listReportingAdAccounts).toHaveBeenCalled(),
      )

      expect(select(ACCOUNT)).toBeNull()
    })

    test("lists every account after All, and a choice is sent as adAccountId at page 1", async () => {
      render("from=2026-12-10&to=2026-12-12&page=2")
      await waitForSelect(ACCOUNT)
      await waitForTable()

      await vi.waitFor(() =>
        expect(optionTexts(ACCOUNT)).toEqual([
          "ads.campaigns.filters.allAccounts",
          "Rio",
          "Rio 2",
        ]),
      )
      expect(lastInput().adAccountId).toBeUndefined()

      choose(ACCOUNT, "act_2")

      await vi.waitFor(() => expect(lastInput().adAccountId).toBe("act_2"))
      expect(lastInput().page).toBe(1)
      await vi.waitFor(() => expect(lastQuery().get("account")).toBe("act_2"))
    })

    test("choosing All removes the account", async () => {
      render("from=2026-12-10&to=2026-12-12&account=act_1")
      await waitForSelect(ACCOUNT)

      choose(ACCOUNT, "all")

      await vi.waitFor(() => expect(lastInput().adAccountId).toBeUndefined())
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
    })

    test("a malformed account in the URL is ignored", async () => {
      render("from=2026-12-10&to=2026-12-12&account=12345")
      await waitForTable()

      expect(lastInput().adAccountId).toBeUndefined()
    })

    test("changing the account drops the campaign and ad set drilled into", async () => {
      render(
        "from=2026-12-10&to=2026-12-12&account=act_1&campaignId=c1&adSetId=s1&level=ad",
      )
      await waitForSelect(ACCOUNT)
      await waitForTable()
      expect(lastInput().campaignId).toBe("c1")

      choose(ACCOUNT, "act_2")

      await vi.waitFor(() => expect(lastInput().adAccountId).toBe("act_2"))
      expect(lastInput().campaignId).toBeUndefined()
      expect(lastInput().adSetId).toBeUndefined()
      await vi.waitFor(() => expect(lastQuery().get("campaignId")).toBeNull())
      await vi.waitFor(() => expect(lastQuery().get("adSetId")).toBeNull())
    })

    test("while the list loads the picker is there, disabled, so the filter row does not shift", async () => {
      mocks.listReportingAdAccounts.mockReturnValue(
        new Promise(() => undefined),
      )

      render()
      await waitForSelect(ACCOUNT)

      expect(select(ACCOUNT)?.disabled).toBe(true)
    })

    test("while the list loads a chosen account shows as its id, choosing is off and clearing works", async () => {
      mocks.listReportingAdAccounts.mockReturnValue(
        new Promise(() => undefined),
      )

      render("from=2026-12-10&to=2026-12-12&account=act_1")
      await waitForSelect(ACCOUNT)

      expect(select(ACCOUNT)?.disabled).toBe(true)
      expect(select(ACCOUNT)?.selectedOptions[0]?.textContent).toBe("act_1")
      await act(async () =>
        button("ads.attributed.accountFilter.clear")?.click(),
      )
      await vi.waitFor(() => expect(lastInput().adAccountId).toBeUndefined())
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
    })

    test("when the list fails, choosing is off and a chosen account can still be cleared", async () => {
      mocks.listReportingAdAccounts.mockRejectedValue(new Error("boom"))

      render("from=2026-12-10&to=2026-12-12&account=act_1")
      await vi.waitFor(() =>
        expect(button("ads.attributed.accountFilter.clear")).toBeDefined(),
      )

      expect(select(ACCOUNT)?.disabled).toBe(true)
    })

    test("with an incomplete list choosing is off, the listed accounts stay visible", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        complete: false,
      })

      render("from=2026-12-10&to=2026-12-12")
      await waitForSelect(ACCOUNT)
      await vi.waitFor(() => expect(optionTexts(ACCOUNT)).toContain("Rio"))

      expect(select(ACCOUNT)?.disabled).toBe(true)
      expect(button("ads.attributed.accountFilter.clear")).toBeUndefined()
    })

    test("an account the list no longer has shows as its id and can be cleared", async () => {
      render("from=2026-12-10&to=2026-12-12&account=act_99")
      await waitForSelect(ACCOUNT)
      await vi.waitFor(() => expect(optionTexts(ACCOUNT)).toContain("Rio"))

      expect(select(ACCOUNT)?.selectedOptions[0]?.textContent).toBe("act_99")
      expect(select(ACCOUNT)?.disabled).toBe(false)
      choose(ACCOUNT, "all")
      await vi.waitFor(() => expect(lastInput().adAccountId).toBeUndefined())
    })

    test("a chosen account with no account left in the workspace has an enabled clear action", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        data: [],
      })

      render("from=2026-12-10&to=2026-12-12&account=act_1")
      await vi.waitFor(() =>
        expect(button("ads.attributed.accountFilter.clear")).toBeDefined(),
      )

      await act(async () =>
        button("ads.attributed.accountFilter.clear")?.click(),
      )
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
    })

    test("another network has no accounts: the picker is off and a link's account is dropped", async () => {
      render("from=2026-12-10&to=2026-12-12&network=google&account=act_1")
      await waitForSelect(ACCOUNT)
      await waitForTable()

      expect(select(ACCOUNT)?.disabled).toBe(true)
      expect(lastInput().adAccountId).toBeUndefined()
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
      expect(
        mocks.getAttributedAds.mock.calls.every(
          ([input]) => input.adAccountId === undefined,
        ),
      ).toBe(true)
    })

    test("picking another network clears the account; picking Meta keeps it", async () => {
      render("from=2026-12-10&to=2026-12-12&account=act_1")
      await waitForSelect(ACCOUNT)

      choose("ads.time.filters.network", "meta")
      await vi.waitFor(() => expect(lastQuery().get("network")).toBe("meta"))
      await vi.waitFor(() => expect(lastQuery().get("account")).toBe("act_1"))

      choose("ads.time.filters.network", "tiktok")
      await vi.waitFor(() => expect(lastQuery().get("network")).toBe("tiktok"))
      await vi.waitFor(() => expect(lastQuery().get("account")).toBeNull())
    })
  })

  describe("creative", () => {
    const CHIP = "ads.attributed.creativeChip"
    const chipText = () =>
      Array.from(container.querySelectorAll("span"))
        .map((node) => node.textContent ?? "")
        .find((text) => text.startsWith(CHIP))

    test("the URL's creative is sent as creativeId to the ads level", async () => {
      render("from=2026-12-10&to=2026-12-12&creative=1234567")
      await waitForTable()

      expect(lastInput().creativeId).toBe("1234567")
    })

    test("no creative in the URL sends none, and an empty one reads as absent", async () => {
      render("from=2026-12-10&to=2026-12-12&creative=")
      await waitForTable()

      expect(lastInput().creativeId).toBeUndefined()
      expect(chipText()).toBeUndefined()
    })

    test("another level ignores the creative: it is not sent and no chip shows", async () => {
      render("from=2026-12-10&to=2026-12-12&creative=1234567&level=campaign")
      await waitForTable()

      expect(lastInput().creativeId).toBeUndefined()
      expect(chipText()).toBeUndefined()
    })

    test("the chip names the creative from the rows, falls back to its id, and removing it drops the filter", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [
            attributedRow({ creativeId: "1234567", creativeName: "Summer" }),
          ],
        }),
      )
      render("from=2026-12-10&to=2026-12-12&creative=1234567")
      await vi.waitFor(() =>
        expect(chipText()).toBe(`${CHIP} {"name":"Summer"}`),
      )

      await act(async () => button("ads.attributed.creativeChipClear")?.click())

      await vi.waitFor(() => expect(lastInput().creativeId).toBeUndefined())
      await vi.waitFor(() => expect(lastQuery().get("creative")).toBeNull())
      expect(chipText()).toBeUndefined()
    })

    test("changing the account drops the creative, which belongs to one account", async () => {
      render("from=2026-12-10&to=2026-12-12&account=act_1&creative=1234567")
      await waitForSelect(ACCOUNT)
      await waitForTable()
      expect(lastInput().creativeId).toBe("1234567")

      choose(ACCOUNT, "act_2")

      await vi.waitFor(() => expect(lastInput().adAccountId).toBe("act_2"))
      expect(lastInput().creativeId).toBeUndefined()
      await vi.waitFor(() => expect(lastQuery().get("creative")).toBeNull())
    })

    test("picking another network drops the creative; picking Meta keeps it", async () => {
      render("from=2026-12-10&to=2026-12-12&creative=1234567")
      await waitForTable()

      choose("ads.time.filters.network", "meta")
      await vi.waitFor(() => expect(lastQuery().get("network")).toBe("meta"))
      expect(lastQuery().get("creative")).toBe("1234567")

      choose("ads.time.filters.network", "tiktok")
      await vi.waitFor(() => expect(lastQuery().get("network")).toBe("tiktok"))
      await vi.waitFor(() => expect(lastQuery().get("creative")).toBeNull())
      expect(lastInput().creativeId).toBeUndefined()
    })

    test("with no row to name it the chip shows the id", async () => {
      mocks.getAttributedAds.mockResolvedValue(attributedReport({ rows: [] }))
      render("from=2026-12-10&to=2026-12-12&creative=1234567")

      await vi.waitFor(() =>
        expect(chipText()).toBe(`${CHIP} {"name":"1234567"}`),
      )
    })

    test("the creative counts as a filter and Clear filters removes it", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
        }),
      )
      render("from=2026-12-10&to=2026-12-12&creative=1234567")
      await vi.waitFor(() =>
        expect(button("ads.performance.clearFilters")).toBeDefined(),
      )

      await act(async () => button("ads.performance.clearFilters")?.click())

      await vi.waitFor(() => expect(lastQuery().get("creative")).toBeNull())
      expect(lastInput().creativeId).toBeUndefined()
    })
  })

  describe("counted-from notices", () => {
    const notice = () =>
      container.querySelector("[data-testid=ads-counted-from]")?.textContent ??
      null
    const partial = (countedFrom: string | null) => ({
      countedSince: "2026-12-11T00:00:00.000Z",
      complete: false,
      countedFrom,
    })

    test("a fully counted range has no line", async () => {
      render()
      await waitForTable()

      expect(notice()).toBeNull()
    })

    test("each family says from when it counts, in the workspace's time", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          coverage: partial("2026-12-11T00:00:00.000Z"),
          orderCoverage: partial("2026-12-11T12:00:00.000Z"),
        }),
      )

      render()
      await waitForTable()

      // 00:00Z is 07:00 in Ho Chi Minh, 12:00Z is 19:00.
      expect(notice()).toContain(
        'ads.attributed.countedFrom.conversations {"datetime":"Dec 11, 2026, 7:00 AM"}',
      )
      expect(notice()).toContain(
        'ads.attributed.countedFrom.orders {"datetime":"Dec 11, 2026, 7:00 PM"}',
      )
    })

    test("one line when both families start together", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          coverage: partial("2026-12-11T00:00:00.000Z"),
          orderCoverage: partial("2026-12-11T00:00:00.000Z"),
        }),
      )

      render()
      await waitForTable()

      expect(
        container.querySelectorAll("[data-testid=ads-counted-from] p"),
      ).toHaveLength(1)
      expect(notice()).toContain("ads.attributed.countedFrom.all")
    })

    test("only the partly counted family has a line", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          orderCoverage: partial("2026-12-11T00:00:00.000Z"),
        }),
      )

      render()
      await waitForTable()

      expect(notice()).toContain("ads.attributed.countedFrom.orders")
      expect(notice()).not.toContain("countedFrom.conversations")
    })

    test("a family with nothing counted in the range says so", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          coverage: partial("2026-12-11T00:00:00.000Z"),
          orderCoverage: partial(null),
        }),
      )

      render()
      await waitForTable()

      expect(notice()).toContain("ads.attributed.countedFrom.conversations")
      expect(notice()).toContain("ads.attributed.notCountedRange.orders")
    })

    test("nothing counted for either family is one line", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          coverage: partial(null),
          orderCoverage: partial(null),
        }),
      )

      render()
      await waitForTable()

      expect(notice()).toBe("ads.attributed.notCountedRange.all")
    })

    test("an empty partly counted range is an empty report, not 'not counted'", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
          coverage: partial("2026-12-11T00:00:00.000Z"),
          orderCoverage: partial("2026-12-11T00:00:00.000Z"),
        }),
      )

      render()
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.time.empty.title"),
      )

      expect(container.textContent).not.toContain(
        "ads.attributed.notCountedTitle",
      )
    })

    test("an empty range where only orders are counted is an empty report", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
          coverage: partial(null),
          orderCoverage: {
            countedSince: "2026-12-01T00:00:00.000Z",
            complete: true,
            countedFrom: ATTRIBUTED_RANGE.from,
          },
        }),
      )

      render()
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.time.empty.title"),
      )
    })

    test("an empty range where nothing is counted says it is not counted", async () => {
      mocks.getAttributedAds.mockResolvedValue(
        attributedReport({
          rows: [],
          totalCount: 0,
          pageCount: 0,
          statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
          coverage: partial(null),
          orderCoverage: partial(null),
        }),
      )

      render()
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.attributed.notCountedTitle",
        ),
      )
    })
  })
})
