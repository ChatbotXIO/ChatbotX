// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type InsightsRequest = { adAccountId: string; adIds: string[] }
type InsightsQueryState = {
  data?: { byAdId: Map<string, unknown>; isPartial: boolean }
  isError: boolean
  isLoading: boolean
}

const mocks = vi.hoisted(() => ({
  getMessagingAdsInsights: vi.fn(),
  insightsQueryFn: undefined as undefined | (() => Promise<unknown>),
  insightsState: { isError: false, isLoading: false } as InsightsQueryState,
  rows: [] as { adAccountId: string; metaAdId: string | null }[],
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryFn?: () => Promise<unknown> }) => {
    if (options.queryFn) {
      mocks.insightsQueryFn = options.queryFn
      return mocks.insightsState
    }
    return { data: { data: mocks.rows }, isLoading: false }
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ executeAsync: vi.fn(), isPending: false }),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsCampaignAPI: { getMessagingAdsInsights: mocks.getMessagingAdsInsights },
  },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      listMessagingAds: { queryOptions: () => ({}), key: () => ["list"] },
      getMessagingAdsInsights: { key: () => ["insights"] },
    },
  },
}))
vi.mock("@/features/ads-campaign/actions/connect.action", () => ({
  connectMessagingAdsAction: { bind: () => ({}) },
  connectPartnershipAdsAction: { bind: () => ({}) },
}))
vi.mock("@/features/ads-campaign/actions/disconnect.action", () => ({
  disconnectMessagingAdsAction: { bind: () => ({}) },
}))
vi.mock("@/features/ads-campaign/components/campaign-list-table", () => ({
  CampaignListTable: () => null,
}))
vi.mock(
  "@/features/ads-campaign/components/create-ad-wizard/create-ad-wizard-dialog",
  () => ({ CreateAdWizardDialog: () => null }),
)
vi.mock("@/features/common/components/disconnect-integration-dialog", () => ({
  DisconnectIntegrationDialog: () => null,
}))
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
}))

const { MessagingAdsBox } = await import(
  "@/features/ads-campaign/components/messaging-ads-box"
)

const ACCOUNT_COUNT = 6
const rowsAcrossAccounts = () =>
  Array.from({ length: ACCOUNT_COUNT }, (_, index) => ({
    adAccountId: `act_${index}`,
    metaAdId: `ad-${index}`,
  }))
const insight = (adId: string) => ({ adId })

let container: HTMLDivElement
let root: Root
const render = () =>
  act(() => {
    root.render(
      <MessagingAdsBox
        channel="messenger"
        initialConnectionState={{ connected: true, reconnectNeeded: false }}
        integrationId="im-1"
        workspaceId="ws-1"
      />,
    )
  })

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  mocks.insightsQueryFn = undefined
  mocks.insightsState = { isError: false, isLoading: false }
  mocks.rows = rowsAcrossAccounts()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("Click to Message Ads box — performance figures", () => {
  test("loads every ad account, at most three at once", async () => {
    let inFlight = 0
    let maxInFlight = 0
    mocks.getMessagingAdsInsights.mockImplementation(
      async (input: InsightsRequest) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 0))
        inFlight -= 1
        return { data: input.adIds.map(insight) }
      },
    )
    render()

    const result = await mocks.insightsQueryFn?.()

    expect(mocks.getMessagingAdsInsights).toHaveBeenCalledTimes(ACCOUNT_COUNT)
    expect(maxInFlight).toBe(3)
    expect(result).toEqual({
      byAdId: new Map(
        rowsAcrossAccounts().map((row) => [
          row.metaAdId,
          insight(row.metaAdId),
        ]),
      ),
      isPartial: false,
    })
  })

  test("keeps the ad accounts that loaded when another one fails", async () => {
    mocks.getMessagingAdsInsights.mockImplementation(
      (input: InsightsRequest) =>
        input.adAccountId === "act_2"
          ? Promise.reject(new Error("Meta is throttling this ad account"))
          : Promise.resolve({ data: input.adIds.map(insight) }),
    )
    render()

    const result = (await mocks.insightsQueryFn?.()) as {
      byAdId: Map<string, unknown>
      isPartial: boolean
    }

    expect(result.isPartial).toBe(true)
    expect(result.byAdId.has("ad-2")).toBe(false)
    expect(result.byAdId.size).toBe(ACCOUNT_COUNT - 1)
  })

  test("an ad account with no figures yet still counts as loaded when another fails", async () => {
    mocks.getMessagingAdsInsights.mockImplementation(
      (input: InsightsRequest) =>
        input.adAccountId === "act_0"
          ? Promise.resolve({ data: [] })
          : Promise.reject(new Error("Meta is throttling this ad account")),
    )
    render()

    const result = await mocks.insightsQueryFn?.()

    expect(result).toEqual({ byAdId: new Map(), isPartial: true })
  })

  test("fails the load when every ad account fails, so it is retried", async () => {
    const error = new Error("Meta is unavailable")
    mocks.getMessagingAdsInsights.mockRejectedValue(error)
    render()

    await expect(mocks.insightsQueryFn?.()).rejects.toBe(error)
  })

  test.each([
    ["some ad accounts failed", { isPartial: true, isError: false }],
    ["every ad account failed", { isPartial: false, isError: true }],
  ])("warns that figures are missing when %s", (_, state) => {
    mocks.insightsState = {
      data: state.isError
        ? undefined
        : { byAdId: new Map(), isPartial: state.isPartial },
      isError: state.isError,
      isLoading: false,
    }
    render()

    expect(container.textContent).toContain(
      "adsCampaign.insights.partialFailure",
    )
  })

  test("shows no warning when every ad account loaded", () => {
    mocks.insightsState = {
      data: { byAdId: new Map(), isPartial: false },
      isError: false,
      isLoading: false,
    }
    render()

    expect(container.textContent).not.toContain(
      "adsCampaign.insights.partialFailure",
    )
  })
})
