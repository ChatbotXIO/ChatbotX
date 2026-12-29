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
  listDismissedAdvice: vi.fn(),
  dismissAdvice: vi.fn(),
  restoreAdvice: vi.fn(),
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
      stageChange: vi.fn(),
      listStagedChanges: vi.fn(),
      getEntityRecommendations: mocks.getEntityRecommendations,
      getAttributedAds: mocks.getAttributedAds,
      listDismissedAdvice: mocks.listDismissedAdvice,
      dismissAdvice: mocks.dismissAdvice,
      restoreAdvice: mocks.restoreAdvice,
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
    mocks.listDismissedAdvice.mockResolvedValue({ dismissed: [] })
    mocks.dismissAdvice.mockResolvedValue({ dismissed: true })
    mocks.restoreAdvice.mockResolvedValue({ restored: true })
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

  const headers = () =>
    Array.from(document.querySelectorAll("th")).map((th) => th.textContent)

  test("a member without the ads permission sees no switch, no checkbox and no empty On/off column", () => {
    render(false)
    expect(switches()).toHaveLength(0)
    expect(document.querySelectorAll("[role=checkbox]")).toHaveLength(0)
    expect(headers()).not.toContain("ads.entity.statusColumn")
  })

  test("no switch for a network this API cannot change (capability alone is not enough), and no On/off column", () => {
    render(true, reportOf({ networkCapabilities: CAPABILITIES }))
    expect(switches()).toHaveLength(0)
    expect(headers()).not.toContain("ads.entity.statusColumn")
  })

  test("the On/off column shows when a row can be switched", () => {
    render(true)
    expect(headers()).toContain("ads.entity.statusColumn")
  })

  const boxes = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[role=checkbox]"))
  const selectAllBox = () => boxes()[0]

  test("the header checkbox selects every switchable row, skips a deleted one, and clears", async () => {
    const base = reportOf()
    render(
      true,
      reportOf({
        rows: [
          ...base.rows,
          attributedRow({
            key: "meta:333",
            adKey: "333",
            name: "Gone",
            networkData: networkData({
              configuredStatus: "DELETED",
              effectiveStatus: "DELETED",
              status: "deleted",
            }),
          }),
        ],
      }),
    )
    // 1 header + 2 switchable rows; the deleted row has no checkbox.
    expect(boxes()).toHaveLength(3)
    expect(selectAllBox()?.getAttribute("aria-label")).toBe("actions.selectAll")
    expect(selectAllBox()?.getAttribute("aria-checked")).toBe("false")

    await act(async () => selectAllBox()?.click())
    expect(container.textContent).toContain(
      'ads.entity.bulk.selected {"count":2}',
    )
    expect(selectAllBox()?.getAttribute("aria-checked")).toBe("true")

    await act(async () => selectAllBox()?.click())
    expect(container.textContent).not.toContain("ads.entity.bulk.selected")
    expect(selectAllBox()?.getAttribute("aria-checked")).toBe("false")
  })

  test("the header checkbox is half-ticked when only some rows are selected", async () => {
    render(true)
    await act(async () => boxes()[1]?.click())
    expect(selectAllBox()?.getAttribute("aria-checked")).toBe("mixed")
    await act(async () => selectAllBox()?.click())
    expect(container.textContent).toContain(
      'ads.entity.bulk.selected {"count":2}',
    )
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

  test("the answer shows until a report read after it arrives; then the report wins", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const show = (report: ReadyAdsAttributedAds) =>
      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <Harness canManage report={report} />
          </QueryClientProvider>,
        )
      })
    const readAt = (iso: string) =>
      reportOf().networkCoverage.map((entry) => ({ ...entry, dataAsOf: iso }))
    show(reportOf())
    await act(async () => switches()[0]?.click())
    await vi.waitFor(() =>
      expect(switches()[0]?.getAttribute("aria-checked")).toBe("false"),
    )

    // A report read before the answer (an older snapshot): the answer stays.
    show(reportOf({ networkCoverage: readAt("2026-01-01T00:00:00.000Z") }))
    expect(switches()[0]?.getAttribute("aria-checked")).toBe("false")

    // Someone turned it on again in Ads Manager; a later read shows it.
    show(
      reportOf({
        networkCoverage: readAt(new Date(Date.now() + 60_000).toISOString()),
      }),
    )
    expect(switches()[0]?.getAttribute("aria-checked")).toBe("true")
    // The answer's message and wait are kept.
    expect(container.textContent).toContain("ads.entity.result.updated")
  })

  test("turning on asks first; cancelling sends nothing", async () => {
    render(true)
    await act(async () => switches()[1]?.click())

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("ads.entity.confirm.title"),
    )
    // The question names the level's word, not "items".
    expect(document.body.textContent).toContain("ads.attributed.nouns.ad")
    expect(mocks.updateEntityStatus).not.toHaveBeenCalled()
    await act(async () => buttonWith("actions.cancel")?.click())
    expect(mocks.updateEntityStatus).not.toHaveBeenCalled()

    await act(async () => switches()[1]?.click())
    await act(async () => buttonWith("ads.entity.confirm.action")?.click())
    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          ids: ["222"],
          status: "active",
          confirmSpend: true,
        }),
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
    // boxes()[0] is the select-all header.
    await act(async () => boxes()[1]?.click())
    await act(async () => boxes()[2]?.click())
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

  test("a Google row switches like a Meta one: ENABLED reads as on, advice without text says so", async () => {
    const googleCan = CAPABILITIES.map((entry) =>
      entry.network === "google"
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
    mocks.getEntityRecommendations.mockResolvedValue({
      results: [
        {
          id: "21",
          adAccountId: "1234567890",
          state: "ready",
          recommendations: [
            {
              type: "KEYWORD",
              body: null,
              liftEstimate: null,
              url: "https://ads.google.com/x",
              objectIds: ["21"],
            },
          ],
        },
      ],
    })
    render(
      true,
      reportOf({
        level: "adSet",
        networkCapabilities: googleCan,
        rows: [
          attributedRow({
            key: "google:21",
            network: "google",
            adSetId: "21",
            networkData: networkData({
              configuredStatus: "ENABLED",
              effectiveStatus: null,
              status: "active",
            }),
          }),
        ],
      }),
    )
    expect(switches()).toHaveLength(1)
    expect(switches()[0]?.getAttribute("aria-checked")).toBe("true")
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        'ads.entity.advice.label {"count":1}',
      ),
    )
    await act(async () => switches()[0]?.click())
    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          network: "google",
          level: "adSet",
          ids: ["21"],
          status: "paused",
        },
        expect.anything(),
      ),
    )
  })

  test("a TikTok row switches too: ENABLE reads as on, a link-less advice item shows no link, DISABLE reads as off", async () => {
    const tiktokCan = [
      ...CAPABILITIES,
      {
        ...CAPABILITIES.filter((entry) => entry.network === "google")[0],
        network: "tiktok" as const,
        actions: { status: ["campaign", "adSet", "ad"] as const },
        operations: [
          "updateEntityStatus" as const,
          "getEntityRecommendations" as const,
        ],
      },
    ]
    mocks.getEntityRecommendations.mockResolvedValue({
      results: [
        {
          id: "21",
          adAccountId: "700",
          state: "ready",
          recommendations: [
            {
              type: "bid_and_budget:SUGGEST_BUDGET",
              body: null,
              liftEstimate: null,
              url: null,
              objectIds: ["21"],
            },
          ],
        },
      ],
    })
    render(
      true,
      reportOf({
        level: "adSet",
        networkCapabilities: tiktokCan,
        rows: [
          attributedRow({
            key: "tiktok:21",
            network: "tiktok",
            adSetId: "21",
            networkData: networkData({
              configuredStatus: "ENABLE",
              effectiveStatus: null,
              status: "active",
            }),
          }),
          attributedRow({
            key: "tiktok:22",
            network: "tiktok",
            adSetId: "22",
            networkData: networkData({
              configuredStatus: "DISABLE",
              effectiveStatus: null,
              status: "paused",
            }),
          }),
        ],
      }),
    )
    expect(switches().map((node) => node.getAttribute("aria-checked"))).toEqual(
      ["true", "false"],
    )
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        'ads.entity.advice.label {"count":1}',
      ),
    )
    // The item has no link to open.
    expect(container.querySelector("a[href]")).toBeNull()
    await act(async () => switches()[0]?.click())
    await vi.waitFor(() =>
      expect(mocks.updateEntityStatus).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          network: "tiktok",
          level: "adSet",
          ids: ["21"],
          status: "paused",
        },
        expect.anything(),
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

  describe("hiding advice", () => {
    const FRAGMENTATION = {
      id: "111",
      adAccountId: "act_9",
      state: "ready",
      recommendations: [
        {
          type: "FRAGMENTATION",
          body: "Merge similar ad sets",
          liftEstimate: null,
          url: null,
          objectIds: ["111"],
        },
      ],
    }

    test("a hidden item leaves the list and stays reachable under a hidden entry", async () => {
      mocks.getEntityRecommendations.mockResolvedValue({
        results: [FRAGMENTATION],
      })
      mocks.listDismissedAdvice.mockResolvedValue({
        dismissed: [
          {
            network: "meta",
            level: "ad",
            id: "111",
            adviceKey: "FRAGMENTATION",
            dismissedAt: "2026-12-27T00:00:00.000Z",
          },
        ],
      })
      render(true)

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          'ads.entity.advice.labelHidden {"count":1}',
        ),
      )
      expect(container.textContent).not.toContain(
        'ads.entity.advice.label {"count"',
      )
    })

    test("a member who manages ads hides an item (workspace, network, level, object and the network's own type); a read-only member is not offered it", async () => {
      mocks.getEntityRecommendations.mockResolvedValue({
        results: [FRAGMENTATION],
      })
      render(true)
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          'ads.entity.advice.label {"count":1}',
        ),
      )
      await act(async () =>
        container
          .querySelector<HTMLElement>('[aria-label^="ads.entity.advice.open"]')
          ?.click(),
      )
      const hide = Array.from(document.body.querySelectorAll("button")).find(
        (button) => button.textContent === "ads.entity.advice.hide",
      )
      await act(async () => hide?.click())

      await vi.waitFor(() =>
        expect(mocks.dismissAdvice).toHaveBeenCalledWith(
          {
            workspaceId: "ws-1",
            network: "meta",
            level: "ad",
            id: "111",
            adviceKey: "FRAGMENTATION",
          },
          expect.anything(),
        ),
      )
    })

    test("a member who cannot change ads is not offered the hide", async () => {
      mocks.getEntityRecommendations.mockResolvedValue({
        results: [FRAGMENTATION],
      })
      render(false)
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          'ads.entity.advice.label {"count":1}',
        ),
      )
      await act(async () =>
        container
          .querySelector<HTMLElement>('[aria-label^="ads.entity.advice.open"]')
          ?.click(),
      )

      expect(document.body.textContent).not.toContain("ads.entity.advice.hide")
    })
  })

  test("the same id on two networks keeps each network's own advice; an empty answer erases nothing", async () => {
    const bothCan = [
      ...META_CAN,
      {
        ...CAPABILITIES.filter((entry) => entry.network === "google")[0],
        network: "tiktok" as const,
        actions: { status: ["campaign", "adSet", "ad"] as const },
        operations: [
          "updateEntityStatus" as const,
          "getEntityRecommendations" as const,
        ],
      },
    ]
    mocks.getEntityRecommendations.mockImplementation(
      (input: { network: string }) =>
        Promise.resolve({
          results: [
            {
              id: "5",
              adAccountId: "9",
              state: "ready",
              recommendations:
                input.network === "meta"
                  ? [
                      {
                        type: "FRAGMENTATION",
                        body: "Merge",
                        liftEstimate: null,
                        url: null,
                        objectIds: ["5"],
                      },
                    ]
                  : [],
            },
          ],
        }),
    )
    render(
      false,
      reportOf({
        networkCapabilities: bothCan,
        rows: [
          attributedRow({ key: "meta:5", adKey: "5" }),
          attributedRow({ key: "tiktok:5", network: "tiktok", adKey: "5" }),
        ],
      }),
    )

    await vi.waitFor(() =>
      expect(mocks.getEntityRecommendations).toHaveBeenCalledTimes(2),
    )
    await vi.waitFor(() =>
      expect(
        container.textContent?.match(/ads\.entity\.advice\.label/g),
      ).toHaveLength(1),
    )
    const metaRow = Array.from(container.querySelectorAll("tr")).find((row) =>
      row.textContent?.includes("ads.entity.advice.label"),
    )
    expect(metaRow?.textContent).not.toContain("tiktok")
  })
})
