import { vi } from "vitest"

// ---------------------------------------------------------------------------
// The fakes every Ads report test shares: an in-memory Redis that honours TTLs
// (so fake timers move it), a stale-while-revalidate cache without freshness,
// the Meta readers, the conversation counts and the reporting sources. A test
// file mocks the modules with the `*Module` factories below, e.g.
//   vi.mock("@chatbotx.io/redis", async () => (await import("./helpers/ads-report-harness")).redisModule)
// and calls `resetAdsReportMocks()` before each test.
// ---------------------------------------------------------------------------

export class ReadOutcome extends Error {
  outcome: Record<string, unknown>
  constructor(outcome: Record<string, unknown>) {
    super("outcome")
    this.outcome = outcome
  }
}
class SwrExpectedFailureError extends Error {}
class SwrBlockedError extends SwrExpectedFailureError {}

export const mocks = {
  kv: new Map<string, { value: string; expiresAt: number | null }>(),
  zsets: new Map<string, Map<string, number>>(),
  swr: new Map<string, unknown>(),
  sources: { current: {} as Record<string, unknown> },
  resolveSources: vi.fn(),
  /** `createReportRequestScope`: one call is one set of loaded credentials. */
  requestScope: vi.fn(),
  details: vi.fn(),
  inventory: vi.fn(),
  adInsights: vi.fn(),
  accountInsights: vi.fn(),
  dailyInsights: vi.fn(),
  lookup: vi.fn(),
  /** Campaign and ad set inventory (`listAccountCampaigns`, `listAccountAdSets`). */
  campaigns: vi.fn(),
  adSets: vi.fn(),
  /** Level insights (`getCampaignInsights`, `getAdSetInsights`). */
  campaignInsights: vi.fn(),
  adSetInsights: vi.fn(),
  /** Conversations per ad (`countConversationsByAd`). */
  funnel: vi.fn(),
  /** Conversations per day and ad (`countConversationsByDayAndAd`). */
  dailyFunnel: vi.fn(),
  dailyEvents: vi.fn(),
  inboxes: vi.fn(),
  workspaceTimezones: vi.fn(),
  /** The stored daily insights (`advertisingInsightReadRepository`): no account is known by default, so every report reads Meta. */
  storedStates: vi.fn(),
  storedSums: vi.fn(),
  storedDailySpend: vi.fn(),
  /** The last and previous window sums of the creatives' fatigue (`sumDailyCtrWindows`). */
  storedCtrWindows: vi.fn(),
  failing: new Set<string>(),
  bodyReads: { count: 0 },
}

export const live = (key: string) => {
  const entry = mocks.kv.get(key)
  if (!entry) {
    return null
  }
  if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
    mocks.kv.delete(key)
    return null
  }
  return entry
}

const guard = (operation: string) => {
  if (mocks.failing.has(operation)) {
    throw new Error(`redis ${operation} down`)
  }
}

export const redisModule = {
  distributedStore: {
    put: (key: string, value: unknown, ttl?: number) => {
      mocks.kv.set(key, {
        value: JSON.stringify(value),
        expiresAt: ttl ? Date.now() + ttl * 1000 : null,
      })
      return Promise.resolve()
    },
    get: (key: string) => {
      if (key.startsWith("ads:report:snap:")) {
        mocks.bodyReads.count += 1
      }
      const entry = live(key)
      return Promise.resolve(entry ? JSON.parse(entry.value) : null)
    },
    take: (key: string) => {
      const entry = live(key)
      mocks.kv.delete(key)
      return Promise.resolve(entry ? JSON.parse(entry.value) : null)
    },
    getAll: (keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(
          keys.flatMap((key) => {
            const entry = live(key)
            return entry ? [[key, JSON.parse(entry.value)]] : []
          }),
        ),
      ),
    putMany: (
      entries: { key: string; value: unknown; ttlInSeconds?: number }[],
    ) => {
      guard("putMany")
      for (const { key, value, ttlInSeconds } of entries) {
        mocks.kv.set(key, {
          value: JSON.stringify(value),
          expiresAt: ttlInSeconds ? Date.now() + ttlInSeconds * 1000 : null,
        })
      }
      return Promise.resolve()
    },
    delete: (keys: string | string[]) => {
      for (const key of [keys].flat()) {
        mocks.kv.delete(key)
      }
      return Promise.resolve()
    },
    expire: () => Promise.resolve(1),
    zadd: (key: string, score: number, member: string) => {
      mocks.zsets.set(
        key,
        (mocks.zsets.get(key) ?? new Map()).set(member, score),
      )
      return Promise.resolve()
    },
    zrem: (key: string, member: string) => {
      mocks.zsets.get(key)?.delete(member)
      return Promise.resolve()
    },
    zrangebyscore: (key: string, min: number, max: number) =>
      Promise.resolve(
        [...(mocks.zsets.get(key) ?? [])]
          .filter(([, score]) => score >= min && score <= max)
          .sort((a, b) => a[1] - b[1])
          .map(([member]) => member),
      ),
    claimKey: (key: string, owner: string, ttl: number) => {
      guard("claimKey")
      if (live(key)) {
        return Promise.resolve(false)
      }
      mocks.kv.set(key, {
        value: JSON.stringify(owner),
        expiresAt: Date.now() + ttl * 1000,
      })
      return Promise.resolve(true)
    },
    getKeyOwner: (key: string) => {
      const entry = live(key)
      return Promise.resolve(entry ? (JSON.parse(entry.value) as string) : null)
    },
    renewKeyIfOwner: (key: string, owner: string, ttl: number) => {
      const entry = live(key)
      if (entry && entry.value === JSON.stringify(owner)) {
        entry.expiresAt = Date.now() + ttl * 1000
        return Promise.resolve(true)
      }
      return Promise.resolve(false)
    },
    replaceKeyIfOwner: (
      key: string,
      owner: string,
      nextOwner: string,
      ttl: number,
    ) => {
      if (live(key)?.value !== JSON.stringify(owner)) {
        return Promise.resolve(false)
      }
      mocks.kv.set(key, {
        value: JSON.stringify(nextOwner),
        expiresAt: Date.now() + ttl * 1000,
      })
      return Promise.resolve(true)
    },
    releaseKeyIfOwner: (key: string, owner: string) => {
      guard("releaseKeyIfOwner")
      if (live(key)?.value === JSON.stringify(owner)) {
        mocks.kv.delete(key)
      }
      return Promise.resolve(true)
    },
    getNumber: (key: string) => {
      guard("getNumber")
      const entry = live(key)
      return Promise.resolve(entry ? Number(entry.value) : null)
    },
    incrWithWindow: (key: string, ttl: number) => {
      guard("incrWithWindow")
      const entry = live(key)
      const next = (entry ? Number(entry.value) : 0) + 1
      mocks.kv.set(key, {
        value: String(next),
        expiresAt: entry?.expiresAt ?? Date.now() + ttl * 1000,
      })
      return Promise.resolve(next)
    },
    incrementCounter: (key: string, by = 1) => {
      guard("incrementCounter")
      const entry = live(key)
      const next = (entry ? Number(entry.value) : 0) + by
      mocks.kv.set(key, {
        value: String(next),
        expiresAt: entry?.expiresAt ?? null,
      })
      return Promise.resolve(next)
    },
  },
}

/** What stays cached (the account details and the inventory): a hit is served, a gate or a miss reads. */
export const swrModule = {
  SwrBlockedError,
  SwrExpectedFailureError,
  getOrRevalidate: async (input: {
    key: string
    isBlocked?: () => Promise<boolean>
    fetch: () => Promise<unknown>
  }) => {
    if (mocks.swr.has(input.key)) {
      return mocks.swr.get(input.key)
    }
    if (await input.isBlocked?.()) {
      throw new SwrBlockedError()
    }
    const value = await input.fetch()
    mocks.swr.set(input.key, value)
    return value
  },
}

export const reportingSourcesModule = {
  createReportRequestScope: mocks.requestScope,
  resolveReportingSources: mocks.resolveSources,
  /** Like the real one: no candidate, a throttle gate, or the read through the first candidate. */
  readAccountThroughCandidates: async (input: {
    adAccountId: string
    businessUseCase: string
    candidates: unknown[]
    read: (ctx: unknown, source: unknown) => Promise<unknown>
  }) => {
    if (input.candidates.length === 0) {
      return { status: "noCandidates" }
    }
    const { findAdsThrottleGate } = await import(
      "../../src/ads-analytics/throttle-gate"
    )
    const gate = await findAdsThrottleGate({
      target: {
        kind: "account",
        adAccountId: input.adAccountId,
        businessUseCase: input.businessUseCase as "ads_insights",
      },
    })
    if (gate) {
      return { status: "blocked", gate }
    }
    try {
      const value = await input.read(
        { auth: { accessToken: "token" } },
        input.candidates[0],
      )
      return { status: "ok", value, source: input.candidates[0] }
    } catch (err) {
      if (err instanceof ReadOutcome) {
        return err.outcome
      }
      throw err
    }
  },
}

/** The Meta readers; the daily and the range account insights are one reader told apart by `timeIncrement`. */
export const metaReaders = {
  getAdAccountDetails: mocks.details,
  listAccountAds: mocks.inventory,
  getCompleteAdInsights: mocks.adInsights,
  getAccountInsights: (args: { timeIncrement?: number }) =>
    args.timeIncrement
      ? mocks.dailyInsights(args)
      : mocks.accountInsights(args),
  listAdsByIds: mocks.lookup,
  listAccountCampaigns: mocks.campaigns,
  listAccountAdSets: mocks.adSets,
  getCampaignInsights: mocks.campaignInsights,
  getAdSetInsights: mocks.adSetInsights,
}

export const insightReadsModule = {
  advertisingInsightReadRepository: {
    findDailyAdReadStates: mocks.storedStates,
    sumDailyByEntity: mocks.storedSums,
    sumDailySpendByDay: mocks.storedDailySpend,
    sumDailyCtrWindows: mocks.storedCtrWindows,
  },
}

export const conversationCountsModule = {
  countConversationsByAd: mocks.funnel,
  countConversationsByDayAndAd: mocks.dailyFunnel,
  countConversionEventsByDayAndAd: mocks.dailyEvents,
}

/** WebCrypto resolves on libuv's pool, outside fake timers: the lock tests need a hash that settles in microtasks. */
export const sha256Module = {
  sha256Hex: (payload: string) => Promise.resolve(`hash:${payload}`),
}

export const outcome = (value: Record<string, unknown>) =>
  new ReadOutcome(value)

export const adRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Ad ${id}`,
  effective_status: "ACTIVE",
  campaign: { id: `c${id}`, name: `Campaign ${id}` },
  adset: { id: `s${id}`, name: `Set ${id}` },
  ...overrides,
})

export const insightRow = (
  adId: string,
  overrides: Record<string, unknown> = {},
) => ({
  ad_id: adId,
  spend: 10,
  impressions: 100,
  clicks: 5,
  reach: 80,
  ctr: 5,
  cpc: 2,
  cpm: 100,
  conversationsStarted: 2,
  ...overrides,
})

export const dailyRow = (date: string, spend: number) => ({
  date_start: date,
  spend,
  impressions: 0,
  clicks: 0,
})

export const account = (
  id: string,
  currency = "USD",
  timezone = "Asia/Ho_Chi_Minh",
) => ({
  id,
  name: `Account ${id}`,
  currency,
  timezone,
  accountStatus: "active",
  providerStatus: 1,
})

export const source = { kind: "workspace", id: "1", workspaceId: "1" }

export const sourcesOf = (overrides: Record<string, unknown> = {}) => ({
  accounts: [],
  accountsComplete: true,
  sources: [{ kind: "workspace", label: null, health: "connected" }],
  sourcesFingerprint: "fp1",
  candidatesFor: () => [source],
  ...overrides,
})

/** Rows of `countConversationsByAd`. */
export const countsOf = (
  rows: { adId: string | null; conversations: number }[],
) => rows

export const snapshotKeys = () =>
  [...mocks.kv.keys()].filter(
    (key) => key.startsWith("ads:report:snap:") && live(key),
  )

/** The defaults of one ad account, `act_1`, one ad and one day with spend. */
export function resetAdsReportMocks(): void {
  mocks.kv.clear()
  mocks.zsets.clear()
  mocks.swr.clear()
  mocks.failing.clear()
  mocks.bodyReads.count = 0
  mocks.sources.current = sourcesOf()
  mocks.requestScope.mockReset().mockImplementation(() => ({}))
  mocks.resolveSources
    .mockReset()
    .mockImplementation(() => Promise.resolve(mocks.sources.current))
  mocks.details.mockReset().mockResolvedValue({
    id: "act_1",
    name: "Acme",
    currency: "USD",
    timezoneName: "America/New_York",
    accountStatus: 1,
  })
  mocks.inventory
    .mockReset()
    .mockResolvedValue({ data: [adRow("1")], truncated: false })
  mocks.adInsights
    .mockReset()
    .mockResolvedValue({ data: [insightRow("1")], truncated: false })
  mocks.accountInsights.mockReset().mockResolvedValue({
    data: [insightRow("x", { reach: 900, spend: 10 })],
    truncated: false,
  })
  mocks.dailyInsights.mockReset().mockResolvedValue({
    data: [dailyRow("2026-06-01", 10), dailyRow("2026-06-03", 5.5)],
    truncated: false,
  })
  mocks.lookup.mockReset().mockResolvedValue([])
  mocks.campaigns.mockReset().mockResolvedValue({ data: [], truncated: false })
  mocks.adSets.mockReset().mockResolvedValue({ data: [], truncated: false })
  mocks.campaignInsights
    .mockReset()
    .mockResolvedValue({ data: [], truncated: false })
  mocks.adSetInsights
    .mockReset()
    .mockResolvedValue({ data: [], truncated: false })
  mocks.storedStates.mockReset().mockResolvedValue(new Map())
  mocks.storedSums.mockReset().mockResolvedValue([])
  mocks.storedDailySpend.mockReset().mockResolvedValue([])
  mocks.storedCtrWindows.mockReset().mockResolvedValue([])
  mocks.funnel.mockReset().mockResolvedValue([])
  mocks.dailyFunnel.mockReset().mockResolvedValue([])
  mocks.dailyEvents.mockReset().mockResolvedValue([])
  mocks.inboxes.mockReset().mockResolvedValue([
    { id: "11", channel: "whatsapp", integrationId: "901" },
    { id: "12", channel: "whatsapp", integrationId: "902" },
  ])
  mocks.workspaceTimezones
    .mockReset()
    .mockResolvedValue([{ id: "1", timezone: "America/New_York" }])
}
