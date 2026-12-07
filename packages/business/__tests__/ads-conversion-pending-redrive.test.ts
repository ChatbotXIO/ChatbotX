import { beforeEach, describe, expect, test, vi } from "vitest"
import { metaCapiSweepErrors } from "../src/meta-conversions/failure-reason"

const mocks = vi.hoisted(() => ({
  claimStalePending: vi.fn(),
  listExpiredPending: vi.fn(),
  listStaleSending: vi.fn(),
  releaseClaim: vi.fn(),
  terminalTransition: vi.fn(),
  getJob: vi.fn(),
  enqueueIntegrationJob: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionEventRepository: {
    claimStalePending: mocks.claimStalePending,
    listExpiredPending: mocks.listExpiredPending,
    listStaleSending: mocks.listStaleSending,
    releaseClaim: mocks.releaseClaim,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendConversionEvent: "sendConversionEvent" },
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
  integrationQueue: { getJob: mocks.getJob },
}))
vi.mock("../src/conversions/terminal-transition", () => ({
  adsConversionTerminalTransition: mocks.terminalTransition,
}))
vi.mock("../src/contact-referral-event/service", () => ({
  contactReferralEventService: {},
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const {
  redriveStalePendingAdsConversionEvents,
  ADS_REDRIVE_BATCH_SIZE,
  ADS_REDRIVE_STALE_AFTER_MS,
} = await import("../src/ads-conversion/pending-redrive")

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-04T10:00:00Z")
const event = (id: string) => ({ id, workspaceId: "1" })
const job = (state: string) => ({
  getState: vi.fn().mockResolvedValue(state),
  remove: vi.fn().mockResolvedValue(undefined),
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.enqueueIntegrationJob.mockResolvedValue(undefined)
  mocks.getJob.mockResolvedValue(null)
  mocks.listExpiredPending.mockResolvedValue([])
  mocks.claimStalePending.mockResolvedValue([])
  mocks.listStaleSending.mockResolvedValue([])
  mocks.terminalTransition.mockResolvedValue({})
})

describe("redriveStalePendingAdsConversionEvents", () => {
  test("claims one bounded batch of stale rows and enqueues each under its deterministic job id", async () => {
    mocks.claimStalePending.mockResolvedValue([event("11"), event("12")])

    const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(mocks.claimStalePending).toHaveBeenCalledWith({
      staleBefore: new Date(NOW.getTime() - ADS_REDRIVE_STALE_AFTER_MS),
      occurredAfter: new Date(NOW.getTime() - SEVEN_DAYS_MS),
      limit: ADS_REDRIVE_BATCH_SIZE,
    })
    const jobIds = mocks.enqueueIntegrationJob.mock.calls.map(
      ([, options]) => options.jobId,
    )
    expect(jobIds).toEqual(["ads-conversion-send-11", "ads-conversion-send-12"])
    expect(jobIds.every((id) => !id.includes(":"))).toBe(true)
    expect(summary).toEqual({
      expired: 0,
      claimed: 2,
      enqueued: 2,
      alive: 0,
      failed: 0,
      staleReleased: 0,
      staleEnded: 0,
    })
  })

  test("a row whose job is still queued or running is left alone", async () => {
    mocks.claimStalePending.mockResolvedValue([event("11")])
    mocks.getJob.mockResolvedValue(job("delayed"))

    const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    expect(summary.alive).toBe(1)
  })

  test("a finished job BullMQ still retains is removed first, or the add would be swallowed", async () => {
    const retained = job("failed")
    mocks.claimStalePending.mockResolvedValue([event("11")])
    mocks.getJob.mockResolvedValue(retained)

    await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(retained.remove).toHaveBeenCalledOnce()
    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledOnce()
  })

  test("a failed enqueue is counted and does not stop the rest of the batch", async () => {
    mocks.claimStalePending.mockResolvedValue([event("11"), event("12")])
    mocks.enqueueIntegrationJob
      .mockRejectedValueOnce(new Error("redis down"))
      .mockResolvedValueOnce(undefined)

    const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(summary).toEqual({
      expired: 0,
      claimed: 2,
      enqueued: 1,
      alive: 0,
      failed: 1,
      staleReleased: 0,
      staleEnded: 0,
    })
  })

  test("rows past the 7-day window Meta accepts are ended as failed through the terminal transition, not redriven", async () => {
    mocks.listExpiredPending.mockResolvedValue([event("21"), event("22")])

    const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(mocks.listExpiredPending).toHaveBeenCalledWith({
      occurredBefore: new Date(NOW.getTime() - SEVEN_DAYS_MS),
      limit: ADS_REDRIVE_BATCH_SIZE,
    })
    expect(mocks.terminalTransition).toHaveBeenCalledWith({
      id: "21",
      workspaceId: "1",
      from: "pending",
      to: "failed",
      capiError: metaCapiSweepErrors.expired,
    })
    expect(summary.expired).toBe(2)
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("an expiry that lost the compare-and-set to a send is not counted, and an expiry error does not stop the batch", async () => {
    mocks.listExpiredPending.mockResolvedValue([
      event("21"),
      event("22"),
      event("23"),
    ])
    mocks.terminalTransition
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("workspace gone"))
      .mockResolvedValueOnce({})

    const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

    expect(summary).toMatchObject({ expired: 1, failed: 1 })
  })

  describe("stale send leases", () => {
    const lease = (id: string, sendStartedAt: Date | null) => ({
      id,
      workspaceId: "1",
      claimToken: `token-${id}`,
      sendStartedAt,
    })

    test("looks for leases older than the stale window", async () => {
      await redriveStalePendingAdsConversionEvents(() => NOW)

      expect(mocks.listStaleSending).toHaveBeenCalledWith({
        olderThanMs: 15 * 60 * 1000,
        limit: ADS_REDRIVE_BATCH_SIZE,
      })
    })

    test("a lease whose request never started is given back under its token and queued again", async () => {
      mocks.listStaleSending.mockResolvedValue([lease("31", null)])
      mocks.releaseClaim.mockResolvedValue(event("31"))

      const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

      expect(mocks.releaseClaim).toHaveBeenCalledWith({
        id: "31",
        workspaceId: "1",
        claimToken: "token-31",
        onlyUnstarted: true,
      })
      expect(mocks.enqueueIntegrationJob).toHaveBeenCalledOnce()
      expect(mocks.terminalTransition).not.toHaveBeenCalled()
      expect(summary).toMatchObject({ staleReleased: 1, staleEnded: 0 })
    })

    test("a lease whose request had started ends as outcomeUnknown, fenced by its token, and is never queued", async () => {
      mocks.listStaleSending.mockResolvedValue([lease("32", NOW)])

      const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

      expect(mocks.terminalTransition).toHaveBeenCalledWith({
        id: "32",
        workspaceId: "1",
        from: "sending",
        claimToken: "token-32",
        to: "failed",
        capiError: "capi:outcomeUnknown",
      })
      expect(mocks.releaseClaim).not.toHaveBeenCalled()
      expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
      expect(summary).toMatchObject({ staleReleased: 0, staleEnded: 1 })
    })

    test("a lease a worker finished or released meanwhile changes nothing", async () => {
      mocks.listStaleSending.mockResolvedValue([
        lease("33", null),
        lease("34", NOW),
      ])
      mocks.releaseClaim.mockResolvedValue(null)
      mocks.terminalTransition.mockResolvedValue(null)

      const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

      expect(summary).toMatchObject({ staleReleased: 0, staleEnded: 0 })
      expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    })

    test("one lease that cannot be settled does not stop the rest", async () => {
      mocks.listStaleSending.mockResolvedValue([
        lease("35", NOW),
        lease("36", NOW),
      ])
      mocks.terminalTransition
        .mockRejectedValueOnce(new Error("db down"))
        .mockResolvedValueOnce({})

      const summary = await redriveStalePendingAdsConversionEvents(() => NOW)

      expect(summary).toMatchObject({ staleEnded: 1, failed: 1 })
    })
  })
})
