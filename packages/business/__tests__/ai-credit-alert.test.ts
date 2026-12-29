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
  findWorkspace: vi.fn(),
  findConnection: vi.fn(),
  findProfile: vi.fn(),
  providerFetch: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiChargeRepository: mocks.charges,
  // Read for the owner's concurrency limit only.
  userQuotaRepository: {
    getAiCredits: async () => ({ remaining: "600.000000" }),
  },
  decisionRepository: {
    findConnectionByIdForWorkspace: mocks.findConnection,
    findProfileByIdForWorkspace: mocks.findProfile,
  },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/contact-custom-field/service", () => ({
  contactCustomFieldService: {},
}))
vi.mock("../src/decision/context", () => ({
  buildFlowStepDecisionContext: async () => "hello",
}))
vi.mock("@chatbotx.io/encryption", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/encryption")>()),
  encryptUtils: { decryptObject: async () => ({ apiKey: "router-key" }) },
}))
vi.mock("../src/net/ssrf-guard", () => ({
  checkSsrfSafety: async () => ({ unsafe: false, resolvedIps: ["1.2.3.4"] }),
}))
vi.mock("undici", async (importActual) => ({
  ...(await importActual<typeof import("undici")>()),
  fetch: mocks.providerFetch,
}))
vi.mock("../src/user-quota/service", () => ({
  userQuotaService: { invalidate: mocks.invalidate },
}))
vi.mock("../src/logger", () => ({ logger: mocks.logger }))
vi.mock("@chatbotx.io/redis", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/redis")>()),
  distributedLock: {
    runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  },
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
const { announceRejectedAiKey, releaseAiCreditAlert } = await import(
  "../src/ai-platform/credit-alert"
)
const { decisionEvaluationService } = await import(
  "../src/decision/evaluation-service"
)
const { decisionCommentModerationService } = await import(
  "../src/decision/comment-moderation-service"
)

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
  mocks.findWorkspace.mockResolvedValue({ id: "ws-1", ownerId: "owner-1" })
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

describe("a rejected AI Router key", () => {
  type Inbound = Parameters<
    typeof decisionEvaluationService.evaluateInboundMessage
  >[0]
  const connection = (overrides: Record<string, unknown> = {}) =>
    ({
      id: "conn-1",
      credential: {},
      endpoint: "https://router.example.com/v1",
      modelCatalog: ["m"],
      name: "My router",
      providerKind: "systemOneCompatible",
      status: "enabled",
      workspaceId: "ws-1",
      ...overrides,
    }) as unknown as Inbound["connection"]
  const profile = {
    id: "p-1",
    connectionId: "conn-1",
    contract: {
      inputs: [{ key: "currentMessage", required: true }],
      questions: [
        {
          falseCriteria: "No",
          instructions: "Is it spam?",
          trueCriteria: "Yes",
          key: "result",
          label: "R",
          type: "noul",
        },
      ],
    },
    model: "m",
    status: "enabled",
  } as unknown as Inbound["profile"]

  const callers = {
    inbound: (row = connection()) =>
      decisionEvaluationService.evaluateInboundMessage({
        connection: row,
        decisionExecutionKey: "e-1",
        profile,
        text: "hi",
        workspaceId: "ws-1",
      }),
    flow: (row = connection()) => {
      mocks.findProfile.mockResolvedValue(profile)
      mocks.findConnection.mockResolvedValue(row)
      return decisionEvaluationService.evaluateFlow({
        contactId: "c-1",
        contactInboxId: "ci-1",
        conversationId: "cv-1",
        decisionExecutionKey: "e-1",
        flowId: "f-1",
        step: { profileId: "p-1", fieldMappings: [] } as unknown as Parameters<
          typeof decisionEvaluationService.evaluateFlow
        >[0]["step"],
        workspaceId: "ws-1",
      })
    },
    comment: (row = connection()) => {
      mocks.findConnection.mockResolvedValue(row)
      return decisionCommentModerationService.classify({
        categories: ["hate"],
        comment: "hi",
        connectionId: "conn-1",
        model: "m",
        workspaceId: "ws-1",
      })
    },
  }
  const answer = (status: number, body: unknown = { error: {} }) =>
    mocks.providerFetch.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(body), { status })),
    )

  test.each([
    ["an inbound message", callers.inbound, { status: "error" }],
    ["a flow step", callers.flow, { status: "error" }],
    ["a comment", callers.comment, { status: "failed" }],
  ])("%s: one notice to the owner, none the second time within 24 hours", async (_name, call, result) => {
    answer(401)
    expect(await call()).toMatchObject(result)
    await flush()
    expect(jobs()).toEqual(["keyRejected:push", "keyRejected:email"])
    expect(mocks.add.mock.calls[0]?.[1].data).toEqual({
      alert: "keyRejected",
      channel: "push",
      keyId: "decision:conn-1",
      keyName: "My router",
      ownerId: "owner-1",
      workspaceId: "ws-1",
    })
    expect([...mocks.claims.values()]).toEqual([
      ["1", "EX", 86_400, "NX"],
      ["1", "EX", 86_400, "NX"],
    ])

    await call()
    await flush()
    expect(mocks.providerFetch).toHaveBeenCalledTimes(2)
    expect(jobs()).toHaveLength(2)
  })

  const quota = { error: { code: "insufficient_quota" } }
  test.each([
    ["402", 402, {}, "systemOneCompatible", true],
    ["403", 403, {}, "typesafe", true],
    ["OpenRouter's 401", 401, {}, "openrouterDecision", true],
    ["OpenRouter's 403", 403, {}, "openrouterDecision", false],
    ["429 out of quota", 429, quota, "systemOneCompatible", true],
    ["a plain 429", 429, {}, "systemOneCompatible", false],
    ["a plain 400", 400, {}, "systemOneCompatible", false],
    ["500", 500, quota, "systemOneCompatible", false],
    [
      "a spend limit",
      429,
      { error: { type: "project_spend_limit_exceeded" } },
      "systemOneCompatible",
      true,
    ],
    [
      "a message about the key",
      400,
      { error: { message: "Incorrect API key provided" } },
      "systemOneCompatible",
      true,
    ],
    [
      "a code nested in an example",
      400,
      { error: { message: "bad" }, example: quota },
      "systemOneCompatible",
      false,
    ],
  ])("%s", async (_name, status, body, providerKind, isRejected) => {
    answer(status, body)
    await callers.inbound(connection({ providerKind }))
    await flush()
    expect(mocks.providerFetch).toHaveBeenCalledTimes(1)
    expect(jobs()).toHaveLength(isRejected ? 2 : 0)
  })

  test("a compatible connection to OpenRouter: 401 counts, 403 does not", async () => {
    const row = connection({ endpoint: "https://openrouter.ai/api/v1/x" })
    answer(403)
    await callers.inbound(row)
    await flush()
    expect(jobs()).toEqual([])

    answer(401)
    await callers.inbound(row)
    await flush()
    expect(jobs()).toHaveLength(2)
  })

  test("a network error raises none", async () => {
    mocks.providerFetch.mockRejectedValue(new TypeError("fetch failed"))
    await callers.inbound()
    await flush()
    expect(mocks.providerFetch).toHaveBeenCalledTimes(1)
    expect(jobs()).toEqual([])
  })

  test("Redis that hangs does not hold the decision", {
    timeout: 1000,
  }, async () => {
    mocks.set.mockImplementation(hang)
    answer(401)
    expect(await callers.inbound()).toMatchObject({ status: "error" })
    await flush()
    expect(mocks.set).toHaveBeenCalledTimes(2)
  })
})

describe("the hold of a rejected key", () => {
  const key = { keyId: "openai", keyName: "OpenAI", workspaceId: "ws-1" }

  test("is per workspace and key, not per owner", async () => {
    announceRejectedAiKey(key)
    announceRejectedAiKey({ ...key, workspaceId: "ws-2" })
    announceRejectedAiKey({ ...key, keyId: "gemini" })
    announceRejectedAiKey(key)
    await flush()
    expect(jobs()).toHaveLength(6)
  })

  test("is given back for an undelivered notice", async () => {
    announceRejectedAiKey(key)
    await flush()
    await releaseAiCreditAlert({
      ...key,
      alert: "keyRejected",
      channel: "email",
      ownerId: "owner-1",
    })
    mocks.add.mockClear()
    announceRejectedAiKey(key)
    await flush()
    expect(jobs()).toEqual(["keyRejected:email"])
  })

  test("a workspace that cannot be read is logged, never thrown", async () => {
    mocks.findWorkspace.mockRejectedValue(new Error("db down"))
    announceRejectedAiKey(key)
    await flush()
    expect(jobs()).toEqual([])
    expect(mocks.logger.warn).toHaveBeenCalledTimes(1)
  })
})
