import {
  ChannelDeliveryError,
  ChannelError,
  ChannelErrorCategory,
  DeliveryAcceptance,
} from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ recordFeedback: vi.fn() }))

// What the pacing state does with a reading (ignoring one that says nothing,
// throttling good ones) is tested where it lives (packages/business).
vi.mock("@chatbotx.io/business", () => ({
  recordFeedback: mocks.recordFeedback,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { withInboxSendFeedback } = await import(
  "../src/chat/utils/inbox-send-feedback"
)
const { logger } = await import("../src/lib/logger")

const target = (inboxId: string) => ({ inboxId, channel: "messenger" })
const sent = (rateUsage?: { usagePercent: number; regainAfterMs: null }) => ({
  messageIds: ["m1"],
  sentCount: 1,
  ...(rateUsage ? { rateUsage } : {}),
})
const flush = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  mocks.recordFeedback.mockResolvedValue(undefined)
})

describe("withInboxSendFeedback", () => {
  test("returns the send result unchanged and records a bad reading at once", async () => {
    const result = sent({ usagePercent: 92, regainAfterMs: null })

    await expect(
      withInboxSendFeedback(target("inbox-bad"), async () => result),
    ).resolves.toBe(result)
    await flush()

    expect(mocks.recordFeedback).toHaveBeenCalledWith({
      inboxId: "inbox-bad",
      channel: "messenger",
      signal: { rateLimited: false, usagePercent: 92, regainAfterMs: null },
    })
  })

  test("records a rate-limited error and rethrows the very same error", async () => {
    const error = new ChannelError(
      "slow down",
      ChannelErrorCategory.RATE_LIMITED,
    )

    await expect(
      withInboxSendFeedback(target("inbox-limited"), () =>
        Promise.reject(error),
      ),
    ).rejects.toBe(error)
    await flush()

    expect(mocks.recordFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        inboxId: "inbox-limited",
        signal: { rateLimited: true, usagePercent: null, regainAfterMs: null },
      }),
    )
  })

  test("reads the budget off a partial-success error and keeps its type", async () => {
    const error = new ChannelDeliveryError(
      "second part rejected",
      ChannelErrorCategory.RATE_LIMITED,
      { acceptance: DeliveryAcceptance.partial, acceptedCount: 1 },
    ).setRateUsage({ usagePercent: 100, regainAfterMs: 60_000 })

    await expect(
      withInboxSendFeedback(target("inbox-partial"), () =>
        Promise.reject(error),
      ),
    ).rejects.toBe(error)
    await flush()

    expect(mocks.recordFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: { rateLimited: true, usagePercent: 100, regainAfterMs: 60_000 },
      }),
    )
  })

  test("says nothing about a failure that is not a provider rejection", async () => {
    await expect(
      withInboxSendFeedback(target("inbox-plain"), () =>
        Promise.reject(new Error("boom")),
      ),
    ).rejects.toThrow("boom")
    await flush()

    expect(mocks.recordFeedback).not.toHaveBeenCalled()
  })

  test("ignores a channel the pacing does not know", async () => {
    await withInboxSendFeedback(
      { inboxId: "inbox-x", channel: "not-a-channel" },
      async () => sent({ usagePercent: 99, regainAfterMs: null }),
    )
    await flush()

    expect(mocks.recordFeedback).not.toHaveBeenCalled()
  })

  test("a failing or throwing recordFeedback never changes the send", async () => {
    const bad = sent({ usagePercent: 99, regainAfterMs: null })
    mocks.recordFeedback.mockRejectedValueOnce(new Error("redis down"))
    await expect(
      withInboxSendFeedback(target("inbox-down"), async () => bad),
    ).resolves.toBe(bad)
    await flush()
    expect(logger.warn).toHaveBeenCalledTimes(1)

    mocks.recordFeedback.mockImplementationOnce(() => {
      throw new Error("sync failure")
    })
    await expect(
      withInboxSendFeedback(target("inbox-down"), async () => bad),
    ).resolves.toBe(bad)
    await flush()
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })
})
