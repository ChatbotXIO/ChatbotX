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
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))

const { enqueueAdsAttributionRecount, enqueueAdsAttributionRecountForTouches } =
  await import("../src/ads-attribution/recount-enqueue")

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

  test("no recorded touch queues nothing", async () => {
    await enqueueAdsAttributionRecountForTouches({
      workspaceId: "ws-1",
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
      contactInboxId: "ci-1",
      touches: [{ occurredAt: at }],
    })

    expect(mocks.add).not.toHaveBeenCalled()
  })
})
