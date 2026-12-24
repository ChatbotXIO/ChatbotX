import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getWebhookState: vi.fn(),
  listWaiting: vi.fn(),
  beginProbe: vi.fn(),
  enqueue: vi.fn(),
  enqueueDrain: vi.fn(),
  enqueueBusyDrain: vi.fn(),
  enqueueResume: vi.fn(),
  warn: vi.fn(),
  markBusy: vi.fn(),
  clearBusy: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  webhookDeliveryService: {
    getWebhookState: mocks.getWebhookState,
    listWaiting: mocks.listWaiting,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookBusyDrain: mocks.enqueueBusyDrain,
  enqueueWebhookDeliveries: mocks.enqueue,
  enqueueWebhookDrain: mocks.enqueueDrain,
  enqueueWebhookResume: mocks.enqueueResume,
}))
vi.mock("../src/env", () => ({
  env: { WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK: 4 },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: mocks.warn },
}))
vi.mock("../src/webhook-delivery/busy", () => ({
  markWebhookBusy: mocks.markBusy,
  clearWebhookBusy: mocks.clearBusy,
}))
vi.mock("../src/webhook-delivery/breaker", () => ({
  beginProbe: mocks.beginProbe,
}))

const {
  DRAIN_BATCH_SIZE,
  DRAIN_INTERVAL_MS,
  PROBE_BATCH_SIZE,
  drainBusyWebhook,
  drainWebhookDeliveries,
  resumeWebhookDeliveries,
} = await import("../src/webhook-delivery/resume")

const PAUSED_UNTIL = new Date("2026-01-01T00:10:00.000Z")
const job = {
  pausedUntil: PAUSED_UNTIL.toISOString(),
  webhookId: "w1",
  workspaceId: "ws1",
}

const row = (n: number) => ({
  id: String(n),
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
  webhookId: "w1",
  workspaceId: "ws1",
  attemptCount: 0,
})
const rows = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => row(from + i))
const cursorOf = (r: { id: string }) => ({
  nextAttemptAt: "2026-01-01 00:10:00+00",
  id: r.id,
})
/** What `listWaiting` returns: the rows and the position of the last one. */
const page = (batch: ReturnType<typeof rows>) => {
  const last = batch.at(-1)
  return { rows: batch, last: last ? cursorOf(last) : null }
}

const state = (overrides: Record<string, unknown> = {}) => ({
  active: true,
  disabledAt: null,
  pausedUntil: PAUSED_UNTIL,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWebhookState.mockResolvedValue(state())
  mocks.listWaiting.mockResolvedValue(page(rows(PROBE_BATCH_SIZE)))
  mocks.enqueue.mockResolvedValue(undefined)
  mocks.enqueueDrain.mockResolvedValue(undefined)
  mocks.beginProbe.mockResolvedValue(undefined)
  mocks.enqueueBusyDrain.mockResolvedValue(undefined)
  mocks.enqueueResume.mockResolvedValue(undefined)
})

describe("resumeWebhookDeliveries (the end of a pause)", () => {
  test("wakes only a small probe batch, half-opening the breaker before it is queued", async () => {
    const order: string[] = []
    mocks.beginProbe.mockImplementation(async () => order.push("probe"))
    mocks.enqueue.mockImplementation(async () => order.push("enqueue"))

    await resumeWebhookDeliveries(job)

    expect(mocks.listWaiting).toHaveBeenCalledWith({
      limit: PROBE_BATCH_SIZE,
      webhookId: "w1",
      workspaceId: "ws1",
    })
    expect(order).toEqual(["probe", "enqueue"])
    expect(mocks.enqueue).toHaveBeenCalledWith(rows(PROBE_BATCH_SIZE))
  })

  test("the drain will continue after the last probe row", async () => {
    await resumeWebhookDeliveries(job)

    expect(mocks.beginProbe).toHaveBeenCalledWith(
      "w1",
      cursorOf(row(PROBE_BATCH_SIZE)),
    )
  })

  test.each([
    ["a webhook that is gone", null],
    ["a webhook turned off", state({ active: false })],
    ["a disabled webhook", state({ disabledAt: new Date() })],
    ["a webhook the user already resumed", state({ pausedUntil: null })],
    [
      "a webhook paused again later (its newer job will probe)",
      state({ pausedUntil: new Date(PAUSED_UNTIL.getTime() + 600_000) }),
    ],
  ])("does nothing for %s", async (_name, current) => {
    mocks.getWebhookState.mockResolvedValue(current)

    await resumeWebhookDeliveries(job)

    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("with nothing waiting it neither probes nor half-opens", async () => {
    mocks.listWaiting.mockResolvedValue(page([]))

    await resumeWebhookDeliveries(job)

    expect(mocks.beginProbe).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})

describe("resumeWebhookDeliveries running early (clock skew)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // The worker's clock is 2s past the end of the pause; the database's is not there yet.
    vi.setSystemTime(PAUSED_UNTIL.getTime() + 2000)
    mocks.listWaiting.mockResolvedValue(page([]))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("re-runs itself once, a little later, when nothing was due", async () => {
    await resumeWebhookDeliveries(job)

    expect(mocks.enqueueResume).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueResume).toHaveBeenCalledWith({
      delayMs: 6000,
      isRewake: true,
      pausedUntil: PAUSED_UNTIL,
      webhookId: "w1",
      workspaceId: "ws1",
    })
  })

  test("the re-run never asks for another", async () => {
    await resumeWebhookDeliveries({ ...job, isRewake: true })

    expect(mocks.enqueueResume).not.toHaveBeenCalled()
  })

  test("a job far from the end of the pause is stale, not skewed", async () => {
    vi.setSystemTime(PAUSED_UNTIL.getTime() + 60_000)

    await resumeWebhookDeliveries(job)

    expect(mocks.enqueueResume).not.toHaveBeenCalled()
  })

  test("a re-run that cannot be queued is logged and left to the sweeper", async () => {
    mocks.enqueueResume.mockRejectedValue(new Error("redis down"))

    await expect(resumeWebhookDeliveries(job)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("nothing is re-run when the probe found rows", async () => {
    mocks.listWaiting.mockResolvedValue(page(rows(PROBE_BATCH_SIZE)))

    await resumeWebhookDeliveries(job)

    expect(mocks.enqueueResume).not.toHaveBeenCalled()
  })
})

describe("drainBusyWebhook (a webhook that went over its in-flight cap)", () => {
  const busyJob = { webhookId: "w1", workspaceId: "ws1", bucket: 7 }

  beforeEach(() => {
    mocks.getWebhookState.mockResolvedValue(state({ pausedUntil: null }))
  })

  test("wakes a cap's worth of due rows, oldest first, and re-arms itself", async () => {
    const batch = rows(4)
    mocks.listWaiting.mockResolvedValue(page(batch))

    await drainBusyWebhook(busyJob)

    expect(mocks.listWaiting).toHaveBeenCalledWith({
      limit: 4,
      webhookId: "w1",
      workspaceId: "ws1",
    })
    expect(mocks.enqueue).toHaveBeenCalledWith(batch)
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledWith(
      { webhookId: "w1", workspaceId: "ws1" },
      expect.any(Number),
      7,
    )
    expect(mocks.markBusy).toHaveBeenCalledWith("w1")
  })

  test("stops re-arming when nothing is due any more", async () => {
    mocks.listWaiting.mockResolvedValue(page([]))

    await drainBusyWebhook(busyJob)

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.enqueueBusyDrain).not.toHaveBeenCalled()
    expect(mocks.clearBusy).toHaveBeenCalledWith("w1")
  })

  test("a stalled chain resumes: the heartbeat wakes the due rows although no delivery finished", async () => {
    mocks.listWaiting.mockResolvedValue(page(rows(2)))

    await drainBusyWebhook(busyJob)

    expect(mocks.enqueue).toHaveBeenCalledWith(rows(2))
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["paused", state({ pausedUntil: new Date(Date.now() + 600_000) })],
    ["turned off", state({ active: false, pausedUntil: null })],
    ["disabled", state({ disabledAt: new Date(), pausedUntil: null })],
    ["deleted", null],
  ])("stops, reading nothing, when the webhook is %s", async (_name, current) => {
    mocks.getWebhookState.mockResolvedValue(current)

    await drainBusyWebhook(busyJob)

    expect(mocks.clearBusy).toHaveBeenCalledWith("w1")
    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.enqueueBusyDrain).not.toHaveBeenCalled()
  })
})

describe("drainWebhookDeliveries (after a successful probe)", () => {
  const drainJob = {
    after: { nextAttemptAt: "2026-01-01 00:10:00+00", id: "3" },
    webhookId: "w1",
    workspaceId: "ws1",
  }

  beforeEach(() => {
    mocks.getWebhookState.mockResolvedValue(state({ pausedUntil: null }))
  })

  test("wakes the next batch after the cursor and, when it was full, queues the next step after a gap", async () => {
    const batch = rows(DRAIN_BATCH_SIZE, 4)
    mocks.listWaiting.mockResolvedValue(page(batch))

    await drainWebhookDeliveries(drainJob)

    expect(mocks.listWaiting).toHaveBeenCalledWith({
      after: drainJob.after,
      limit: DRAIN_BATCH_SIZE,
      webhookId: "w1",
      workspaceId: "ws1",
    })
    expect(mocks.enqueue).toHaveBeenCalledWith(batch)
    expect(mocks.enqueueDrain).toHaveBeenCalledWith(
      {
        after: cursorOf(row(3 + DRAIN_BATCH_SIZE)),
        webhookId: "w1",
        workspaceId: "ws1",
      },
      DRAIN_INTERVAL_MS,
    )
  })

  test("a short batch is the end of the drain", async () => {
    mocks.listWaiting.mockResolvedValue(page(rows(DRAIN_BATCH_SIZE - 1, 4)))

    await drainWebhookDeliveries(drainJob)

    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueDrain).not.toHaveBeenCalled()
  })

  test("an empty batch queues nothing", async () => {
    mocks.listWaiting.mockResolvedValue(page([]))

    await drainWebhookDeliveries(drainJob)

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.enqueueDrain).not.toHaveBeenCalled()
  })

  test.each([
    [
      "paused again (the probe failed)",
      state({ pausedUntil: new Date(Date.now() + 600_000) }),
    ],
    ["turned off", state({ active: false, pausedUntil: null })],
    ["disabled", state({ disabledAt: new Date(), pausedUntil: null })],
    ["deleted", null],
  ])("stops, reading nothing, when the webhook is %s", async (_name, current) => {
    mocks.getWebhookState.mockResolvedValue(current)

    await drainWebhookDeliveries(drainJob)

    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.enqueueDrain).not.toHaveBeenCalled()
  })
})
