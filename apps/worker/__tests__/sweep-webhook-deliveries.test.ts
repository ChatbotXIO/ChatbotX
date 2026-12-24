import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listDue: vi.fn(),
  expireStale: vi.fn(),
  enqueue: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  loadCursor: vi.fn(),
  saveCursor: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  webhookDeliveryService: {
    listDue: mocks.listDue,
    expireStale: mocks.expireStale,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookDeliveries: mocks.enqueue,
}))
vi.mock("../src/webhook-delivery/sweep-cursor", () => ({
  loadSweepCursor: mocks.loadCursor,
  saveSweepCursor: mocks.saveCursor,
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: mocks.info, warn: mocks.warn }),
}))

const {
  EXPIRE_BATCH_SIZE,
  EXPIRE_TIME_BUDGET_MS,
  SWEEP_BATCH_SIZE,
  sweepWebhookDeliveries,
} = await import("../src/schedule/handlers/sweep-webhook-deliveries")

const row = (id: string, attemptCount = 1) => ({
  id,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  webhookId: "w1",
  workspaceId: "ws1",
  attemptCount,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listDue.mockResolvedValue({ rows: [], next: null })
  mocks.loadCursor.mockResolvedValue(undefined)
  mocks.saveCursor.mockResolvedValue(undefined)
  mocks.expireStale.mockResolvedValue(0)
  mocks.enqueue.mockResolvedValue(undefined)
})

describe("sweepWebhookDeliveries scan cursor", () => {
  const cursor = (id: string) => ({
    nextAttemptAt: "2026-01-01 00:00:00+00",
    id,
  })

  test("continues from the saved cursor and saves where the scan stopped", async () => {
    mocks.loadCursor.mockResolvedValue(cursor("5"))
    mocks.listDue.mockResolvedValue({ rows: [row("6")], next: cursor("9") })

    await sweepWebhookDeliveries()

    expect(mocks.listDue).toHaveBeenCalledWith(SWEEP_BATCH_SIZE, cursor("5"))
    expect(mocks.saveCursor).toHaveBeenCalledWith(cursor("9"))
  })

  test("at the end of the due rows the cursor is cleared, so the next run starts over", async () => {
    mocks.loadCursor.mockResolvedValue(cursor("5"))

    await sweepWebhookDeliveries()

    expect(mocks.saveCursor).toHaveBeenCalledWith(null)
  })

  test("a failed enqueue keeps the cursor, so the same window is tried again", async () => {
    mocks.listDue.mockResolvedValue({ rows: [row("6")], next: cursor("9") })
    mocks.enqueue.mockRejectedValue(new Error("redis down"))

    await sweepWebhookDeliveries()

    expect(mocks.saveCursor).not.toHaveBeenCalled()
  })
})

describe("sweepWebhookDeliveries", () => {
  test("wakes exactly the due rows of a bounded batch, claiming nothing", async () => {
    mocks.listDue.mockResolvedValue({
      rows: [row("1"), row("2", 2)],
      next: null,
    })

    await sweepWebhookDeliveries()

    expect(mocks.listDue).toHaveBeenCalledWith(SWEEP_BATCH_SIZE, undefined)
    expect(mocks.enqueue).toHaveBeenCalledWith([row("1"), row("2", 2)])
  })

  test("expires stale rows in a bounded batch even when nothing was due", async () => {
    mocks.expireStale.mockResolvedValue(4)

    await sweepWebhookDeliveries()

    expect(mocks.expireStale).toHaveBeenCalledWith(EXPIRE_BATCH_SIZE)
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })

  test("expiry repeats while a batch comes back full, and stops at the first short one", async () => {
    mocks.expireStale
      .mockResolvedValueOnce(EXPIRE_BATCH_SIZE)
      .mockResolvedValueOnce(EXPIRE_BATCH_SIZE)
      .mockResolvedValueOnce(3)

    await sweepWebhookDeliveries()

    expect(mocks.expireStale).toHaveBeenCalledTimes(3)
    expect(mocks.warn).toHaveBeenCalledWith(
      { expired: 2 * EXPIRE_BATCH_SIZE + 3 },
      expect.any(String),
    )
  })

  test("expiry stops repeating once the time budget is spent", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    mocks.expireStale.mockImplementation(() => {
      vi.setSystemTime(Date.now() + EXPIRE_TIME_BUDGET_MS + 1)
      return Promise.resolve(EXPIRE_BATCH_SIZE)
    })

    await sweepWebhookDeliveries()
    vi.useRealTimers()

    expect(mocks.expireStale).toHaveBeenCalledTimes(1)
  })

  test("a failed enqueue does not stop the expiry, and is logged with the error", async () => {
    const err = new Error("redis down")
    mocks.listDue.mockResolvedValue([row("1")])
    mocks.enqueue.mockRejectedValue(err)

    await sweepWebhookDeliveries()

    expect(mocks.expireStale).toHaveBeenCalledTimes(1)
    expect(mocks.warn).toHaveBeenCalledWith({ err }, expect.any(String))
  })

  test("a failed expiry is logged, not thrown", async () => {
    mocks.expireStale.mockRejectedValue(new Error("db down"))

    await expect(sweepWebhookDeliveries()).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})
