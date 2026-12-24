import { createHmac } from "node:crypto"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  settle: vi.fn(),
  getDueIn: vi.fn(),
  disable: vi.fn(),
  pauseUntil: vi.fn(),
  clearTrip: vi.fn(),
  loadForDelivery: vi.fn(),
  checkSsrfSafety: vi.fn(),
  isBlockedWorkspace: vi.fn(),
  recordDeliveryFailure: vi.fn(),
  recordDeliverySuccess: vi.fn(),
  enqueue: vi.fn(),
  enqueueBusyDrain: vi.fn(),
  markBusy: vi.fn(),
  wakeNext: vi.fn(),
  enqueueResume: vi.fn(),
  enqueueDrain: vi.fn(),
  acquirePermit: vi.fn(),
  releasePermit: vi.fn(),
  warn: vi.fn(),
  env: {
    WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS: 1000,
    WEBHOOK_DELIVERY_TIMEOUT_MS: 300,
    WEBHOOK_DELIVERY_RETRY_DELAYS: [60, 600],
    WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS: 600,
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  webhookDeliveryService: {
    claim: mocks.claim,
    settle: mocks.settle,
    getDueIn: mocks.getDueIn,
  },
  webhookMessageId: (eventId: string, webhookId: string) =>
    `${eventId}@${webhookId}`,
  webhookService: { disable: mocks.disable, pauseUntil: mocks.pauseUntil },
}))
vi.mock("@chatbotx.io/business/net/ssrf-guard", () => ({
  checkSsrfSafety: mocks.checkSsrfSafety,
}))
vi.mock("@chatbotx.io/business/webhook/signing-secret", async (original) => ({
  ...(await original<object>()),
  webhookSigningSecretService: { loadForDelivery: mocks.loadForDelivery },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookDeliveries: mocks.enqueue,
  enqueueWebhookBusyDrain: mocks.enqueueBusyDrain,
  enqueueWebhookResume: mocks.enqueueResume,
  enqueueWebhookDrain: mocks.enqueueDrain,
}))
vi.mock("../src/webhook-delivery/busy", () => ({
  markWebhookBusy: mocks.markBusy,
  wakeNextWhenBusy: mocks.wakeNext,
}))
vi.mock("../src/webhook-delivery/permits", () => ({
  acquireDeliveryPermit: mocks.acquirePermit,
}))
vi.mock("../src/env", () => ({ env: mocks.env }))
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: mocks.isBlockedWorkspace,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: mocks.warn, error: vi.fn() },
}))
vi.mock("../src/webhook-delivery/breaker", () => ({
  recordDeliveryFailure: mocks.recordDeliveryFailure,
  recordDeliverySuccess: mocks.recordDeliverySuccess,
  clearBreakerTrip: mocks.clearTrip,
}))

const { deliverWebhook } = await import("../src/webhook-delivery/deliver")

type Seen = { headers: IncomingMessage["headers"]; body: string }

// Standard Webhooks secret: "whsec_" + base64 of the key bytes.
const KEY = Buffer.from("0123456789abcdef0123456789abcdef")
const SECRET = `whsec_${KEY.toString("base64")}`
const PREVIOUS_KEY = Buffer.from("fedcba9876543210fedcba9876543210")
const PREVIOUS_SECRET = `whsec_${PREVIOUS_KEY.toString("base64")}`

const IN_TIME = /in time/
const ECONNREFUSED_NOTE = /ECONNREFUSED/

const payload = { event: "message_received", event_id: "message_received-1" }
const ref = {
  id: "7",
  createdAt: "2026-01-01T00:00:00.000Z",
  webhookId: "w1",
  workspaceId: "ws1",
}

let server: Server
let port: number
let seen: Seen[]
let respond: (response: import("node:http").ServerResponse) => void

const deliveryRow = (attemptCount = 1, claimToken = "tok") => ({
  ...ref,
  createdAt: new Date(ref.createdAt),
  eventId: "message_received-1",
  payload,
  attemptCount,
  claimToken,
  status: "processing",
})

const webhookState = (overrides: Record<string, unknown> = {}) => ({
  id: "w1",
  workspaceId: "ws1",
  url: `http://hook.test:${port}/in`,
  active: true,
  disabledAt: null,
  pausedUntil: null,
  secrets: [SECRET],
  ...overrides,
})

const settlementOf = () => mocks.settle.mock.calls[0]?.[0].settlement

beforeEach(async () => {
  seen = []
  respond = (response) => {
    response.statusCode = 200
    response.end("ok")
  }
  server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => {
      body += chunk
    })
    request.on("end", () => {
      seen.push({ headers: request.headers, body })
      respond(response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  port = (server.address() as AddressInfo).port

  vi.clearAllMocks()
  mocks.env.WEBHOOK_DELIVERY_TIMEOUT_MS = 300
  mocks.claim.mockResolvedValue(deliveryRow())
  mocks.settle.mockResolvedValue(true)
  mocks.isBlockedWorkspace.mockResolvedValue(false)
  mocks.loadForDelivery.mockImplementation(async () => webhookState())
  mocks.checkSsrfSafety.mockResolvedValue({
    unsafe: false,
    resolvedIps: ["127.0.0.1"],
  })
  mocks.recordDeliveryFailure.mockResolvedValue(false)
  mocks.enqueue.mockResolvedValue(undefined)
  mocks.enqueueBusyDrain.mockResolvedValue(undefined)
  mocks.markBusy.mockResolvedValue(undefined)
  mocks.wakeNext.mockResolvedValue(undefined)
  mocks.enqueueResume.mockResolvedValue(undefined)
  mocks.enqueueDrain.mockResolvedValue(undefined)
  mocks.recordDeliverySuccess.mockResolvedValue(undefined)
  mocks.releasePermit.mockResolvedValue(undefined)
  mocks.acquirePermit.mockResolvedValue(mocks.releasePermit)
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

describe("deliverWebhook outcomes", () => {
  test.each([
    [200, "succeeded"],
    [204, "succeeded"],
    [400, "failed"],
    [404, "failed"],
    [301, "failed"],
    [408, "retry"],
    [429, "retry"],
    [500, "retry"],
    [503, "retry"],
  ])("answer %i settles as %s", async (status, outcome) => {
    respond = (response) => {
      response.statusCode = status
      response.end()
    }

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({
      outcome,
      lastResponseStatus: status,
    })
    expect(seen).toHaveLength(1)
  })

  test("a retry honors a longer Retry-After and the schedule otherwise", async () => {
    respond = (response) => {
      response.statusCode = 503
      response.setHeader("retry-after", "300")
      response.end()
    }
    const before = Date.now()

    await deliverWebhook(ref)

    const { nextAttemptAt } = settlementOf()
    expect(nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(299_000)
    expect(nextAttemptAt.getTime() - before).toBeLessThan(305_000)
  })

  test("the third attempt that fails is final", async () => {
    mocks.claim.mockResolvedValue(deliveryRow(3))
    respond = (response) => {
      response.statusCode = 500
      response.end()
    }

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({
      outcome: "failed",
      lastResponseStatus: 500,
    })
  })

  test("an endpoint that does not answer in time is retried", async () => {
    respond = () => undefined

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({
      outcome: "retry",
      lastResponseStatus: null,
    })
    expect(settlementOf().lastError).toMatch(IN_TIME)
  })

  test("a refused connection is retried and says why", async () => {
    const closedPort = port
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ url: `http://hook.test:${closedPort}/in` }),
    )

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "retry" })
    expect(settlementOf().lastError).toMatch(ECONNREFUSED_NOTE)
  })

  test("410 fails the delivery and disables the webhook, without feeding the breaker", async () => {
    respond = (response) => {
      response.statusCode = 410
      response.end()
    }

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "failed" })
    expect(mocks.disable).toHaveBeenCalledWith({
      id: "w1",
      workspaceId: "ws1",
      reason: expect.stringContaining("410"),
    })
    expect(mocks.recordDeliveryFailure).not.toHaveBeenCalled()
  })
})

describe("deliverWebhook wake-up", () => {
  test("a retry enqueues a wake-up for its next attempt time", async () => {
    respond = (response) => {
      response.statusCode = 503
      response.end()
    }

    await deliverWebhook(ref)

    expect(mocks.enqueue).toHaveBeenCalledWith([
      {
        id: "7",
        createdAt: new Date(ref.createdAt),
        webhookId: "w1",
        workspaceId: "ws1",
        attemptCount: 1,
        runAt: settlementOf().nextAttemptAt,
      },
    ])
  })

  test("a lease-too-short deferral still enqueues its own wake-up", async () => {
    mocks.env.WEBHOOK_DELIVERY_TIMEOUT_MS = 60_000

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "deferred" })
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["succeeded", 200],
    ["failed", 400],
  ])("a %s delivery enqueues nothing", async (_outcome, status) => {
    respond = (response) => {
      response.statusCode = status
      response.end()
    }

    await deliverWebhook(ref)

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a lost claim enqueues nothing", async () => {
    mocks.settle.mockResolvedValue(false)
    respond = (response) => {
      response.statusCode = 503
      response.end()
    }

    await deliverWebhook(ref)

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failing enqueue is logged with the error and does not throw", async () => {
    const err = new Error("redis down")
    mocks.enqueue.mockRejectedValue(err)
    respond = (response) => {
      response.statusCode = 503
      response.end()
    }

    await expect(deliverWebhook(ref)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      expect.any(String),
    )
  })
})

describe("deliverWebhook early wake-up", () => {
  beforeEach(() => {
    mocks.claim.mockResolvedValue(null)
  })

  test("a pending row not yet due by the database clock is queued again for the remaining time, under its own id", async () => {
    mocks.getDueIn.mockResolvedValue({ status: "pending", dueInMs: 3000 })
    const before = Date.now()

    await deliverWebhook(ref)

    expect(mocks.getDueIn).toHaveBeenCalledWith({
      ...ref,
      createdAt: new Date(ref.createdAt),
    })
    const [[[queued]]] = mocks.enqueue.mock.calls
    expect(queued).toMatchObject({ id: "7", isRewake: true })
    expect(queued.runAt.getTime()).toBeGreaterThanOrEqual(before + 3000)
    expect(queued.runAt.getTime()).toBeLessThanOrEqual(Date.now() + 3000)
  })

  test.each([
    ["leased", { status: "processing", dueInMs: 9000 }],
    ["succeeded", { status: "succeeded", dueInMs: 0 }],
    ["failed", { status: "failed", dueInMs: 0 }],
    ["already due", { status: "pending", dueInMs: 0 }],
    [
      "stale: due far beyond clock skew",
      { status: "pending", dueInMs: 600_000 },
    ],
    ["missing", null],
  ])("a %s row is not queued again", async (_state, row) => {
    mocks.getDueIn.mockResolvedValue(row)

    await deliverWebhook(ref)

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a rewake job that loses its claim neither reads nor queues again", async () => {
    await deliverWebhook({ ...ref, isRewake: true })

    expect(mocks.getDueIn).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failing read or enqueue is logged with the error and does not throw", async () => {
    const err = new Error("db down")
    mocks.getDueIn.mockRejectedValue(err)

    await expect(deliverWebhook(ref)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      expect.any(String),
    )
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})

describe("deliverWebhook address safety", () => {
  test("a private address fails for good and nothing is sent", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({ unsafe: true })

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "failed" })
    expect(seen).toHaveLength(0)
  })

  test("a DNS lookup that failed is retried, not failed", async () => {
    mocks.checkSsrfSafety.mockResolvedValue({
      unsafe: true,
      reason: "lookupFailed",
    })

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "retry" })
    expect(seen).toHaveLength(0)
  })

  test("connects to the validated address while Host keeps the name", async () => {
    await deliverWebhook(ref)

    expect(seen[0].headers.host).toBe(`hook.test:${port}`)
  })
})

describe("deliverWebhook redirects and addresses", () => {
  test("a redirect fails the delivery and its target is never contacted", async () => {
    let targetHits = 0
    const target = createServer((_request, response) => {
      targetHits += 1
      response.end()
    })
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve))
    const targetPort = (target.address() as AddressInfo).port
    respond = (response) => {
      response.statusCode = 302
      response.setHeader("location", `http://127.0.0.1:${targetPort}/steal`)
      response.end()
    }

    await deliverWebhook(ref)
    target.closeAllConnections()
    await new Promise((resolve) => target.close(resolve))

    expect(settlementOf()).toMatchObject({
      outcome: "failed",
      lastResponseStatus: 302,
    })
    expect(seen).toHaveLength(1)
    expect(targetHits).toBe(0)
  })

  test("an IPv6 literal target is dialled as is", async () => {
    const v6 = createServer((request, response) => {
      seen.push({ headers: request.headers, body: "" })
      response.end("ok")
    })
    await new Promise<void>((resolve) => v6.listen(0, "::1", resolve))
    const v6Port = (v6.address() as AddressInfo).port
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ url: `http://[::1]:${v6Port}/in` }),
    )
    mocks.checkSsrfSafety.mockResolvedValue({
      unsafe: false,
      resolvedIps: ["::1"],
    })

    await deliverWebhook(ref)
    v6.closeAllConnections()
    await new Promise((resolve) => v6.close(resolve))

    expect(settlementOf()).toMatchObject({ outcome: "succeeded" })
    expect(seen).toHaveLength(1)
  })
})

describe("deliverWebhook lease", () => {
  test("a lease that cannot cover the request defers the row without sending", async () => {
    // The address lookup is slow: it eats the lease (11s) down below the request time.
    vi.useFakeTimers({ toFake: ["Date"] })
    mocks.checkSsrfSafety.mockImplementation(() => {
      vi.setSystemTime(Date.now() + 9000)
      return Promise.resolve({ unsafe: false, resolvedIps: ["127.0.0.1"] })
    })

    await deliverWebhook(ref)
    vi.useRealTimers()

    expect(seen).toHaveLength(0)
    expect(settlementOf()).toMatchObject({ outcome: "deferred" })
    expect(mocks.recordDeliveryFailure).not.toHaveBeenCalled()
  })

  test("a lease that expires during a slow request: the second claimer wins, the first drops its outcome", async () => {
    // Fenced store: settle succeeds only for the token that currently owns the row.
    let owner = "first"
    mocks.claim.mockImplementation(({ claimToken }) => {
      owner = claimToken
      return Promise.resolve(deliveryRow(1, claimToken))
    })
    mocks.settle.mockImplementation(({ claimToken }) =>
      Promise.resolve(claimToken === owner),
    )
    respond = (response) => {
      owner = "second-claimer"
      response.statusCode = 410
      response.end()
    }

    await deliverWebhook(ref)

    expect(mocks.settle).toHaveBeenCalledTimes(1)
    await expect(mocks.settle.mock.results[0].value).resolves.toBe(false)
    expect(mocks.disable).not.toHaveBeenCalled()
    expect(mocks.recordDeliveryFailure).not.toHaveBeenCalled()
  })
})

describe("deliverWebhook request", () => {
  test("sends Standard Webhooks headers whose signature verifies independently", async () => {
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ secrets: [SECRET, PREVIOUS_SECRET] }),
    )

    await deliverWebhook(ref)

    const { headers, body } = seen[0]
    expect(body).toBe(JSON.stringify(payload))
    expect(headers["content-type"]).toBe("application/json")
    expect(headers["user-agent"]).toBe("Webhook/1.0")
    expect(headers["webhook-id"]).toBe("message_received-1@w1")
    const signed = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`
    const expected = [KEY, PREVIOUS_KEY].map(
      (key) =>
        `v1,${createHmac("sha256", key).update(signed).digest("base64")}`,
    )
    expect(headers["webhook-signature"]).toBe(expected.join(" "))
    expect(
      Math.abs(Number(headers["webhook-timestamp"]) - Date.now() / 1000),
    ).toBeLessThan(5)
  })

  test("the webhook-id stays the same on a retry of the same event", async () => {
    await deliverWebhook(ref)
    mocks.claim.mockResolvedValue(deliveryRow(2))
    await deliverWebhook(ref)

    expect(seen[1].headers["webhook-id"]).toBe(seen[0].headers["webhook-id"])
  })
})

describe("deliverWebhook webhook state", () => {
  test("a deleted webhook skips the row", async () => {
    mocks.loadForDelivery.mockResolvedValue(null)

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "skipped" })
    expect(seen).toHaveLength(0)
  })

  test.each([
    ["disabled", { disabledAt: new Date() }],
    ["switched off", { active: false }],
  ])("a %s webhook skips the row", async (_name, overrides) => {
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState(overrides),
    )

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "skipped" })
    expect(seen).toHaveLength(0)
  })

  test("a row held by a pause gets no wake-up of its own: the webhook's resume job wakes it", async () => {
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ pausedUntil: new Date(Date.now() + 5 * 60_000) }),
    )

    await deliverWebhook(ref)

    expect(mocks.settle).toHaveBeenCalledTimes(1)
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a paused webhook defers the row to the end of the pause, refunding the attempt", async () => {
    const pausedUntil = new Date(Date.now() + 5 * 60_000)
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ pausedUntil }),
    )

    await deliverWebhook(ref)

    expect(settlementOf()).toEqual({
      outcome: "deferred",
      nextAttemptAt: pausedUntil,
    })
    expect(seen).toHaveLength(0)
  })

  test("a pause that has ended delivers", async () => {
    mocks.loadForDelivery.mockImplementation(async () =>
      webhookState({ pausedUntil: new Date(Date.now() - 1000) }),
    )

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "succeeded" })
  })

  test("a blocked workspace skips the row", async () => {
    mocks.isBlockedWorkspace.mockResolvedValue(true)

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "skipped" })
    expect(seen).toHaveLength(0)
  })
})

describe("deliverWebhook a failure after the claim", () => {
  test("a database error loading the webhook settles the row as a retry that says why", async () => {
    mocks.loadForDelivery.mockRejectedValue(new Error("connection reset"))

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({
      outcome: "retry",
      lastError: "Internal error preparing the delivery",
    })
    expect(mocks.settle.mock.calls[0][0].claimToken).toBe(
      mocks.claim.mock.calls[0][0].claimToken,
    )
    expect(seen).toHaveLength(0)
  })

  test("the attempt budget still applies: the last attempt fails for good", async () => {
    mocks.claim.mockResolvedValue(deliveryRow(3))
    mocks.loadForDelivery.mockRejectedValue(new Error("connection reset"))

    await deliverWebhook(ref)

    expect(settlementOf()).toMatchObject({ outcome: "failed" })
  })

  test("a lost claim while settling the error is dropped without throwing", async () => {
    mocks.checkSsrfSafety.mockRejectedValue(new Error("boom"))
    mocks.settle.mockResolvedValue(false)

    await expect(deliverWebhook(ref)).resolves.toBeUndefined()
    expect(mocks.recordDeliveryFailure).not.toHaveBeenCalled()
  })
})

describe("deliverWebhook claim", () => {
  test("a row someone else holds is left alone", async () => {
    mocks.claim.mockResolvedValue(null)

    await deliverWebhook(ref)

    expect(seen).toHaveLength(0)
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a lost lease drops the outcome: no breaker, no disable", async () => {
    mocks.settle.mockResolvedValue(false)
    respond = (response) => {
      response.statusCode = 410
      response.end()
    }

    await deliverWebhook(ref)

    expect(mocks.disable).not.toHaveBeenCalled()
    expect(mocks.recordDeliveryFailure).not.toHaveBeenCalled()
    expect(mocks.recordDeliverySuccess).not.toHaveBeenCalled()
  })

  test("settles with the token it claimed with", async () => {
    await deliverWebhook(ref)

    const claimToken = mocks.claim.mock.calls[0][0].claimToken
    expect(mocks.settle.mock.calls[0][0].claimToken).toBe(claimToken)
  })
})

describe("deliverWebhook circuit breaker", () => {
  const failWith = (status: number) => {
    respond = (response) => {
      response.statusCode = status
      response.end()
    }
  }

  test("a success is reported so the streak ends", async () => {
    await deliverWebhook(ref)

    expect(mocks.recordDeliverySuccess).toHaveBeenCalledWith("w1")
  })

  test("a failed attempt is counted", async () => {
    failWith(500)

    await deliverWebhook(ref)

    expect(mocks.recordDeliveryFailure).toHaveBeenCalledWith("w1")
    expect(mocks.pauseUntil).not.toHaveBeenCalled()
  })

  test("reaching the threshold pauses the webhook for the configured time", async () => {
    failWith(500)
    mocks.recordDeliveryFailure.mockResolvedValue(true)
    const before = Date.now()

    await deliverWebhook(ref)

    const { pausedUntil, id, workspaceId } = mocks.pauseUntil.mock.calls[0][0]
    expect({ id, workspaceId }).toEqual({ id: "w1", workspaceId: "ws1" })
    expect(pausedUntil.getTime() - before).toBeGreaterThanOrEqual(599_000)
    expect(mocks.disable).not.toHaveBeenCalled()
  })

  test("a pause that cannot be recorded drops the trip marker, so failures count again", async () => {
    failWith(500)
    mocks.recordDeliveryFailure.mockResolvedValue(true)
    mocks.pauseUntil.mockRejectedValueOnce(new Error("db down"))

    await expect(deliverWebhook(ref)).rejects.toThrow("db down")

    expect(mocks.clearTrip).toHaveBeenCalledWith("w1")
    expect(mocks.enqueueResume).not.toHaveBeenCalled()
  })

  test("pausing schedules exactly one resume job, for the end of that pause", async () => {
    failWith(500)
    mocks.recordDeliveryFailure.mockResolvedValue(true)

    await deliverWebhook(ref)

    const { pausedUntil } = mocks.pauseUntil.mock.calls[0][0]
    expect(mocks.enqueueResume).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueResume).toHaveBeenCalledWith({
      pausedUntil,
      webhookId: "w1",
      workspaceId: "ws1",
    })
  })

  test("a resume job that cannot be queued is logged, never thrown: the sweeper is the net", async () => {
    failWith(500)
    mocks.recordDeliveryFailure.mockResolvedValue(true)
    mocks.enqueueResume.mockRejectedValue(new Error("redis down"))

    await expect(deliverWebhook(ref)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.stringContaining("end of a webhook pause"),
    )
  })

  test("a failure that does not pause schedules no resume", async () => {
    failWith(500)

    await deliverWebhook(ref)

    expect(mocks.enqueueResume).not.toHaveBeenCalled()
  })

  test("the success of a probe starts the drain where the probe stopped", async () => {
    const after = { createdAt: "2026-01-01T00:00:00.000Z", id: "9" }
    mocks.recordDeliverySuccess.mockResolvedValue(after)

    await deliverWebhook(ref)

    expect(mocks.enqueueDrain).toHaveBeenCalledWith({
      after,
      webhookId: "w1",
      workspaceId: "ws1",
    })
  })

  test("an ordinary success drains nothing", async () => {
    await deliverWebhook(ref)

    expect(mocks.enqueueDrain).not.toHaveBeenCalled()
  })
})

describe("deliverWebhook in-flight cap", () => {
  test("a webhook at its cap drops the job and arms the webhook's busy drain, claiming nothing", async () => {
    mocks.acquirePermit.mockResolvedValue(undefined)

    await deliverWebhook(ref)

    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.markBusy).toHaveBeenCalledWith("w1")
    expect(mocks.wakeNext).not.toHaveBeenCalled()
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledWith({
      webhookId: "w1",
      workspaceId: "ws1",
    })
  })

  test("a backlog turned away arms the same drain every time, never a job per row", async () => {
    mocks.acquirePermit.mockResolvedValue(undefined)

    await deliverWebhook(ref)
    await deliverWebhook({ ...ref, id: "8" })
    await deliverWebhook({ ...ref, id: "9" })

    const armed = mocks.enqueueBusyDrain.mock.calls.map(([input]) => input)
    expect(new Set(armed.map((input) => JSON.stringify(input))).size).toBe(1)
  })

  test("a drain that cannot be armed is logged and the row is left to the sweeper", async () => {
    mocks.acquirePermit.mockResolvedValue(undefined)
    mocks.enqueueBusyDrain.mockRejectedValue(new Error("redis down"))

    await expect(deliverWebhook(ref)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("the permit lasts at least the whole lease and is returned after a delivery", async () => {
    await deliverWebhook(ref)

    // timeout 300ms + 10s margin, rounded up to whole seconds.
    expect(mocks.acquirePermit).toHaveBeenCalledWith("w1", 11_000)
    expect(mocks.releasePermit).toHaveBeenCalledTimes(1)
  })

  test("a finished delivery wakes the next row of its webhook after returning its permit", async () => {
    const order: string[] = []
    mocks.releasePermit.mockImplementation(async () => order.push("release"))
    mocks.wakeNext.mockImplementation(async () => order.push("wake"))

    await deliverWebhook(ref)

    expect(order).toEqual(["release", "wake"])
    expect(mocks.wakeNext).toHaveBeenCalledWith({
      webhookId: "w1",
      workspaceId: "ws1",
    })
  })

  test("a delivery that throws still wakes the next row", async () => {
    mocks.claim.mockRejectedValue(new Error("db down"))

    await expect(deliverWebhook(ref)).rejects.toThrow("db down")
    expect(mocks.wakeNext).toHaveBeenCalledTimes(1)
  })

  test("the permit is returned when the attempt throws", async () => {
    mocks.claim.mockRejectedValue(new Error("db down"))

    await expect(deliverWebhook(ref)).rejects.toThrow("db down")
    expect(mocks.releasePermit).toHaveBeenCalledTimes(1)
  })
})
