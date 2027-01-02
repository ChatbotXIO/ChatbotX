import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  live,
  mocks,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// The content of a page's creatives: one lookup of representative ads, cached
// per creative, admitted like every report read. The Meta reader is a fake
// that, like the real one, announces every physical request (each id chunk) to
// the attempt control before it is "sent".
// ---------------------------------------------------------------------------

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  ...(await import("./helpers/ads-report-harness")).metaReaders,
}))

const failover = vi.hoisted(() => ({ permissionDenied: new Set<string>() }))

/** Like the real candidate read: each candidate once, in order; a source that cannot see the account moves on. */
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  createReportRequestScope: () => ({}),
  readAccountThroughCandidates: async (input: {
    candidates: { id: string }[]
    read: (
      ctx: { auth: { accessToken: string } },
      shouldStop: () => Promise<boolean>,
    ) => Promise<unknown>
  }) => {
    if (input.candidates.length === 0) {
      return { status: "noCandidates" }
    }
    for (const source of input.candidates) {
      try {
        const value = await input.read(
          { auth: { accessToken: `token-${source.id}` } },
          () => Promise.resolve(false),
        )
        return { status: "ok", value, source }
      } catch (err) {
        if (failover.permissionDenied.has(source.id)) {
          continue
        }
        if (err instanceof Error && err.message === "Meta is down") {
          return {
            status: "stopped",
            category: "providerUnavailable",
            error: err,
          }
        }
        return {
          status: "stopped",
          category: "providerUnavailable",
          error: err,
        }
      }
    }
    return { status: "exhausted", attempts: [] }
  },
}))

import type { ReportingSources } from "../src/ads-analytics/reporting-sources"
import {
  creativeDetailsKeyOf,
  readCreativeDetails,
} from "../src/ads-creatives/details"

type LookupArgs = {
  accessToken: string
  adAccountId: string
  adIds: string[]
  withCreativeDetails?: boolean
  attempts?: {
    onAttempt?: () => Promise<void>
    retryTransient?: boolean
  }
}

const CHUNK = 50
const KEY_VERSION_AND_SIZE = /:v\d+:t320:/
const sources = (overrides: Record<string, unknown> = {}) =>
  sourcesOf({
    candidatesFor: () => [{ kind: "workspace", id: "1", workspaceId: "1" }],
    ...overrides,
  }) as unknown as ReportingSources

/** A Meta ad of the lookup: its id and its creative (the creative's id defaults to `cr-<ad id>`). */
const adOf = (adId: string, creative: Record<string, unknown> = {}) => ({
  id: adId,
  creative: {
    id: `cr-${adId}`,
    thumbnail_url: `https://cdn/${adId}.jpg`,
    body: `Body ${adId}`,
    ...creative,
  },
})

/** The reader, chunked by 50 like the real one, announcing each chunk's request first. */
const lookupOf = (
  ads: (adId: string) => ReturnType<typeof adOf> | null = adOf,
) =>
  mocks.lookup.mockImplementation(async (args: LookupArgs) => {
    const found: ReturnType<typeof adOf>[] = []
    for (let i = 0; i < args.adIds.length; i += CHUNK) {
      await args.attempts?.onAttempt?.()
      for (const adId of args.adIds.slice(i, i + CHUNK)) {
        const ad = ads(adId)
        if (ad) {
          found.push(ad)
        }
      }
    }
    return found
  })

const requestsOf = (ids: string[]) =>
  ids.map((id) => ({ creativeId: `cr-${id}`, adId: id }))

const read = (
  ids: string[],
  overrides: {
    workspaceId?: string
    adAccountId?: string
    sources?: ReportingSources
  } = {},
) =>
  readCreativeDetails({
    workspaceId: overrides.workspaceId ?? "1",
    adAccountId: overrides.adAccountId ?? "act_1",
    sources: overrides.sources ?? sources(),
    requests: requestsOf(ids),
  })

const gateKeys = {
  app: "ads:throttle:meta:app",
  account: "ads:throttle:meta:ads_management:act:act_1",
}
const openGate = (key: string) =>
  mocks.kv.set(key, { value: "true", expiresAt: Date.now() + 60_000 })

const buildCounter = (workspaceId = "1") =>
  Number(live(`ads:report:build-rate:${workspaceId}`)?.value ?? 0)

beforeEach(() => {
  resetAdsReportMocks()
  failover.permissionDenied.clear()
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] })
  vi.setSystemTime(new Date("2026-06-08T10:00:00Z"))
  lookupOf()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("the request to Meta", () => {
  test("one lookup for the whole page: the representative ads of the uncached creatives, asked with their content, through an attempt control with the client's own retries off", async () => {
    const result = await read(["1", "2", "3"])

    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    const [args] = mocks.lookup.mock.calls[0] as [LookupArgs]
    expect(args).toMatchObject({
      adAccountId: "act_1",
      adIds: ["1", "2", "3"],
      withCreativeDetails: true,
      accessToken: "token-1",
    })
    expect(args.attempts?.retryTransient).toBe(false)
    expect(result.warning).toBeNull()
    expect(result.byCreativeId.get("cr-2")).toMatchObject({
      status: "ready",
      content: {
        format: "image",
        text: "Body 2",
        thumbnailUrl: "https://cdn/2.jpg",
      },
    })
  })

  test("a page of 48 creatives is one lookup call (the reader's 50-id chunking makes it one request)", async () => {
    const ids = Array.from({ length: 48 }, (_, i) => String(i + 1))

    await read(ids)

    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    expect((mocks.lookup.mock.calls[0]?.[0] as LookupArgs).adIds).toHaveLength(
      48,
    )
    expect(buildCounter()).toBe(1)
  })

  test("nothing is asked for an empty page", async () => {
    const result = await read([])

    expect(result.byCreativeId.size).toBe(0)
    expect(mocks.lookup).not.toHaveBeenCalled()
  })

  test("a creative whose ad Meta no longer returns is notFound and is not cached", async () => {
    lookupOf((adId) => (adId === "2" ? null : adOf(adId)))

    const result = await read(["1", "2"])

    expect(result.byCreativeId.get("cr-2")).toMatchObject({
      status: "notFound",
    })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    const cachedKey = creativeDetailsKeyOf({
      workspaceId: "1",
      adAccountId: "act_1",
      sourcesFingerprint: "fp1",
      creativeId: "cr-2",
    })
    expect(live(cachedKey)).toBeNull()
  })
})

describe("a creative that is not the report's", () => {
  test("the ad now uses another creative: no content is attached, the warning is per creative, and nothing is cached for either", async () => {
    lookupOf((adId) =>
      adOf(
        adId,
        adId === "2" ? { id: "cr-OTHER", body: "Someone else's" } : {},
      ),
    )

    const result = await read(["1", "2"])

    expect(result.byCreativeId.get("cr-2")).toEqual({
      status: "creativeChanged",
      content: expect.objectContaining({
        format: "unknown",
        text: null,
        thumbnailUrl: null,
      }),
    })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(result.warning).toBeNull()
    for (const creativeId of ["cr-2", "cr-OTHER"]) {
      expect(
        live(
          creativeDetailsKeyOf({
            workspaceId: "1",
            adAccountId: "act_1",
            sourcesFingerprint: "fp1",
            creativeId,
          }),
        ),
      ).toBeNull()
    }
  })

  test("an ad that comes back without a creative is notFound", async () => {
    mocks.lookup.mockResolvedValue([{ id: "1" }])

    expect((await read(["1"])).byCreativeId.get("cr-1")?.status).toBe(
      "notFound",
    )
  })
})

describe("the per-creative cache", () => {
  test("a second page load is served from the cache with no Meta call, and only the misses are asked", async () => {
    await read(["1", "2"])
    mocks.lookup.mockClear()

    const again = await read(["1", "2"])
    expect(mocks.lookup).not.toHaveBeenCalled()
    expect(again.byCreativeId.get("cr-1")?.status).toBe("ready")

    await read(["2", "3"])
    expect((mocks.lookup.mock.calls[0]?.[0] as LookupArgs).adIds).toEqual(["3"])
  })

  test("entries live 30 minutes, then the next read goes to Meta for fresh image URLs", async () => {
    await read(["1"])
    mocks.lookup.mockClear()

    vi.setSystemTime(new Date("2026-06-08T10:29:00Z"))
    await read(["1"])
    expect(mocks.lookup).not.toHaveBeenCalled()

    vi.setSystemTime(new Date("2026-06-08T10:31:00Z"))
    await read(["1"])
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
  })

  test("two workspaces, two accounts, two source fingerprints and two creatives never share an entry", () => {
    const keyOf = (overrides: Record<string, string> = {}) =>
      creativeDetailsKeyOf({
        workspaceId: "1",
        adAccountId: "act_1",
        sourcesFingerprint: "fp1",
        creativeId: "cr-1",
        ...overrides,
      })
    const keys = [
      keyOf(),
      keyOf({ workspaceId: "2" }),
      keyOf({ adAccountId: "act_2" }),
      keyOf({ sourcesFingerprint: "fp2" }),
      keyOf({ creativeId: "cr-2" }),
    ]

    expect(new Set(keys).size).toBe(keys.length)
    // Fields version and thumbnail size are in every key: a change to either reads fresh.
    expect(keys[0]).toMatch(KEY_VERSION_AND_SIZE)
  })

  test("another workspace never reads this workspace's cached creative, even for the same account id and creative id", async () => {
    await read(["1"], { workspaceId: "1" })
    mocks.lookup.mockClear()
    lookupOf((adId) => adOf(adId, { body: "Workspace 2's body" }))

    const other = await read(["1"], { workspaceId: "2" })

    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    expect(other.byCreativeId.get("cr-1")?.content.text).toBe(
      "Workspace 2's body",
    )
  })

  test("a reconnect (a new source fingerprint) reads again", async () => {
    await read(["1"])
    mocks.lookup.mockClear()

    await read(["1"], { sources: sources({ sourcesFingerprint: "fp2" }) })

    expect(mocks.lookup).toHaveBeenCalledTimes(1)
  })

  test("a cache that fails is a miss, never a failed page", async () => {
    mocks.failing.add("putMany")

    const result = await read(["1"])

    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(result.warning).toBeNull()
  })
})

describe("admission", () => {
  test("a throttle gate open before the first request: Meta is not called, the cards are notLoaded and the warning says which gate", async () => {
    openGate(gateKeys.app)

    const result = await read(["1", "2"])

    expect(result.warning).toEqual({ reason: "appThrottled" })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
    // The lookup fake announces the attempt first; the refusal stops it before any "request".
    expect(buildCounter()).toBe(0)
  })

  test("an account gate is named as the account's", async () => {
    openGate(gateKeys.account)

    expect((await read(["1"])).warning).toEqual({ reason: "accountThrottled" })
  })

  test("the workspace's report-build budget is refused before the first request, with when to retry", async () => {
    mocks.kv.set("ads:report:build-rate:1", {
      value: "10",
      expiresAt: Date.now() + 60_000,
    })
    const requests: string[] = []
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      await args.attempts?.onAttempt?.()
      requests.push("sent")
      return []
    })

    const result = await read(["1"])

    expect(result.warning).toEqual({
      reason: "rateLimited",
      retryAfterSeconds: 60,
    })
    expect(requests).toEqual([])
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
  })

  test("the budget is taken once for the whole chain, however many chunks and retries announce themselves", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(i + 1))
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      // Three chunks, and the second is announced twice (a retry).
      for (let announced = 0; announced < 4; announced += 1) {
        await args.attempts?.onAttempt?.()
      }
      return []
    })

    await read(ids)

    expect(buildCounter()).toBe(1)
  })

  test("a gate that opens before a later chunk stops the chain, and what the earlier chunks read is not cached", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(i + 1))
    let sent = 0
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      for (let i = 0; i < args.adIds.length; i += CHUNK) {
        if (i === CHUNK) {
          openGate(gateKeys.account)
        }
        await args.attempts?.onAttempt?.()
        sent += 1
      }
      return args.adIds.map((id) => adOf(id))
    })

    const result = await read(ids)

    expect(sent).toBe(1)
    expect(result.warning).toEqual({ reason: "accountThrottled" })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
    expect(
      [...mocks.kv.keys()].filter((key) =>
        key.startsWith("ads:creatives:details:v"),
      ),
    ).toEqual([])
  })

  test("a retry of the same request is announced again and is refused by a gate that opened meanwhile", async () => {
    let announced = 0
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      await args.attempts?.onAttempt?.()
      announced += 1
      openGate(gateKeys.app)
      await args.attempts?.onAttempt?.()
      announced += 1
      return []
    })

    const result = await read(["1"])

    expect(announced).toBe(1)
    expect(result.warning).toEqual({ reason: "appThrottled" })
  })

  test("failing over to the next source keeps the one budget and the gates on every request", async () => {
    failover.permissionDenied.add("1")
    const tokens: string[] = []
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      await args.attempts?.onAttempt?.()
      tokens.push(args.accessToken)
      if (args.accessToken === "token-1") {
        throw new Error("no permission")
      }
      return args.adIds.map((id) => adOf(id))
    })

    const result = await read(["1", "2"], {
      sources: sources({
        candidatesFor: () => [
          { kind: "workspace", id: "1", workspaceId: "1" },
          { kind: "workspace", id: "2", workspaceId: "1" },
        ],
      }),
    })

    expect(tokens).toEqual(["token-1", "token-2"])
    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(buildCounter()).toBe(1)
  })

  test("Meta failing is a warning with cards that keep their numbers, not a failed read", async () => {
    mocks.lookup.mockRejectedValue(new Error("Meta is down"))

    const result = await read(["1"])

    expect(result.warning).toEqual({ reason: "providerUnavailable" })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
  })

  test("an account no source can see is named as such", async () => {
    const result = await read(["1"], {
      sources: sources({ candidatesFor: () => [] }),
    })

    expect(result.warning).toEqual({ reason: "reconnectRequired" })
  })
})

describe("the lock's lease (60 s) bounds the chain", () => {
  const SECOND = 1000
  const detailKeys = () =>
    [...mocks.kv.keys()].filter((key) =>
      key.startsWith("ads:creatives:details:v"),
    )
  const ids = Array.from({ length: 120 }, (_, i) => String(i + 1))
  /** A reader that lets `spentBeforeChunk[n]` seconds pass before announcing chunk n. */
  const slowLookup = (spentBeforeChunk: number[]) => {
    let sent = 0
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      for (let i = 0, n = 0; i < args.adIds.length; i += CHUNK, n += 1) {
        vi.setSystemTime(Date.now() + (spentBeforeChunk[n] ?? 0) * SECOND)
        await args.attempts?.onAttempt?.()
        sent += 1
      }
      return args.adIds.map((id) => adOf(id))
    })
    return () => sent
  }

  test("a chain that reaches a new request with less than one Graph timeout (30 s) of lease left stops: the rest of the page is busy, nothing is cached", async () => {
    // Chunks 1, 2 and 3 are announced at 0 s, 25 s and 40 s: 25 + 30 <= 60 is sent, 40 + 30 > 60 is refused.
    const sent = slowLookup([0, 25, 15])

    const result = await read(ids)

    expect(sent()).toBe(2)
    expect(result.warning).toEqual({ reason: "busy", retryAfterSeconds: 5 })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
    expect(result.byCreativeId.get("cr-120")?.status).toBe("notLoaded")
    expect(detailKeys()).toEqual([])
  })

  test("the lease is checked after the throttle gate read: a gate read that itself ran past the cutoff stops the request, and a chain's first request is never refused", async () => {
    // The gate read (the first thing onAttempt does) takes the clock to 31 s: 31 + 30 > 60.
    const gateKey = gateKeys.account
    const realGet = mocks.kv.get.bind(mocks.kv)
    let gateReads = 0
    const spy = vi.spyOn(mocks.kv, "get").mockImplementation((key: string) => {
      if (key === gateKey) {
        gateReads += 1
        if (gateReads === 2) {
          vi.setSystemTime(Date.now() + 31 * SECOND)
        }
      }
      return realGet(key)
    })
    const sent = slowLookup([0, 0])

    const result = await read(ids).finally(() => spy.mockRestore())

    expect(sent()).toBe(1)
    expect(result.warning).toEqual({ reason: "busy", retryAfterSeconds: 5 })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
    expect(detailKeys()).toEqual([])
  })

  test("the build budget is still taken once when the lease stops the chain", async () => {
    slowLookup([0, 31])
    const before = buildCounter()

    await read(ids)

    expect(buildCounter() - before).toBe(1)
  })

  test("a read that only finishes after the lease ended still shows its cards but writes no cache", async () => {
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      await args.attempts?.onAttempt?.()
      // The request itself ran long: the lease is over when it returns.
      vi.setSystemTime(Date.now() + 61 * SECOND)
      return args.adIds.map((id) => adOf(id))
    })

    const result = await read(["1", "2"])

    expect(result.warning).toBeNull()
    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(detailKeys()).toEqual([])
  })

  test("a normal read inside the lease is unchanged: every chunk is sent and the creatives are cached", async () => {
    const sent = slowLookup([0, 10, 10])

    const result = await read(ids)

    expect(sent()).toBe(3)
    expect(result.warning).toBeNull()
    expect(detailKeys()).toHaveLength(120)
  })
})

describe("concurrent page requests", () => {
  test("a second request for the same account waits for the first one's read and is served from its cache: one Meta call", async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.lookup.mockImplementation(async (args: LookupArgs) => {
      await args.attempts?.onAttempt?.()
      await gate
      return args.adIds.map((id) => adOf(id))
    })

    const first = read(["1", "2"])
    await vi.advanceTimersByTimeAsync(0)
    const second = read(["1", "2"])
    await vi.advanceTimersByTimeAsync(500)
    release()
    await vi.advanceTimersByTimeAsync(500)
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    expect(firstResult.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(secondResult.byCreativeId.get("cr-2")?.status).toBe("ready")
    expect(secondResult.warning).toBeNull()
    // The second request added nothing to the workspace's build budget.
    expect(buildCounter()).toBe(1)
  })

  test("a holder that takes too long leaves the second request with placeholders and a busy warning, never a second chain", async () => {
    mocks.kv.set("ads:creatives:details-lock:1:act_1", {
      value: JSON.stringify("someone else"),
      expiresAt: Date.now() + 60_000,
    })

    const pending = read(["1"])
    await vi.advanceTimersByTimeAsync(5000)
    const result = await pending

    expect(result.warning).toEqual({ reason: "busy", retryAfterSeconds: 5 })
    expect(result.byCreativeId.get("cr-1")?.status).toBe("notLoaded")
    expect(mocks.lookup).not.toHaveBeenCalled()
  })

  test("another account's read is not held back by this account's lock", async () => {
    mocks.kv.set("ads:creatives:details-lock:1:act_1", {
      value: JSON.stringify("someone else"),
      expiresAt: Date.now() + 60_000,
    })

    const result = await read(["1"], { adAccountId: "act_2" })

    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
  })

  test("a lock release that fails does not fail the page that was read", async () => {
    mocks.failing.add("releaseKeyIfOwner")

    const result = await read(["1"])

    expect(result.byCreativeId.get("cr-1")?.status).toBe("ready")
    expect(result.warning).toBeNull()
  })

  test("the lock is released after the read, and after a failed one", async () => {
    await read(["1"])
    expect(live("ads:creatives:details-lock:1:act_1")).toBeNull()

    mocks.lookup.mockRejectedValue(new Error("Meta is down"))
    await read(["2"])
    expect(live("ads:creatives:details-lock:1:act_1")).toBeNull()
  })
})
