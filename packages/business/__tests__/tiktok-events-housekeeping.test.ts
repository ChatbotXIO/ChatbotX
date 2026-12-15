import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listStalePending: vi.fn(),
  touchPending: vi.fn(),
  setEventStatus: vi.fn(),
  freezeReason: vi.fn(),
  enqueue: vi.fn(),
  getJob: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  tiktokEventsRepository: {
    listStalePending: mocks.listStalePending,
    touchPending: mocks.touchPending,
    setEventStatus: mocks.setEventStatus,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueIntegrationJob: mocks.enqueue,
  integrationQueue: { getJob: mocks.getJob },
  IntegrationJobAction: {
    sendTiktokConversionEvent: "sendTiktokConversionEvent",
  },
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: mocks.freezeReason,
}))

import {
  sweepStrandedTiktokEvents,
  TIKTOK_MAX_EVENT_AGE_MS,
  TIKTOK_STRANDED_PENDING_AFTER_MS,
} from "../src/tiktok-events/housekeeping"

const now = new Date("2026-12-14T10:00:00Z")
const event = (id: string, ageMs: number, workspaceId = "1") => ({
  id,
  workspaceId,
  status: "pending",
  createdAt: new Date(now.getTime() - ageMs),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.freezeReason.mockResolvedValue({ freezeReason: null })
  mocks.getJob.mockResolvedValue(null)
})

describe("sweepStrandedTiktokEvents", () => {
  test("reads pending rows untouched past the threshold", async () => {
    mocks.listStalePending.mockResolvedValue([])
    await sweepStrandedTiktokEvents(now)
    expect(mocks.listStalePending).toHaveBeenCalledWith({
      olderThan: new Date(now.getTime() - TIKTOK_STRANDED_PENDING_AFTER_MS),
      limit: expect.any(Number),
    })
  })

  test("queues a stranded event again and moves it to the back", async () => {
    mocks.listStalePending.mockResolvedValue([event("9", 60_000)])
    await sweepStrandedTiktokEvents(now)
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { tiktokConversionEventId: "9", workspaceId: "1" },
      }),
      { jobId: "tiktok-event-send-9" },
    )
    expect(mocks.touchPending).toHaveBeenCalled()
  })

  test("leaves a live job alone", async () => {
    mocks.listStalePending.mockResolvedValue([event("9", 60_000)])
    mocks.getJob.mockResolvedValue({ getState: async () => "waiting" })
    await sweepStrandedTiktokEvents(now)
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.touchPending).toHaveBeenCalled()
  })

  test("ends an event past TikTok's age limit as failed", async () => {
    mocks.listStalePending.mockResolvedValue([
      event("9", TIKTOK_MAX_EVENT_AGE_MS + 1),
    ])
    await sweepStrandedTiktokEvents(now)
    expect(mocks.setEventStatus).toHaveBeenCalledWith({
      id: "9",
      workspaceId: "1",
      status: "failed",
      error: "expired",
    })
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a blocked workspace's events wait, and one row's failure does not stop the rest", async () => {
    mocks.listStalePending.mockResolvedValue([
      event("8", 60_000, "2"),
      event("9", 60_000, "3"),
    ])
    mocks.freezeReason.mockImplementation(async (workspaceId: string) =>
      workspaceId === "2"
        ? { freezeReason: "blocked" }
        : { freezeReason: null },
    )
    mocks.touchPending.mockRejectedValueOnce(new Error("db"))
    await sweepStrandedTiktokEvents(now)
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
    expect(mocks.enqueue.mock.calls[0]?.[0].data.tiktokConversionEventId).toBe(
      "9",
    )
  })
})
