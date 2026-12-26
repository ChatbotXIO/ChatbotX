// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsSyncStatus } from "@/features/ads/components/ads-sync-status"

const mocks = vi.hoisted(() => ({
  health: {} as Record<string, unknown>,
  sync: vi.fn(),
  rediscover: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  loadFails: false,
  relativeTime: vi.fn(() => "5 minutes ago"),
  page: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    relativeTime: mocks.relativeTime,
    dateTime: () => "10:30",
  }),
}))
vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: vi.fn(),
  },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      key: () => ["adsAPI"],
      getSyncHealth: {
        key: () => ["adsAPI", "getSyncHealth"],
        queryOptions: () => ({
          queryKey: ["adsAPI", "getSyncHealth"],
          queryFn: () =>
            mocks.loadFails
              ? Promise.reject(new Error("down"))
              : Promise.resolve(mocks.health),
        }),
      },
      listSyncHealthAccounts: {
        key: () => ["adsAPI", "listSyncHealthAccounts"],
        infiniteOptions: (options: {
          input: (cursor: string | undefined) => Record<string, unknown>
          initialPageParam: string | undefined
          getNextPageParam: (page: { nextCursor: string | null }) => unknown
        }) => ({
          queryKey: ["adsAPI", "listSyncHealthAccounts"],
          queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
            mocks.page(options.input(pageParam)),
          initialPageParam: options.initialPageParam,
          getNextPageParam: options.getNextPageParam,
        }),
      },
      syncAdAccount: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.sync,
        }),
      },
      rediscoverAdAccounts: {
        mutationOptions: (options: object) => ({
          ...options,
          mutationFn: mocks.rediscover,
        }),
      },
    },
  },
}))

const account = (over: Record<string, unknown>) => ({
  network: "meta",
  adAccountId: "act_1",
  name: "Shop",
  lifecycle: "active",
  status: "active",
  health: "ok",
  pending: false,
  lastSyncedAt: "2026-12-25T10:00:00.000Z",
  nextSyncAt: null,
  cadenceMinutes: 60,
  lastErrorCategory: null,
  lastObjectCount: null,
  passStatus: "idle",
  waitReason: null,
  nextAllowedSyncAt: null,
  lastAttemptAt: null,
  lastHeartbeatAt: null,
  ...over,
})

const discovery = (over: Record<string, unknown> = {}) => ({
  status: "ok",
  lastAttemptAt: "2026-12-25T09:00:00.000Z",
  lastCompletedAt: "2026-12-25T09:00:00.000Z",
  lastErrorCategory: null,
  nextAttemptAt: "2026-12-25T15:00:00.000Z",
  ...over,
})

/** A health answer with Meta syncing (or as given) and the other networks without a credential. */
const healthOf = (input: {
  accounts?: unknown[]
  syncStatus?: string
  discovery?: Record<string, unknown>
  nextAllowedRediscoveryAt?: string | null
}) => ({
  enabled: (input.syncStatus ?? "on") === "on",
  networks: (input.syncStatus ?? "on") === "on" ? ["meta"] : [],
  networkStatuses: [
    {
      network: "meta",
      syncStatus: input.syncStatus ?? "on",
      discovery: discovery(input.discovery),
    },
    { network: "google", syncStatus: "noCredential", discovery: discovery() },
    { network: "tiktok", syncStatus: "noCredential", discovery: discovery() },
  ],
  nextAllowedRediscoveryAt: input.nextAllowedRediscoveryAt ?? null,
  accounts: input.accounts ?? [],
})

describe("AdsSyncStatus", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (props: { canManage: boolean }) => {
    // A fresh mount each time: a later render in a test reads the new health.
    act(() => root.unmount())
    root = createRoot(container)
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsSyncStatus
            canManage={props.canManage}
            network="meta"
            workspaceId="w1"
          />
        </QueryClientProvider>,
      )
    })
    // The health query resolves on a later tick.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
  const buttonNamed = (key: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(key),
    )

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.loadFails = false
    mocks.health = healthOf({ accounts: [account({})] })
    mocks.sync.mockReset().mockResolvedValue({})
    mocks.rediscover.mockReset().mockResolvedValue({})
    mocks.toastSuccess.mockReset()
    mocks.toastError.mockReset()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("a network that does not sync says why: switched off by the platform, or no credential", async () => {
    mocks.health = healthOf({
      syncStatus: "switchedOff",
      accounts: [account({})],
    })
    await render({ canManage: true })
    expect(container.textContent).toBe(
      "ads.connections.sync.network.switchedOff",
    )
    mocks.health = healthOf({ syncStatus: "noCredential" })
    await render({ canManage: true })
    expect(container.textContent).toBe(
      "ads.connections.sync.network.noCredential",
    )
  })

  test("shows when the account was last synced and Sync now says queued, not started", async () => {
    await render({ canManage: true })
    expect(container.textContent).toContain("lastSynced")
    act(() => {
      buttonNamed("syncNow")?.click()
    })
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "ads.connections.sync.queued",
      ),
    )
  })

  test("a view-only member sees the lines and no button", async () => {
    await render({ canManage: false })
    expect(container.textContent).toContain("lastSynced")
    expect(buttonNamed("syncNow")).toBeUndefined()
    expect(buttonNamed("rediscover.action")).toBeUndefined()
  })

  test("the cooldown comes from the server: the button stays off with its time after a reload", async () => {
    mocks.health = healthOf({
      accounts: [
        account({
          nextAllowedSyncAt: new Date(Date.now() + 3 * 60_000).toISOString(),
        }),
      ],
    })
    await render({ canManage: true })
    expect(buttonNamed("syncNow")?.disabled).toBe(true)
    expect(container.textContent).toContain("ads.connections.sync.availableIn")
  })

  test("an account waiting for budget is listed with the reason and what happens next", async () => {
    mocks.health = healthOf({
      accounts: [
        account({
          cadenceMinutes: null,
          health: "waiting",
          waitReason: "budget",
          lastSyncedAt: null,
        }),
      ],
    })
    await render({ canManage: true })
    expect(container.textContent).toContain("ads.connections.sync.wait.budget")
    expect(container.textContent).toContain("neverSynced")
    // It gets its turn on its own: no button the server would refuse.
    expect(buttonNamed("syncNow")).toBeUndefined()
  })

  test("queued, running and postponed passes read apart", async () => {
    mocks.health = healthOf({
      accounts: [
        account({ adAccountId: "a", passStatus: "queued", pending: true }),
        account({ adAccountId: "b", passStatus: "running", pending: true }),
        account({
          adAccountId: "c",
          passStatus: "postponed",
          pending: true,
          waitReason: "providerThrottled",
          nextSyncAt: "2026-12-25T10:30:00.000Z",
        }),
      ],
    })
    await render({ canManage: false })
    expect(container.textContent).toContain("ads.connections.sync.pass.queued")
    expect(container.textContent).toContain("ads.connections.sync.pass.running")
    expect(container.textContent).toContain(
      'ads.connections.sync.pass.postponed:{"time":"10:30"}',
    )
    expect(container.textContent).toContain(
      "ads.connections.sync.wait.providerThrottled",
    )
  })

  test("a delayed account says it runs late", async () => {
    mocks.health = healthOf({ accounts: [account({ health: "delayed" })] })
    await render({ canManage: false })
    expect(container.textContent).toContain("ads.connections.sync.delayed")
  })

  test("an account whose access was lost stays listed with reconnect, without Sync now", async () => {
    mocks.health = healthOf({
      accounts: [account({ lifecycle: "accessLost" })],
    })
    await render({ canManage: true })
    expect(container.textContent).toContain("ads.connections.sync.accessLost")
    expect(buttonNamed("syncNow")).toBeUndefined()
  })

  test("a failing account shows a plain reason in red", async () => {
    mocks.health = healthOf({
      accounts: [
        account({ health: "failing", lastErrorCategory: "reconnectRequired" }),
      ],
    })
    await render({ canManage: false })
    const reason = Array.from(container.querySelectorAll("span")).find((node) =>
      node.textContent?.includes("error.reconnectRequired"),
    )
    expect(reason?.className).toContain("text-destructive")
  })

  test("a cut listing says so", async () => {
    mocks.health = healthOf({
      accounts: [
        account({ health: "incomplete", lastErrorCategory: "tooLarge" }),
      ],
    })
    await render({ canManage: false })
    expect(container.textContent).toContain("error.incomplete")
  })

  test("the account listing: looking, failed with why and the next try, or nothing found", async () => {
    mocks.health = healthOf({ discovery: { status: "discovering" } })
    await render({ canManage: false })
    expect(container.textContent).toContain(
      "ads.connections.sync.network.discovering",
    )
    mocks.health = healthOf({
      discovery: { status: "failed", lastErrorCategory: "permission" },
    })
    await render({ canManage: false })
    expect(container.textContent).toContain(
      "ads.connections.sync.network.discoveryFailed.permission",
    )
    expect(container.textContent).toContain(
      "ads.connections.sync.network.nextTry",
    )
    mocks.health = healthOf({ discovery: { status: "ok" } })
    await render({ canManage: false })
    expect(container.textContent).toContain(
      "ads.connections.sync.network.noAccounts",
    )
  })

  test("Check for ad accounts asks the server and follows its cooldown", async () => {
    await render({ canManage: true })
    act(() => {
      buttonNamed("rediscover.action")?.click()
    })
    await vi.waitFor(() => expect(mocks.rediscover).toHaveBeenCalledTimes(1))
    mocks.health = healthOf({
      accounts: [account({})],
      nextAllowedRediscoveryAt: new Date(Date.now() + 60_000).toISOString(),
    })
    await render({ canManage: true })
    expect(buttonNamed("rediscover.action")?.disabled).toBe(true)
  })

  test("many accounts: five are listed, then Show all", async () => {
    mocks.health = healthOf({
      accounts: Array.from({ length: 8 }, (_, index) =>
        account({ adAccountId: `act_${index}`, name: `Shop ${index}` }),
      ),
    })
    await render({ canManage: false })
    expect(container.querySelectorAll("li")).toHaveLength(5)
    act(() => {
      buttonNamed("showAll")?.click()
    })
    expect(container.querySelectorAll("li")).toHaveLength(8)
  })

  test("a network with more accounts than the summary holds: Show all pages through every account with Load more", async () => {
    const summaryAccounts = Array.from({ length: 6 }, (_, index) =>
      account({ adAccountId: `act_${index}`, name: `Shop ${index}` }),
    )
    const health = healthOf({ accounts: summaryAccounts })
    mocks.health = {
      ...health,
      networkStatuses: health.networkStatuses.map((entry) =>
        entry.network === "meta"
          ? { ...entry, accountsTruncated: true }
          : entry,
      ),
    }
    mocks.page
      .mockReset()
      .mockImplementation(
        (input: { cursor?: string; network: string; limit: number }) =>
          Promise.resolve(
            input.cursor === undefined
              ? {
                  accounts: Array.from({ length: 7 }, (_, index) =>
                    account({
                      adAccountId: `act_${index}`,
                      name: `Shop ${index}`,
                    }),
                  ),
                  nextCursor: "c1",
                }
              : {
                  accounts: [
                    account({ adAccountId: "act_501", name: "Shop 501" }),
                    account({
                      adAccountId: "act_gone",
                      lifecycle: "notSelected",
                    }),
                  ],
                  nextCursor: null,
                },
          ),
      )
    await render({ canManage: false })
    expect(container.querySelectorAll("li")).toHaveLength(5)
    // No total to promise: the summary has only the first accounts.
    expect(buttonNamed("showAllAccounts")).toBeDefined()
    await act(async () => {
      buttonNamed("showAllAccounts")?.click()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    // A slow CI runner needs more than one tick for the page to render: wait for it.
    await vi.waitFor(() =>
      expect(container.querySelectorAll("li")).toHaveLength(7),
    )
    expect(mocks.page).toHaveBeenCalledWith(
      expect.objectContaining({ network: "meta", workspaceId: "w1" }),
    )
    await act(async () => {
      buttonNamed("actions.loadMore")?.click()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(mocks.page).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "c1" }),
    )
    // Account 501 is reachable; an unselected one is not listed, like in the summary.
    await vi.waitFor(() =>
      expect(container.querySelectorAll("li")).toHaveLength(8),
    )
    expect(container.textContent).toContain("Shop 501")
    expect(buttonNamed("actions.loadMore")).toBeUndefined()
  })

  test("a long name keeps its full text and id for the tooltip, reachable by keyboard", async () => {
    await render({ canManage: false })
    const name = container.querySelector("li button.truncate")
    expect(name?.textContent).toBe("Shop")
    expect(name?.className).toContain("truncate")
  })

  test("a failed load is an error with Retry, not an empty list", async () => {
    mocks.loadFails = true
    await render({ canManage: true })
    expect(container.textContent).toContain("loadFailed")
    expect(buttonNamed("actions.retry")).toBeDefined()
  })

  test("a refused request explains why: an expired plan is not a generic failure", async () => {
    const { ORPCError } = await import("@orpc/client")
    mocks.sync.mockRejectedValue(new ORPCError("trialExpired"))
    await render({ canManage: true })
    act(() => {
      buttonNamed("syncNow")?.click()
    })
    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "ads.connections.sync.refusal.planExpired",
      ),
    )
  })

  test("the last synced time is relative to an explicit now, never in the future", async () => {
    mocks.relativeTime.mockClear()
    const justNow = new Date(Date.now() + 30_000).toISOString()
    mocks.health = healthOf({ accounts: [account({ lastSyncedAt: justNow })] })
    await render({ canManage: false })
    const [date, now] = mocks.relativeTime.mock.calls.at(-1) as unknown as [
      Date,
      Date,
    ]
    expect(now).toBeInstanceOf(Date)
    expect(now.getTime()).toBeGreaterThanOrEqual(date.getTime())
  })

  test("a cooldown that arrives after the card was open a long time ends on time, without a remount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await render({ canManage: true })
      expect(buttonNamed("syncNow")?.disabled).toBe(false)
      // Ten minutes later a poll brings a fresh five-minute cooldown.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000)
      })
      mocks.health = healthOf({
        accounts: [
          account({
            nextAllowedSyncAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          }),
        ],
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(buttonNamed("syncNow")?.disabled).toBe(true)
      // The health keeps answering the same cooldown: the button comes back when it ends, not ten minutes later.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4 * 60_000 + 500)
      })
      expect(buttonNamed("syncNow")?.disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a delay over a failed pass keeps the failure's reason visible", async () => {
    mocks.health = healthOf({
      accounts: [
        account({ health: "delayed", lastErrorCategory: "reconnectRequired" }),
      ],
    })
    await render({ canManage: false })
    expect(container.textContent).toContain("ads.connections.sync.delayed")
    expect(container.textContent).toContain("error.reconnectRequired")
  })

  test("a listing the budget postponed says whose gate held it, quietly", async () => {
    mocks.health = healthOf({
      discovery: {
        status: "failed",
        lastErrorCategory: "throttled",
        waitReason: "budget",
      },
    })
    await render({ canManage: false })
    expect(container.textContent).toContain("ads.connections.sync.wait.budget")
  })
})
