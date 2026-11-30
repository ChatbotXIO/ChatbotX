import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listStranded: vi.fn(),
  claimForSending: vi.fn(),
  finishSending: vi.fn(),
  redrive: vi.fn(),
  touchStranded: vi.fn(),
  enqueueSend: vi.fn(),
  isSendJobLive: vi.fn(),
  freeze: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: {
    listStranded: mocks.listStranded,
    claimForSending: mocks.claimForSending,
    finishSending: mocks.finishSending,
    redrive: mocks.redrive,
    touchStranded: mocks.touchStranded,
  },
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: (workspaceId: string) =>
    mocks.freeze(workspaceId),
}))
vi.mock("../src/meta-conversions/send-queue", () => ({
  enqueueSend: mocks.enqueueSend,
  isSendJobLive: mocks.isSendJobLive,
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))

const { sweepStrandedMetaCapiEvents } = await import(
  "../src/meta-conversions/housekeeping"
)

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const NOW = new Date("2026-11-29T12:00:00Z")

const makeEvent = (overrides: Record<string, unknown> = {}) => ({
  id: "evt-1",
  workspaceId: "ws-1",
  capiStatus: "pending",
  attempt: 0,
  claimToken: null,
  createdAt: new Date(NOW.getTime() - 30 * MINUTE),
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listStranded.mockResolvedValue([])
  mocks.freeze.mockResolvedValue({ freezeReason: null, ownerId: "owner-1" })
  mocks.isSendJobLive.mockResolvedValue(false)
  mocks.claimForSending.mockResolvedValue({ id: "evt-1" })
  mocks.finishSending.mockResolvedValue({ id: "evt-1" })
})

describe("sweepStrandedMetaCapiEvents", () => {
  test("never redrives or enqueues a pending manual event: it is ended instead", async () => {
    mocks.listStranded.mockResolvedValue([makeEvent({ source: "manual" })])

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.redrive).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "failed",
        capiError: "manualEventNotDelivered",
      }),
    )
  })

  test("a stale manual lease ends as outcomeUnknown, never resent", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({
        source: "manual",
        capiStatus: "sending",
        claimToken: "tok-1",
      }),
    ])

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        claimToken: "tok-1",
        to: "failed",
        capiError: "capi:outcomeUnknown",
      }),
    )
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("reads one bounded batch with the stranded and stale-lease cutoffs", async () => {
    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.listStranded).toHaveBeenCalledTimes(1)
    expect(mocks.listStranded).toHaveBeenCalledWith({
      pendingOlderThan: new Date(NOW.getTime() - 10 * MINUTE),
      sendingOlderThan: new Date(NOW.getTime() - 15 * MINUTE),
      limit: 200,
    })
  })

  test("redrives a pending event with no live job and enqueues the new generation", async () => {
    mocks.listStranded.mockResolvedValue([makeEvent({ attempt: 1 })])
    mocks.redrive.mockResolvedValue({
      id: "evt-1",
      workspaceId: "ws-1",
      attempt: 2,
    })

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.isSendJobLive).toHaveBeenCalledWith("evt-1", 1)
    expect(mocks.redrive).toHaveBeenCalledWith({
      id: "evt-1",
      workspaceId: "ws-1",
      expectedAttempt: 1,
    })
    expect(mocks.enqueueSend).toHaveBeenCalledWith(
      expect.objectContaining({ id: "evt-1", attempt: 2 }),
      2,
    )
  })

  test("a redrive that lost a race enqueues nothing", async () => {
    mocks.listStranded.mockResolvedValue([makeEvent()])
    mocks.redrive.mockResolvedValue(null)

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a pending event whose job is still live is only rotated", async () => {
    const event = makeEvent()
    mocks.listStranded.mockResolvedValue([event])
    mocks.isSendJobLive.mockResolvedValue(true)

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.touchStranded).toHaveBeenCalledWith(event)
    expect(mocks.redrive).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a pending event older than 7 days is failed as expired, never sent", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({ createdAt: new Date(NOW.getTime() - 8 * DAY), attempt: 3 }),
    ])

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.claimForSending).toHaveBeenCalledWith({
      id: "evt-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      attempt: 3,
    })
    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "evt-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "failed",
      capiError: "capi:expired",
    })
    expect(mocks.redrive).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("an expired event whose generation was claimed meanwhile is left alone", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({ createdAt: new Date(NOW.getTime() - 8 * DAY) }),
    ])
    mocks.claimForSending.mockResolvedValue(null)

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.finishSending).not.toHaveBeenCalled()
  })

  test("a stale sending lease ends as outcomeUnknown and is never resent", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({ capiStatus: "sending", claimToken: "tok-1" }),
    ])

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "evt-1",
      workspaceId: "ws-1",
      claimToken: "tok-1",
      to: "failed",
      capiError: "capi:outcomeUnknown",
    })
    expect(mocks.redrive).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
    expect(mocks.claimForSending).not.toHaveBeenCalled()
  })

  test("a blocked owner's pending event is parked: touched, not redriven", async () => {
    const event = makeEvent()
    mocks.listStranded.mockResolvedValue([event])
    mocks.freeze.mockResolvedValue({
      freezeReason: "ownerBlocked",
      ownerId: "owner-1",
    })

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.touchStranded).toHaveBeenCalledWith(event)
    expect(mocks.redrive).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("checks each workspace's owner once per run, not once per event", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({ id: "evt-1" }),
      makeEvent({ id: "evt-2" }),
      makeEvent({ id: "evt-3", workspaceId: "ws-2" }),
    ])
    mocks.redrive.mockResolvedValue(null)

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.freeze).toHaveBeenCalledTimes(2)
  })

  test("one failing event does not stop the rest of the batch", async () => {
    mocks.listStranded.mockResolvedValue([
      makeEvent({ id: "evt-1" }),
      makeEvent({ id: "evt-2" }),
    ])
    mocks.redrive
      .mockRejectedValueOnce(new Error("db blip"))
      .mockResolvedValueOnce({ id: "evt-2", workspaceId: "ws-1", attempt: 1 })

    await sweepStrandedMetaCapiEvents(NOW)

    expect(mocks.warn).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueSend).toHaveBeenCalledTimes(1)
  })
})
