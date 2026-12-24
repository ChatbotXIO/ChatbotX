// @vitest-environment jsdom

import type { ReadyAdsAttributedAds } from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAttributedTable } from "@/features/ads/components/ads-attributed-table"
import { useAdsEntityControls } from "@/features/ads/hooks/use-ads-entity-controls"
import {
  attributedReport,
  attributedRow,
  CAPABILITIES,
  networkData,
} from "./helpers/ads-attributed-fixtures"

// The switches, the bulk bar, the confirmation before turning on and the
// advice of the Ads table (stage 1 PR 7, #bat, #hang-loat, #cai-thien).

const mocks = vi.hoisted(() => ({
  updateEntityStatus: vi.fn(),
  getEntityRecommendations: vi.fn(),
  getAttributedAds: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      updateEntityStatus: mocks.updateEntityStatus,
      getEntityRecommendations: mocks.getEntityRecommendations,
      getAttributedAds: mocks.getAttributedAds,
    },
  },
}))

/** Meta with the status action at every level and both handlers. */
const META_CAN = CAPABILITIES.map((entry) =>
  entry.network === "meta"
    ? {
        ...entry,
        actions: { status: ["campaign", "adSet", "ad"] as const },
        operations: [
          "updateEntityStatus" as const,
          "getEntityRecommendations" as const,
        ],
      }
    : entry,
)

const reportOf = (patch: Partial<ReadyAdsAttributedAds> = {}) =>
  attributedReport({
    networkCapabilities: META_CAN,
    rows: [
      attributedRow(),
      attributedRow({
        key: "meta:222",
        adKey: "222",
        name: "Winter",
        networkData: networkData({
          configuredStatus: "PAUSED",
          effectiveStatus: "PAUSED",
          status: "paused",
        }),
      }),
    ],
    ...patch,
  })

function Harness({
  canManage,
  report,
}: {
  canManage: boolean
  report: ReadyAdsAttributedAds
}) {
  const controls = useAdsEntityControls({
    workspaceId: "ws-1",
    report,
    canManage,
  })
  return (
    <AdsAttributedTable
      columns={["closed"]}
      currencies={["USD"]}
      entityControls={controls}
      network={null}
      noRows={null}
      onDrill={() => undefined}
      onSort={() => undefined}
      report={report}
      sort={{ key: "closedOrders", direction: "desc" }}
    />
  )
}

describe("Ads entity controls", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal("PointerEvent", MouseEvent)
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.getEntityRecommendations.mockResolvedValue({ results: [] })
    mocks.updateEntityStatus.mockImplementation(
      (input: { ids: string[]; status: string }) =>
        Promise.resolve({
          results: input.ids.map((id) => ({
            id,
            outcome: "updated",
            adAccountId: "act_9",
            configuredStatus: input.status === "active" ? "ACTIVE" : "PAUSED",
            effectiveStatus: input.status === "active" ? "ACTIVE" : "PAUSED",
            retryAfterSeconds: 30,
          })),
        }),
    )
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (canManage: boolean, report = reportOf()) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness canManage={canManage} report={report} />
        </QueryClientProvider>,
      )
    })
  }
  const switches = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[role=switch]"))
  const buttonWith = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(text),
    )

  test("a member without the ads permission sees no switch and no checkbox", () => {
    render(false)
    expect(switches()).toHaveLength(0)
    expect(document.querySelectorAll("[role=checkbox]")).toHaveLength(0)
  })

  test("no switch for a network this API cannot change (capability alone is not enough)", () => {
    render(true, reportOf({ networkCapabilities: CAPABILITIES }))
    expect(switches()).toHaveLength(0)
  })

  test("turning off goes at once; the row says the result and how long to wait", async () => {
    render(true)
    expect(switches()).toHaveLength(2)
    await act(async () => switches()[0]?.click())

    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          network: "meta",
          level: "ad",
          ids: ["111"],
          status: "paused",
        },
        expect.anything(),
      ),
    )
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.entity.result.updated"),
    )
    expect(container.textContent).toContain('ads.entity.wait {"seconds":30}')
    expect(switches()[0]?.getAttribute("aria-checked")).toBe("false")
  })

  test("turning on asks first; cancelling sends nothing", async () => {
    render(true)
    await act(async () => switches()[1]?.click())

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("ads.entity.confirm.title"),
    )
    expect(mocks.updateEntityStatus).not.toHaveBeenCalled()
    await act(async () => buttonWith("actions.cancel")?.click())
    expect(mocks.updateEntityStatus).not.toHaveBeenCalled()

    await act(async () => switches()[1]?.click())
    await act(async () => buttonWith("ads.entity.confirm.action")?.click())
    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        expect.objectContaining({ ids: ["222"], status: "active" }),
        expect.anything(),
      ),
    )
  })

  test("the bulk bar sends the chosen rows in one call, with a result per row", async () => {
    mocks.updateEntityStatus.mockResolvedValue({
      results: [
        {
          id: "111",
          outcome: "updated",
          adAccountId: "act_9",
          configuredStatus: "PAUSED",
          effectiveStatus: "PAUSED",
        },
        {
          id: "222",
          outcome: "rejected",
          adAccountId: null,
          configuredStatus: null,
          effectiveStatus: null,
          code: "permissionMissing",
        },
      ],
    })
    render(true)
    const boxes = Array.from(
      document.querySelectorAll<HTMLElement>("[role=checkbox]"),
    )
    await act(async () => boxes[0]?.click())
    await act(async () => boxes[1]?.click())
    expect(container.textContent).toContain(
      'ads.entity.bulk.selected {"count":2}',
    )

    await act(async () => buttonWith("ads.entity.bulk.turnOff")?.click())

    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        expect.objectContaining({ ids: ["111", "222"], status: "paused" }),
        expect.anything(),
      ),
    )
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "ads.entity.code.permissionMissing",
      ),
    )
  })

  test("advice shows only on rows the network sent advice for", async () => {
    mocks.getEntityRecommendations.mockResolvedValue({
      results: [
        {
          id: "111",
          adAccountId: "act_9",
          state: "ready",
          recommendations: [
            {
              type: "FRAGMENTATION",
              body: "Merge similar ad sets",
              liftEstimate: "Up to 3% more Traffic",
              url: "https://adsmanager.facebook.com/x",
              objectIds: ["111"],
            },
          ],
        },
        {
          id: "222",
          adAccountId: "act_9",
          state: "ready",
          recommendations: [],
        },
      ],
    })
    render(false)

    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        'ads.entity.advice.label {"count":1}',
      ),
    )
    expect(
      container.textContent?.match(/ads\.entity\.advice\.label/g),
    ).toHaveLength(1)
    expect(mocks.getEntityRecommendations).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        network: "meta",
        level: "ad",
        ids: ["111", "222"],
      },
      expect.anything(),
    )
  })
})
