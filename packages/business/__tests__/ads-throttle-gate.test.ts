import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    put: vi.fn((key: string, value: unknown) => {
      store.set(key, value)
      return Promise.resolve()
    }),
    getAll: vi.fn((keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(
          keys.flatMap((k) => (store.has(k) ? [[k, true]] : [])),
        ),
      ),
    ),
  }
})

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { put: mocks.put, getAll: mocks.getAll },
}))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))

const { FacebookAdsException } = await import(
  "@chatbotx.io/integration-facebook-ads"
)
const { findAdsThrottleGate, openAdsThrottleGate } = await import(
  "../src/ads-analytics/throttle-gate"
)

const call = {
  target: {
    kind: "account",
    adAccountId: "act_1",
    businessUseCase: "ads_insights",
  },
} as const

const accountOf = (
  adAccountId: string,
  businessUseCase: "ads_insights" | "ads_management",
) =>
  ({
    target: { kind: "account", adAccountId, businessUseCase },
  }) as const

const throttled = (code: number, retryAfterSeconds?: number) => {
  const error = new FacebookAdsException("t", 400, code)
  error.retryAfterSeconds = retryAfterSeconds
  return error
}

beforeEach(() => {
  mocks.store.clear()
  vi.clearAllMocks()
})

describe("ads throttle gate", () => {
  test("no gate is set on a cold start", async () => {
    expect(await findAdsThrottleGate(call)).toBeNull()
  })

  test("an account throttle gates that account and bucket for retryAfterSeconds", async () => {
    await openAdsThrottleGate({ ...call, error: throttled(80_000, 120) })

    expect(mocks.put.mock.calls[0]?.[2]).toBe(120)
    expect(await findAdsThrottleGate(call)).toBe("account")
    expect(
      await findAdsThrottleGate(accountOf("act_2", "ads_insights")),
    ).toBeNull()
    expect(
      await findAdsThrottleGate(accountOf("act_1", "ads_management")),
    ).toBeNull()
  })

  test("the bucket Meta names wins over the one the caller expected", async () => {
    await openAdsThrottleGate({
      ...accountOf("act_1", "ads_management"),
      error: throttled(80_000),
    })

    expect(await findAdsThrottleGate(accountOf("act_1", "ads_insights"))).toBe(
      "account",
    )
    expect(
      await findAdsThrottleGate(accountOf("act_1", "ads_management")),
    ).toBeNull()
  })

  test("a source target is gated on its own, whatever the account buckets", async () => {
    const source = {
      target: { kind: "source", sourceId: "s1" },
    } as const
    await openAdsThrottleGate({ ...source, error: throttled(17) })

    expect(await findAdsThrottleGate(source)).toBe("account")
    expect(await findAdsThrottleGate(call)).toBeNull()
  })

  test("defaults to 5 minutes and caps an absurd hint", async () => {
    await openAdsThrottleGate({ ...call, error: throttled(80_004) })
    await openAdsThrottleGate({
      ...accountOf("act_2", "ads_insights"),
      error: throttled(80_004, 10 ** 9),
    })

    expect(mocks.put.mock.calls.map((c) => c[2])).toEqual([300, 3600])
  })

  test("an app throttle gates every account", async () => {
    await openAdsThrottleGate({ ...call, error: throttled(4) })

    expect(
      await findAdsThrottleGate(accountOf("act_other", "ads_management")),
    ).toBe("app")
  })

  test("other errors open nothing", async () => {
    await openAdsThrottleGate({ ...call, error: throttled(190) })

    expect(mocks.put).not.toHaveBeenCalled()
  })

  test("a Redis failure reads as no gate", async () => {
    mocks.getAll.mockRejectedValueOnce(new Error("redis down"))

    expect(await findAdsThrottleGate(call)).toBeNull()
  })
})
