import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claims: new Map<string, unknown[]>(),
  set: vi.fn(),
  del: vi.fn(),
  add: vi.fn(),
  invalidate: vi.fn(),
  charges: {
    begin: vi.fn(),
    settle: vi.fn(),
    fail: vi.fn(),
    saveEvidence: vi.fn(),
    findByCallId: vi.fn(),
    listExpiredPending: vi.fn(),
    renew: vi.fn(),
  },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiChargeRepository: mocks.charges,
  // Read for the owner's concurrency limit only.
  userQuotaRepository: {
    getAiCredits: async () => ({ remaining: "600.000000" }),
  },
}))
vi.mock("../src/user-quota/service", () => ({
  userQuotaService: { invalidate: mocks.invalidate },
}))
vi.mock("../src/logger", () => ({ logger: mocks.logger }))
vi.mock("@chatbotx.io/redis", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/redis")>()),
  cacheConnections: {
    useExisting: async () => ({
      eval: async () => 1,
      set: mocks.set,
      del: mocks.del,
    }),
  },
}))
vi.mock("@chatbotx.io/worker-config", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/worker-config")>()),
  notificationQueue: { add: mocks.add },
}))

const { aiPlatformChargeService } = await import(
  "../src/ai-platform/charge-service"
)
const { releaseAiCreditAlert } = await import("../src/ai-platform/credit-alert")

const hang = () => new Promise<never>(() => undefined)
/** Lets every already-runnable promise callback finish. */
const flush = () => new Promise((resolve) => setImmediate(resolve))

/** A paid call that costs `credits`, leaving the wallet at `remaining`. */
const debit = async (
  credits: number,
  remaining: string,
  ownerId = "owner-1",
) => {
  mocks.charges.settle.mockResolvedValueOnce({
    applied: true,
    balance: { remaining },
  })
  const call = await aiPlatformChargeService
    .forModel(
      {
        workspaceId: "ws-1",
        ownerId,
        tenantId: "1",
        provider: "openai",
        markupBps: 0,
        free: false,
        keyOwnerId: null,
        modelEntries: [],
        defaultModels: {},
        catalog: { openai: {}, gemini: {}, deepseek: {}, claude: {} },
        models: [
          {
            model: "m",
            pricing: { type: "perCall", microUsdPerCall: credits * 1000 },
          },
        ],
      },
      "m",
      "m",
      "chat",
    )
    .begin(new AbortController().signal)
  await call.complete({ providerOutcome: "completed" })
  expect(mocks.charges.settle).toHaveBeenLastCalledWith(
    call.callId,
    expect.objectContaining({ creditsCharged: credits.toFixed(3) }),
  )
}

const jobs = () =>
  mocks.add.mock.calls.map(([, job]) => `${job.data.alert}:${job.data.channel}`)

const expectSettledUntouched = () => {
  expect(mocks.charges.settle).toHaveBeenCalledTimes(1)
  // Reconciliation re-reads the charge: it must only run for a failed debit.
  expect(mocks.charges.findByCallId).not.toHaveBeenCalled()
  expect(mocks.charges.saveEvidence).not.toHaveBeenCalled()
  expect(mocks.charges.fail).not.toHaveBeenCalled()
  expect(mocks.invalidate).toHaveBeenCalledTimes(1)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.claims.clear()
  mocks.charges.begin.mockResolvedValue("created")
  mocks.set.mockImplementation((key: string, ...args: unknown[]) => {
    if (mocks.claims.has(key)) {
      return Promise.resolve(null)
    }
    mocks.claims.set(key, args)
    return Promise.resolve("OK")
  })
  mocks.del.mockImplementation((key: string) =>
    Promise.resolve(mocks.claims.delete(key) ? 1 : 0),
  )
  mocks.add.mockResolvedValue({})
})

describe("which debit raises an alert", () => {
  test("600 → 400 queues one low alert per channel, 400 → 300 adds none", async () => {
    await debit(200, "400.000000")
    await flush()

    expect(jobs()).toEqual(["low:push", "low:email"])
    expect(mocks.add).toHaveBeenCalledWith(
      "notifyAiCredit",
      {
        type: "notifyAiCredit",
        data: {
          workspaceId: "ws-1",
          ownerId: "owner-1",
          alert: "low",
          channel: "email",
        },
      },
      expect.anything(),
    )

    // Without the claims, so the level itself (not the 24-hour hold) decides.
    mocks.claims.clear()
    await debit(100, "300.000000")
    await flush()
    expect(jobs()).toHaveLength(2)
  })

  test("600 → -5 queues only the out-of-credit alert", async () => {
    await debit(605, "-5.000000")
    await flush()

    expect(jobs()).toEqual(["exhausted:push", "exhausted:email"])
  })

  test("retries each job for about an hour, since the level is not crossed again", async () => {
    await debit(200, "400.000000")
    await flush()

    expect(mocks.add).toHaveBeenCalledTimes(2)
    for (const [, , options] of mocks.add.mock.calls) {
      expect(options).toEqual({
        attempts: 8,
        backoff: { type: "exponential", delay: 30_000 },
      })
    }
  })

  test.each([
    ["500.25 → 499.75, a charge under one credit", 0.5, "499.750000", "low"],
    ["0.10 → -0.15, a charge under one credit", 0.25, "-0.150000", "exhausted"],
    ["exactly 500 → 499 is low", 1, "499.000000", "low"],
    ["501 → exactly 500 is not low yet", 1, "500.000000", null],
    ["499.999999 → 498.999999 was already low", 1, "498.999999", null],
    ["reaching exactly zero is out of credit", 3, "0.000000", "exhausted"],
    ["a fraction under zero is out of credit", 1, "-0.500000", "exhausted"],
    ["from zero further down was already out", 1, "-1.000000", null],
    ["a debt that grows was already out", 1, "-7.250000", null],
  ])("%s", async (_name, credits, remaining, alert) => {
    await debit(credits, remaining)
    await flush()

    expect(jobs()).toEqual(alert ? [`${alert}:push`, `${alert}:email`] : [])
  })

  test("a debit recovered by the sweeper raises the alert too", async () => {
    mocks.charges.listExpiredPending.mockResolvedValue([
      {
        callId: "c1",
        ownerId: "owner-1",
        workspaceId: "ws-9",
        tenantId: "1",
        evidenceCredits: "200.000",
      },
    ])
    mocks.charges.settle.mockResolvedValueOnce({
      applied: true,
      balance: { remaining: "400.000000" },
    })

    await aiPlatformChargeService.recoverExpired()
    await flush()

    expect(jobs()).toEqual(["low:push", "low:email"])
    expect(mocks.add.mock.calls[0]?.[1].data.workspaceId).toBe("ws-9")
  })
})

describe("the 24-hour hold", () => {
  test("a second crossing within the hold is silent; another owner or alert is not", async () => {
    await debit(200, "400.000000")
    await flush()
    expect([...mocks.claims.values()]).toEqual([
      ["1", "EX", 86_400, "NX"],
      ["1", "EX", 86_400, "NX"],
    ])

    // Topped up, then low again.
    await debit(200, "400.000000")
    await flush()
    expect(jobs()).toHaveLength(2)

    await debit(400, "0.000000")
    await debit(200, "400.000000", "owner-2")
    await flush()
    expect(jobs()).toHaveLength(6)
  })

  test("a channel that could not be queued gives its hold back, the other keeps it", async () => {
    mocks.add.mockImplementation((_name, job) =>
      job.data.channel === "email"
        ? Promise.reject(new Error("queue refused"))
        : Promise.resolve({}),
    )
    await debit(200, "400.000000")
    await flush()

    expect([...mocks.claims.keys()]).toEqual([
      "ai-credit-alert:low:push:owner-1",
    ])
    expectSettledUntouched()
  })

  test("a released alert can be raised again", async () => {
    await debit(200, "400.000000")
    await flush()
    await releaseAiCreditAlert({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      alert: "low",
      channel: "email",
    })
    mocks.add.mockClear()

    await debit(200, "400.000000")
    await flush()
    expect(jobs()).toEqual(["low:email"])
  })
})

// Each test ends only if `complete` resolves, so a debit that waits for Redis
// fails on the timeout.
describe("Redis never reaches the debit", () => {
  test("a queue that hangs", { timeout: 1000 }, async () => {
    mocks.add.mockImplementation(hang)
    await debit(200, "400.000000")
    await flush()

    expect(mocks.add).toHaveBeenCalledTimes(2)
    expectSettledUntouched()
  })

  test("a claim that hangs", { timeout: 1000 }, async () => {
    mocks.set.mockImplementation(hang)
    await debit(200, "400.000000")
    await flush()

    expect(mocks.set).toHaveBeenCalledTimes(2)
    expectSettledUntouched()
  })

  test("a claim, a queue and a release that all fail", async () => {
    mocks.del.mockRejectedValue(new Error("redis down"))
    mocks.add.mockRejectedValue(new Error("redis down"))
    await debit(200, "400.000000")
    await flush()
    expectSettledUntouched()

    vi.clearAllMocks()
    mocks.set.mockRejectedValue(new Error("redis down"))
    await debit(200, "400.000000", "owner-2")
    await flush()
    expect(mocks.add).not.toHaveBeenCalled()
    expectSettledUntouched()
  })

  test("a balance that cannot be read as a number", async () => {
    await debit(200, "NaN")
    await flush()
    expect(jobs()).toEqual([])
    expectSettledUntouched()
  })
})
