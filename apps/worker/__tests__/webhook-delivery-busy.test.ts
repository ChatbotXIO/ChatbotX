import { beforeEach, describe, expect, test, vi } from "vitest"
import { webhookBusyKey } from "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"

const mocks = vi.hoisted(() => {
  const store = new Map<string, string>()
  const client = {
    exists: vi.fn((key: string) => Promise.resolve(store.has(key) ? 1 : 0)),
    del: vi.fn((key: string) => Promise.resolve(store.delete(key) ? 1 : 0)),
    set: vi.fn((key: string, value: string, ...rest: unknown[]) => {
      if (rest.includes("NX") && store.has(key)) {
        return Promise.resolve(null)
      }
      store.set(key, value)
      return Promise.resolve("OK")
    }),
  }
  return {
    store,
    client,
    useExisting: vi.fn(() => Promise.resolve(client)),
    listWaiting: vi.fn(),
    getWebhookState: vi.fn(),
    enqueue: vi.fn(),
    enqueueBusyDrain: vi.fn(),
    warn: vi.fn(),
  }
})

vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: mocks.useExisting },
}))
vi.mock("@chatbotx.io/business", () => ({
  webhookDeliveryService: {
    listWaiting: mocks.listWaiting,
    getWebhookState: mocks.getWebhookState,
  },
}))
vi.mock("@chatbotx.io/worker-config", async () => ({
  ...(await import(
    "../../../packages/worker-config/src/queues/webhook-delivery/redis-keys"
  )),
  enqueueWebhookDeliveries: mocks.enqueue,
  enqueueWebhookBusyDrain: mocks.enqueueBusyDrain,
}))
vi.mock("../src/env", () => ({
  env: { WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK: 4 },
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: mocks.warn } }))

const { armBusyDrain, drainBusyWebhook, wakeNextWhenBusy } = await import(
  "../src/webhook-delivery/busy"
)

/** The marker a turned-away wake-up leaves (`armBusyDrain`). */
const makeBusy = () => {
  mocks.store.set(webhookBusyKey("w1"), "1")
}

const ref = { webhookId: "w1", workspaceId: "ws1" }
const row = (n: number) => ({
  id: String(n),
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
  webhookId: "w1",
  workspaceId: "ws1",
  attemptCount: 0,
})
const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => row(i + 1))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.store.clear()
  mocks.useExisting.mockImplementation(() => Promise.resolve(mocks.client))
  mocks.listWaiting.mockResolvedValue({ rows: rows(8), last: null })
  mocks.getWebhookState.mockResolvedValue({
    active: true,
    disabledAt: null,
    pausedUntil: null,
  })
  mocks.enqueue.mockResolvedValue(undefined)
  mocks.enqueueBusyDrain.mockResolvedValue(undefined)
})

describe("wakeNextWhenBusy (throughput follows completions)", () => {
  test("a webhook that is not busy costs one Redis read and no database query", async () => {
    await wakeNextWhenBusy(ref)

    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.getWebhookState).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a busy webhook wakes the oldest due row per finished delivery", async () => {
    makeBusy()

    await wakeNextWhenBusy(ref)

    expect(mocks.listWaiting).toHaveBeenCalledWith({ limit: 8, ...ref })
    expect(mocks.enqueue).toHaveBeenCalledWith([row(1)])
  })

  test("N completions wake N different rows, in order", async () => {
    makeBusy()

    for (let i = 0; i < 5; i++) {
      await wakeNextWhenBusy(ref)
    }

    const woken = mocks.enqueue.mock.calls.map(([batch]) => batch[0].id)
    expect(woken).toEqual(["1", "2", "3", "4", "5"])
  })

  test("concurrent finishers never wake the same row", async () => {
    makeBusy()

    await Promise.all(Array.from({ length: 4 }, () => wakeNextWhenBusy(ref)))

    const woken = mocks.enqueue.mock.calls.flatMap(([batch]) =>
      batch.map((r: { id: string }) => r.id),
    )
    expect(new Set(woken).size).toBe(woken.length)
    expect(woken).toHaveLength(4)
  })

  test.each([
    [
      "paused",
      {
        active: true,
        disabledAt: null,
        pausedUntil: new Date(Date.now() + 600_000),
      },
    ],
    ["turned off", { active: false, disabledAt: null, pausedUntil: null }],
    ["disabled", { active: true, disabledAt: new Date(), pausedUntil: null }],
    ["deleted", null],
  ])("a busy webhook that is %s wakes nothing and stops being busy", async (_name, state) => {
    makeBusy()
    mocks.getWebhookState.mockResolvedValue(state)

    await wakeNextWhenBusy(ref)
    await wakeNextWhenBusy(ref)

    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    // Cleared on the first call, so the second costs no state read.
    expect(mocks.getWebhookState).toHaveBeenCalledTimes(1)
  })

  test("completions stop waking rows the moment the breaker pauses the webhook", async () => {
    makeBusy()

    await wakeNextWhenBusy(ref)
    mocks.getWebhookState.mockResolvedValue({
      active: true,
      disabledAt: null,
      pausedUntil: new Date(Date.now() + 600_000),
    })
    await wakeNextWhenBusy(ref)
    await wakeNextWhenBusy(ref)

    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
  })

  test("the marker is cleared when no due row remains", async () => {
    makeBusy()
    mocks.listWaiting.mockResolvedValue({ rows: [], last: null })

    await wakeNextWhenBusy(ref)
    mocks.listWaiting.mockClear()
    await wakeNextWhenBusy(ref)

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.listWaiting).not.toHaveBeenCalled()
  })

  test("with Redis down it skips quietly and never throws", async () => {
    mocks.useExisting.mockRejectedValue(new Error("redis down"))

    await expect(wakeNextWhenBusy(ref)).resolves.toBeUndefined()
    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a database failure is logged, not thrown into the delivery", async () => {
    makeBusy()
    mocks.listWaiting.mockRejectedValue(new Error("db down"))

    await expect(wakeNextWhenBusy(ref)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe("drainBusyWebhook (the heartbeat of a busy webhook)", () => {
  const busyJob = { ...ref, bucket: 7 }

  test("wakes a cap's worth of due rows, oldest first, and re-arms itself (a stalled chain resumes)", async () => {
    const batch = rows(4)
    mocks.listWaiting.mockResolvedValue({ rows: batch, last: null })

    await drainBusyWebhook(busyJob)

    expect(mocks.listWaiting).toHaveBeenCalledWith({ limit: 4, ...ref })
    expect(mocks.enqueue).toHaveBeenCalledWith(batch)
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledWith(
      ref,
      expect.any(Number),
      7,
    )
    expect(mocks.store.has(webhookBusyKey("w1"))).toBe(true)
  })

  test("stops re-arming, and clears the marker, when nothing is due any more", async () => {
    makeBusy()
    mocks.listWaiting.mockResolvedValue({ rows: [], last: null })

    await drainBusyWebhook(busyJob)

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.enqueueBusyDrain).not.toHaveBeenCalled()
    expect(mocks.store.has(webhookBusyKey("w1"))).toBe(false)
  })

  test.each([
    [
      "paused",
      {
        active: true,
        disabledAt: null,
        pausedUntil: new Date(Date.now() + 600_000),
      },
    ],
    ["turned off", { active: false, disabledAt: null, pausedUntil: null }],
    ["disabled", { active: true, disabledAt: new Date(), pausedUntil: null }],
    ["deleted", null],
  ])("stops, reading nothing, when the webhook is %s", async (_name, state) => {
    makeBusy()
    mocks.getWebhookState.mockResolvedValue(state)

    await drainBusyWebhook(busyJob)

    expect(mocks.store.has(webhookBusyKey("w1"))).toBe(false)
    expect(mocks.listWaiting).not.toHaveBeenCalled()
    expect(mocks.enqueueBusyDrain).not.toHaveBeenCalled()
  })
})

describe("armBusyDrain (a wake-up turned away at the cap)", () => {
  const turnedAway = { ...row(1), createdAt: "2026-01-01T00:00:01.000Z" }

  test("marks the webhook busy and arms its one busy drain", async () => {
    await armBusyDrain(turnedAway)

    expect(mocks.store.has(webhookBusyKey("w1"))).toBe(true)
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueBusyDrain).toHaveBeenCalledWith(ref)
  })

  test("a drain that cannot be armed is logged and the row is left to the sweeper", async () => {
    mocks.enqueueBusyDrain.mockRejectedValue(new Error("redis down"))

    await expect(armBusyDrain(turnedAway)).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalled()
  })
})
