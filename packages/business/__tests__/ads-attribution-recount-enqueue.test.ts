import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  adsAttributionQueue: { add: mocks.add },
  buildAdsAttributionRecountJob: (data: unknown) => ({
    name: "recount",
    data: { type: "recount", data },
  }),
  buildAdsAttributionOrderJob: (data: unknown) => ({
    name: "order",
    data: { type: "order", data },
  }),
  buildAdsAttributionContactOrdersJob: (data: unknown) => ({
    name: "contactOrders",
    data: { type: "contactOrders", data },
  }),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  AD_TOUCH_LOOKBACK_MS: 7 * 24 * 60 * 60 * 1000,
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))

const {
  enqueueAdsAttributionRecount,
  enqueueAdsAttributionRecountForTouches,
  enqueueContactOrdersRecountForTouches,
  enqueueOrderRecount,
} = await import("../src/ads-attribution/recount-enqueue")

const at = new Date("2026-12-01T10:00:00.000Z")

describe("enqueueAdsAttributionRecount", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.add.mockResolvedValue(undefined)
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })
  afterEach(() => {
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })

  test("queues the range as ISO times", async () => {
    await enqueueAdsAttributionRecount({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      from: at,
      to: new Date("2026-12-02T10:00:00.000Z"),
    })

    expect(mocks.add).toHaveBeenCalledWith("recount", {
      type: "recount",
      data: {
        workspaceId: "ws-1",
        contactInboxId: "ci-1",
        from: "2026-12-01T10:00:00.000Z",
        to: "2026-12-02T10:00:00.000Z",
      },
    })
  })

  test("touches recount from the earliest stored time to 7 days after the latest", async () => {
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      contactInboxId: "ci-1",
      touches: [
        { occurredAt: at },
        { occurredAt: new Date("2026-11-30T10:00:00.000Z") },
      ],
    })

    expect(mocks.add.mock.calls[0]?.[1]).toMatchObject({
      data: {
        from: "2026-11-30T10:00:00.000Z",
        to: "2026-12-08T10:00:00.000Z",
      },
    })
  })

  test("touches also recount the contact's orders created in the next 7 days, on any inbox", async () => {
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      contactInboxId: "ci-1",
      touches: [
        { occurredAt: at },
        { occurredAt: new Date("2026-11-30T10:00:00.000Z") },
      ],
    })

    expect(mocks.add).toHaveBeenCalledWith("contactOrders", {
      type: "contactOrders",
      data: {
        workspaceId: "ws-1",
        contactId: "c-1",
        from: "2026-11-30T10:00:00.000Z",
        to: "2026-12-08T10:00:00.000Z",
      },
    })
  })

  test("the contact orders range never reaches past now", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-03T10:00:00.000Z"))
      await enqueueAdsAttributionRecountForTouches({
        workspaceId: "ws-1",
        contactId: "c-1",
        contactInboxId: "ci-1",
        touches: [{ occurredAt: at }],
      })

      expect(mocks.add).toHaveBeenCalledWith(
        "contactOrders",
        expect.objectContaining({
          data: expect.objectContaining({ to: "2026-12-03T10:00:00.000Z" }),
        }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  test("a stalled message recount does not delay the contact orders recount", async () => {
    vi.useFakeTimers()
    try {
      mocks.add.mockReturnValue(new Promise(() => undefined))

      const enqueued = enqueueAdsAttributionRecountForTouches({
        workspaceId: "ws-1",
        contactId: "c-1",
        contactInboxId: "ci-1",
        touches: [{ occurredAt: at }],
      })
      expect(mocks.add).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(2000)

      await expect(enqueued).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  test("a touch stored with a message queues only the contact orders recount", async () => {
    await enqueueContactOrdersRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      touches: [{ occurredAt: at }],
    })

    expect(mocks.add).toHaveBeenCalledOnce()
    expect(mocks.add).toHaveBeenCalledWith("contactOrders", {
      type: "contactOrders",
      data: {
        workspaceId: "ws-1",
        contactId: "c-1",
        from: "2026-12-01T10:00:00.000Z",
        to: "2026-12-08T10:00:00.000Z",
      },
    })
  })

  test("a message without a touch queues no orders recount", async () => {
    await enqueueContactOrdersRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      touches: [],
    })

    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("no recorded touch queues nothing", async () => {
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      contactInboxId: "ci-1",
      touches: [],
    })

    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a queue failure is logged, never thrown to the writer that committed", async () => {
    const err = new Error("redis down")
    mocks.add.mockRejectedValue(err)

    await expect(
      enqueueAdsAttributionRecount({
        workspaceId: "ws-1",
        contactInboxId: "ci-1",
        from: at,
        to: at,
      }),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err }),
      "ads-attribution: recount enqueue failed",
    )
  })

  test("a queue that never answers is given up on after the bound", async () => {
    vi.useFakeTimers()
    try {
      mocks.add.mockReturnValue(new Promise(() => undefined))

      const enqueued = enqueueAdsAttributionRecount({
        workspaceId: "ws-1",
        contactInboxId: "ci-1",
        from: at,
        to: at,
      })
      await vi.advanceTimersByTimeAsync(2000)

      await expect(enqueued).resolves.toBeUndefined()
      expect(mocks.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        "ads-attribution: recount enqueue failed",
      )
    } finally {
      vi.useRealTimers()
    }
  })

  test("the kill switch off queues nothing", async () => {
    process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"

    await enqueueAdsAttributionRecountForTouches({
      workspaceId: "ws-1",
      contactId: "c-1",
      contactInboxId: "ci-1",
      touches: [{ occurredAt: at }],
    })

    expect(mocks.add).not.toHaveBeenCalled()
  })
})

describe("enqueueOrderRecount", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.add.mockResolvedValue(undefined)
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })
  afterEach(() => {
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })

  test("queues the order identity only", async () => {
    await enqueueOrderRecount({ workspaceId: "ws-1", orderId: "o-1" })

    expect(mocks.add).toHaveBeenCalledWith("order", {
      type: "order",
      data: { workspaceId: "ws-1", orderId: "o-1" },
    })
  })

  test("the job has no custom id, so a later change of the same order is queued too", async () => {
    await enqueueOrderRecount({ workspaceId: "ws-1", orderId: "o-1" })
    await enqueueOrderRecount({ workspaceId: "ws-1", orderId: "o-1" })

    expect(mocks.add).toHaveBeenCalledTimes(2)
    expect(mocks.add.mock.calls.every((call) => call.length === 2)).toBe(true)
  })

  test("a queue failure is logged, never thrown to the writer that committed", async () => {
    const err = new Error("redis down")
    mocks.add.mockRejectedValue(err)

    await expect(
      enqueueOrderRecount({ workspaceId: "ws-1", orderId: "o-1" }),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err, orderId: "o-1" }),
      "ads-attribution: order recount enqueue failed",
    )
  })

  test("a queue that never answers is given up on after the bound", async () => {
    vi.useFakeTimers()
    try {
      mocks.add.mockReturnValue(new Promise(() => undefined))

      const enqueued = enqueueOrderRecount({
        workspaceId: "ws-1",
        orderId: "o-1",
      })
      await vi.advanceTimersByTimeAsync(2000)

      await expect(enqueued).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  test("the kill switch off queues nothing", async () => {
    process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"

    await enqueueOrderRecount({ workspaceId: "ws-1", orderId: "o-1" })

    expect(mocks.add).not.toHaveBeenCalled()
  })
})
