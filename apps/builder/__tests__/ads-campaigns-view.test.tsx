// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsCampaignsView } from "@/features/ads/components/ads-campaigns-view"

// The Campaigns tab's states: what it says before the first sync, while the
// accounts are being listed, when truly empty, when loading or failing, and
// that it reads the list again when a sync ends.
const mocks = vi.hoisted(() => ({
  tree: vi.fn(),
  health: {} as Record<string, unknown>,
  /** When set, the health read waits for it. */
  healthGate: null as Promise<unknown> | null,
  hasFilters: false,
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => "Dec 1, 2026" }),
  useLocale: () => "en",
}))
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode
    href: string
  }) => <a href={href}>{children}</a>,
}))
// The views menu has its own queries; this suite is about the list's states.
vi.mock("@/features/ads/components/ads-campaigns-views-menu", () => ({
  AdsCampaignsViewsMenu: () => null,
}))
vi.mock("@/features/ads/hooks/use-ads-campaigns-scope", () => ({
  useAdsCampaignsScope: () => ({
    params: {
      level: "campaign",
      network: null,
      adAccountId: null,
      status: null,
      q: mocks.hasFilters ? "summer" : null,
      sort: "name",
      dir: "asc",
      page: 1,
      perPage: 25,
    },
    visibleColumns: [
      "status",
      "budget",
      "spendCap",
      "schedule",
      "bid",
      "review",
      "lastSynced",
    ],
    hasFilters: mocks.hasFilters,
    input: {
      level: "campaign",
      sort: "name",
      direction: "asc",
      page: 1,
      perPage: 25,
    },
    setLevel: vi.fn(),
    setNetwork: vi.fn(),
    setAdAccountId: vi.fn(),
    setStatus: vi.fn(),
    setSearch: vi.fn(),
    sortBy: vi.fn(),
    setPage: vi.fn(),
    clearFilters: vi.fn(),
  }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      listCampaignTree: {
        key: () => ["adsAPI", "listCampaignTree"],
        queryOptions: () => ({
          queryKey: ["adsAPI", "listCampaignTree", "list"],
          queryFn: () => mocks.tree(),
        }),
        infiniteOptions: () => ({
          queryKey: ["adsAPI", "listCampaignTree", "children"],
          queryFn: () =>
            Promise.resolve({ rows: [], total: 0, page: 1, perPage: 50 }),
          initialPageParam: 1,
          getNextPageParam: () => undefined,
        }),
      },
      previewChange: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      updateEntity: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      stageChange: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
      listStagedChanges: {
        key: () => ["adsAPI", "listStagedChanges"],
        queryOptions: () => ({
          queryKey: ["adsAPI", "listStagedChanges"],
          queryFn: () => Promise.resolve({ items: [], nextCursor: null }),
        }),
      },
      getSyncHealth: {
        key: () => ["adsAPI", "getSyncHealth"],
        queryOptions: () => ({
          queryKey: ["adsAPI", "getSyncHealth"],
          queryFn: () => mocks.healthGate ?? Promise.resolve(mocks.health),
        }),
      },
    },
  },
}))

const metaAccount = {
  id: "1",
  network: "meta",
  adAccountId: "act_1",
  name: "Shop",
  currency: "USD",
  timezone: "UTC",
  lifecycle: "active",
}
const treePage = (over: Record<string, unknown>) => ({
  rows: [],
  total: 0,
  page: 1,
  perPage: 25,
  accounts: [],
  ...over,
})
const healthAccount = (over: Record<string, unknown> = {}) => ({
  network: "meta",
  adAccountId: "act_1",
  health: "ok",
  pending: false,
  lastSyncedAt: "2026-12-26T10:00:00.000Z",
  ...over,
})
const healthOf = (
  accounts: unknown[],
  discovery: "ok" | "discovering" | "failed" = "ok",
) => ({
  accounts,
  networkStatuses: [
    {
      network: "meta",
      syncStatus: "on",
      discovery: { status: discovery, lastCompletedAt: null },
    },
  ],
})
const campaignRow = {
  id: "10",
  level: "campaign",
  network: "meta",
  key: "c1",
  name: "Summer sale",
  status: "active",
  configuredStatus: null,
  effectiveStatus: null,
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  presence: "listed",
  lastSyncedAt: "2026-12-26T10:00:00.000Z",
  providerCreatedAt: null,
  providerUpdatedAt: null,
  account: metaAccount,
  campaignKey: null,
  adSetKey: null,
  settings: null,
  childCounts: { adSets: 0, ads: 0 },
}

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient

const render = async () => {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AdsCampaignsView
          canManage
          canSeeActors={false}
          userId="u1"
          workspaceId="w1"
        />
      </QueryClientProvider>,
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}
const text = () => container.textContent ?? ""

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  mocks.tree.mockReset()
  mocks.hasFilters = false
  mocks.healthGate = null
  mocks.health = healthOf([healthAccount()])
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("AdsCampaignsView states", () => {
  test("before the first read of an account it says the copy is being made, even with a filter on", async () => {
    mocks.tree.mockResolvedValue(treePage({ accounts: [metaAccount] }))
    mocks.health = healthOf([
      healthAccount({ lastSyncedAt: null, pending: true }),
    ])
    mocks.hasFilters = true

    await render()

    expect(text()).toContain("ads.campaigns.firstSync.title")
    expect(text()).not.toContain("ads.attributed.noMatch")
    expect(text()).not.toContain("ads.campaigns.empty.title")
  })

  test("while the accounts are still being listed an empty list is not 'no campaigns'", async () => {
    mocks.tree.mockResolvedValue(treePage({}))
    mocks.health = healthOf([], "discovering")

    await render()

    expect(text()).toContain("ads.campaigns.firstSync.title")
    expect(text()).not.toContain("ads.campaigns.empty.title")
  })

  test("truly empty (nothing to wait for) says so and offers the connections page", async () => {
    mocks.tree.mockResolvedValue(treePage({}))
    mocks.health = healthOf([])

    await render()

    expect(text()).toContain("ads.campaigns.empty.title")
    expect(
      container.querySelector('a[href="/space/w1/ads/connections"]'),
    ).not.toBeNull()
  })

  test("with a filter on and the sync still unknown, an empty answer waits instead of saying 'no match'", async () => {
    mocks.tree.mockResolvedValue(treePage({ accounts: [metaAccount] }))
    mocks.healthGate = new Promise(() => undefined)
    mocks.hasFilters = true

    await render()

    expect(
      container.querySelector('[data-testid="ads-campaigns-skeleton"]'),
    ).not.toBeNull()
    expect(text()).not.toContain("ads.attributed.noMatch")
    expect(text()).not.toContain("ads.campaigns.empty.title")
  })

  test("accounts that could not be listed are a problem to fix, not 'no campaigns yet'", async () => {
    mocks.tree.mockResolvedValue(treePage({}))
    mocks.health = healthOf([], "failed")

    await render()

    expect(text()).not.toContain("ads.campaigns.empty.title")
    expect(text()).toContain("ads.campaigns.error.title")
    expect(text()).toContain("ads.campaigns.attention")
  })

  test("a filter with no match says so with a way to clear it", async () => {
    mocks.tree.mockResolvedValue(treePage({ accounts: [metaAccount] }))
    mocks.hasFilters = true

    await render()

    expect(text()).toContain("ads.attributed.noMatch")
    expect(text()).not.toContain("ads.campaigns.empty.title")
  })

  test("loading shows the skeleton only, no empty or no-match text", () => {
    mocks.tree.mockReturnValue(new Promise(() => undefined))

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsCampaignsView
            canManage
            canSeeActors={false}
            userId="u1"
            workspaceId="w1"
          />
        </QueryClientProvider>,
      )
    })

    expect(
      container.querySelector('[data-testid="ads-campaigns-skeleton"]'),
    ).not.toBeNull()
    expect(text()).not.toContain("ads.campaigns.empty.title")
    expect(text()).not.toContain("ads.attributed.noMatch")
    expect(text()).not.toContain("ads.campaigns.firstSync.title")
  })

  test("a failed read shows the error with a retry, not an empty list", async () => {
    mocks.tree.mockRejectedValue(new Error("down"))

    await render()

    expect(text()).toContain("ads.campaigns.error.title")
    expect(text()).toContain("ads.time.error.retry")
    expect(text()).not.toContain("ads.campaigns.empty.title")
  })

  test("a stale account keeps its rows and adds a notice", async () => {
    mocks.tree.mockResolvedValue(
      treePage({ rows: [campaignRow], total: 1, accounts: [metaAccount] }),
    )
    mocks.health = healthOf([healthAccount({ health: "failing" })])

    await render()

    expect(text()).toContain("Summer sale")
    expect(text()).toContain("ads.campaigns.attention")
  })

  test("when a sync ends the list is read again and the first-sync message goes away", async () => {
    mocks.tree
      .mockResolvedValueOnce(treePage({ accounts: [metaAccount] }))
      .mockResolvedValue(
        treePage({ rows: [campaignRow], total: 1, accounts: [metaAccount] }),
      )
    mocks.health = healthOf([
      healthAccount({ lastSyncedAt: null, pending: true }),
    ])
    await render()
    expect(text()).toContain("ads.campaigns.firstSync.title")
    expect(mocks.tree).toHaveBeenCalledTimes(1)

    mocks.health = healthOf([healthAccount()])
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["adsAPI", "getSyncHealth"],
      })
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(mocks.tree).toHaveBeenCalledTimes(2)
    expect(text()).toContain("Summer sale")
    expect(text()).not.toContain("ads.campaigns.firstSync.title")
  })
})
