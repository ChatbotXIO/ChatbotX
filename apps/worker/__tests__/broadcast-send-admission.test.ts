import { DelayedError, type Job } from "bullmq"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  admitSend: vi.fn(),
  releaseInFlight: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => mocks)
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const {
  chatBroadcastSendJob,
  integrationBroadcastSendJob,
  pacingDeferralsOf,
  withBroadcastSendAdmission,
} = await import("../src/lib/broadcast-send-admission")
const { logger } = await import("../src/lib/logger")

const claimMetadata = {
  type: "broadcast",
  broadcastId: "b-1",
  contactInboxId: "ci-1",
  inboxId: "inbox-1",
  channel: "messenger",
  weight: 3,
}

const flowData = (metadata: unknown = claimMetadata, initial = true) => ({
  type: "sendFlow",
  data: {
    flowId: "f-1",
    initialBroadcastDispatch: initial,
    metadata,
  },
})

const templateData = (metadata: unknown = claimMetadata) => ({
  type: "sendMessengerTemplateMessage",
  data: { broadcastId: "b-1", metadata },
})

type FakeJob = {
  id: string
  data: unknown
  opts: { attempts: number; delay?: number }
  timestamp: number
  attemptsMade: number
  updateData: ReturnType<typeof vi.fn>
  moveToDelayed: ReturnType<typeof vi.fn>
}

const buildJob = (data: unknown, attemptsMade = 0): FakeJob => ({
  id: "job-1",
  data,
  opts: { attempts: 2 },
  timestamp: Date.now(),
  attemptsMade,
  updateData: vi.fn().mockResolvedValue(undefined),
  moveToDelayed: vi.fn().mockResolvedValue(undefined),
})

const asJob = (job: FakeJob) => job as unknown as Job<never>

const gateIntegration = (processor: ReturnType<typeof vi.fn>) =>
  withBroadcastSendAdmission(
    integrationBroadcastSendJob,
    processor as never,
  ) as (job: Job<never>, token?: string) => Promise<unknown>

const gateChat = (processor: ReturnType<typeof vi.fn>) =>
  withBroadcastSendAdmission(chatBroadcastSendJob, processor as never) as (
    job: Job<never>,
    token?: string,
  ) => Promise<unknown>

beforeEach(() => {
  vi.clearAllMocks()
  mocks.admitSend.mockResolvedValue({ outcome: "admitted" })
  mocks.releaseInFlight.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the gate at the start of a broadcast job", () => {
  test("an admitted flow job runs, with the claim's weight and no held slot on its first attempt", async () => {
    const processor = vi.fn().mockResolvedValue("done")
    const job = buildJob(flowData())

    await expect(gateIntegration(processor)(asJob(job), "tok")).resolves.toBe(
      "done",
    )

    expect(mocks.admitSend).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      channel: "messenger",
      weight: 3,
      heldSlotAt: null,
    })
    expect(processor).toHaveBeenCalledOnce()
    expect(job.moveToDelayed).not.toHaveBeenCalled()
  })

  test("a deferred job is parked with the gate's wait plus jitter and unwinds as DelayedError, before the processor", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason: "paused",
      retryInMs: 20_000,
      heldSlotAt: null,
    })
    const processor = vi.fn()
    const job = buildJob(flowData())
    const before = Date.now()

    await expect(
      gateIntegration(processor)(asJob(job), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    expect(processor).not.toHaveBeenCalled()
    const [runAt, token] = job.moveToDelayed.mock.calls[0] as [number, string]
    expect(token).toBe("tok")
    expect(runAt).toBeGreaterThanOrEqual(before + 22_500)
    expect(runAt).toBeLessThanOrEqual(Date.now() + 22_500)
    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test.each([
    ["paused", 5000],
    ["horizonFull", 2000],
    ["busy", 0],
    ["reserved", 0],
    ["early", 0],
  ] as const)("a %s deferral adds at most %d ms of jitter", async (reason, maxJitterMs) => {
    vi.spyOn(Math, "random").mockReturnValue(0.999_999)
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason,
      retryInMs: 1000,
      heldSlotAt: reason === "paused" || reason === "horizonFull" ? null : 5,
    })
    const job = buildJob(flowData())
    const before = Date.now()

    await expect(
      gateIntegration(vi.fn())(asJob(job), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    const [runAt] = job.moveToDelayed.mock.calls[0] as [number]
    expect(runAt - before).toBeLessThanOrEqual(1000 + maxJitterMs + 50)
    expect(runAt - before).toBeGreaterThanOrEqual(1000)
  })

  test("the held slot is stored in the job data and handed back on the next attempt", async () => {
    mocks.admitSend.mockResolvedValueOnce({
      outcome: "deferred",
      reason: "reserved",
      retryInMs: 4000,
      heldSlotAt: 1_700_000_004_000,
    })
    const first = buildJob(flowData())

    await expect(
      gateIntegration(vi.fn())(asJob(first), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    const [stored] = first.updateData.mock.calls[0] as [
      { data: { metadata: { heldSlotAt: number; weight: number } } },
    ]
    expect(stored.data.metadata.heldSlotAt).toBe(1_700_000_004_000)
    expect(stored.data.metadata.weight).toBe(3)

    // BullMQ hands the stored data back when the delayed job wakes.
    const woken = buildJob(stored)
    await gateIntegration(vi.fn().mockResolvedValue(undefined))(
      asJob(woken),
      "tok",
    )
    expect(mocks.admitSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ heldSlotAt: 1_700_000_004_000 }),
    )
  })

  test("every park is counted in the job data, so other gates can subtract it", async () => {
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason: "busy",
      retryInMs: 500,
      heldSlotAt: null,
    })
    const job = buildJob(flowData({ ...claimMetadata, paceDeferrals: 6 }))

    await expect(
      gateIntegration(vi.fn())(asJob(job), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    const [stored] = job.updateData.mock.calls[0] as [
      { data: { metadata: { paceDeferrals: number } } },
    ]
    expect(stored.data.metadata.paceDeferrals).toBe(7)
  })

  test("a failed save of the pacing state still parks the job and only warns", async () => {
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason: "reserved",
      retryInMs: 500,
      heldSlotAt: 9,
    })
    const job = buildJob(flowData())
    job.updateData.mockRejectedValue(new Error("queue redis down"))

    await expect(
      gateIntegration(vi.fn())(asJob(job), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    expect(job.moveToDelayed).toHaveBeenCalledOnce()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test("a slot kept by an earlier deferral is forgotten on admission, and only then", async () => {
    const withSlot = buildJob(flowData({ ...claimMetadata, heldSlotAt: 9 }))
    await gateIntegration(vi.fn())(asJob(withSlot), "tok")

    const [stored] = withSlot.updateData.mock.calls[0] as [
      { data: { metadata: object } },
    ]
    expect(stored.data.metadata).toMatchObject({ weight: 3 })
    expect(stored.data.metadata).not.toHaveProperty("heldSlotAt", 9)

    const withoutSlot = buildJob(flowData())
    await gateIntegration(vi.fn())(asJob(withoutSlot), "tok")
    expect(withoutSlot.updateData).not.toHaveBeenCalled()
  })

  test("a gate that stays down warns once per inbox per minute, the rest are debug", async () => {
    mocks.admitSend.mockRejectedValue(new Error("redis down"))
    const wait = (inboxId: string) =>
      gateIntegration(vi.fn())(
        asJob(buildJob(flowData({ ...claimMetadata, inboxId }))),
        "tok",
      ).catch(() => undefined)

    await wait("inbox-warn")
    await wait("inbox-warn")
    await wait("inbox-warn")
    await wait("inbox-warn-other")

    expect(logger.warn).toHaveBeenCalledTimes(2)
    expect(logger.debug).toHaveBeenCalledTimes(2)
  })

  test("a gate error defers the job briefly: never sent ungated, never failed, logged with err", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    const redisError = new Error("redis down")
    mocks.admitSend.mockRejectedValue(redisError)
    const processor = vi.fn()
    const job = buildJob(flowData())
    const before = Date.now()

    await expect(
      gateIntegration(processor)(asJob(job), "tok"),
    ).rejects.toBeInstanceOf(DelayedError)

    expect(processor).not.toHaveBeenCalled()
    const [runAt] = job.moveToDelayed.mock.calls[0] as [number]
    expect(runAt - before).toBeGreaterThanOrEqual(7500)
    expect(runAt - before).toBeLessThanOrEqual(7600)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: redisError }),
      expect.any(String),
    )
    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test("a template job on chat is gated the same way", async () => {
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason: "busy",
      retryInMs: 500,
      heldSlotAt: 9,
    })
    const job = buildJob(templateData())

    await expect(gateChat(vi.fn())(asJob(job), "tok")).rejects.toBeInstanceOf(
      DelayedError,
    )

    const [stored] = job.updateData.mock.calls[0] as [
      { type: string; data: { metadata: { heldSlotAt: number } } },
    ]
    expect(stored.type).toBe("sendMessengerTemplateMessage")
    expect(stored.data.metadata.heldSlotAt).toBe(9)
  })

  test.each([
    [
      "a flow continuation (not the initial dispatch)",
      flowData(claimMetadata, false),
    ],
    [
      "a flow job with a broadcast but no claim",
      flowData({ ...claimMetadata, inboxId: undefined, channel: undefined }),
    ],
    ["a live flow job", flowData({ type: "sequenceSchedule" })],
    ["a flow job without metadata", flowData(null)],
    ["a job of another type", { type: "incomingMessage", data: {} }],
  ])("%s is not gated", async (_name, data) => {
    const processor = vi.fn().mockResolvedValue("ran")
    const job = buildJob(data)

    await expect(gateIntegration(processor)(asJob(job), "tok")).resolves.toBe(
      "ran",
    )

    expect(mocks.admitSend).not.toHaveBeenCalled()
    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test("a live chat job and an unclaimed template job are not gated", async () => {
    await gateChat(vi.fn())(
      asJob(buildJob({ type: "sendChannelMessage", data: {} })),
      "tok",
    )
    await gateChat(vi.fn())(
      asJob(
        buildJob(
          templateData({
            ...claimMetadata,
            inboxId: undefined,
            channel: undefined,
          }),
        ),
      ),
      "tok",
    )

    expect(mocks.admitSend).not.toHaveBeenCalled()
  })

  test("without a lock token the job cannot be parked, so the processor runs untouched", async () => {
    const processor = vi.fn().mockResolvedValue("ran")

    await gateIntegration(processor)(asJob(buildJob(flowData())), undefined)

    expect(mocks.admitSend).not.toHaveBeenCalled()
    expect(processor).toHaveBeenCalledOnce()
  })
})

describe("releasing the in-flight place", () => {
  const released = {
    inboxId: "inbox-1",
    channel: "messenger",
    jobIds: ["job-1"],
  }

  test("on completion, which is also how a skipped job (sendable guard, blocked owner) ends", async () => {
    await gateChat(vi.fn().mockResolvedValue(undefined))(
      asJob(buildJob(templateData())),
      "tok",
    )

    expect(mocks.releaseInFlight).toHaveBeenCalledWith(released)
  })

  test("when the job fails on its last attempt, and the error still reaches BullMQ", async () => {
    const error = new Error("send failed")

    await expect(
      gateChat(vi.fn().mockRejectedValue(error))(
        asJob(buildJob(templateData(), 1)),
        "tok",
      ),
    ).rejects.toBe(error)

    expect(mocks.releaseInFlight).toHaveBeenCalledWith(released)
  })

  test("when the error stops retries (UnrecoverableError), even with attempts left", async () => {
    const error = new Error("never retry")
    error.name = "UnrecoverableError"

    await expect(
      gateChat(vi.fn().mockRejectedValue(error))(
        asJob(buildJob(templateData(), 0)),
        "tok",
      ),
    ).rejects.toBe(error)

    expect(mocks.releaseInFlight).toHaveBeenCalledWith(released)
  })

  test("not while the job will be retried", async () => {
    await expect(
      gateChat(vi.fn().mockRejectedValue(new Error("transient")))(
        asJob(buildJob(templateData(), 0)),
        "tok",
      ),
    ).rejects.toThrow("transient")

    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test("not when the processor defers the job itself (another gate), even on the last attempt", async () => {
    await expect(
      gateChat(vi.fn().mockRejectedValue(new DelayedError()))(
        asJob(buildJob(templateData(), 1)),
        "tok",
      ),
    ).rejects.toBeInstanceOf(DelayedError)

    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test("a release failure is only logged: the job still completes", async () => {
    mocks.releaseInFlight.mockRejectedValue(new Error("redis down"))

    await expect(
      gateChat(vi.fn().mockResolvedValue("ok"))(
        asJob(buildJob(templateData())),
        "tok",
      ),
    ).resolves.toBe("ok")

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })
})

describe("a step of an admitted broadcast flow on chat", () => {
  const stepData = (metadata: unknown = claimMetadata) => ({
    type: "sendFlowMessage",
    data: { flowId: "f-1", conversationId: "c-1", metadata },
  })
  // CHAT_JOB_WAIT_TIMEOUT_MS defaults to 120 s.
  const lateByMs = 130_000

  test("a step later than the parent's wait is gated and deferred, with no claim involved", async () => {
    mocks.admitSend.mockResolvedValue({
      outcome: "deferred",
      reason: "busy",
      retryInMs: 1000,
      heldSlotAt: 123,
    })
    const processor = vi.fn()
    const job = buildJob(stepData())
    job.timestamp = Date.now() - lateByMs

    await expect(gateChat(processor)(asJob(job), "tok")).rejects.toBeInstanceOf(
      DelayedError,
    )

    expect(mocks.admitSend).toHaveBeenCalledOnce()
    // Weight 1, not the parent's (3): the place it belonged to is gone.
    expect(mocks.admitSend).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 1 }),
    )
    expect(processor).not.toHaveBeenCalled()
    expect(job.updateData).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            heldSlotAt: 123,
            paceDeferrals: 1,
          }),
        }),
      }),
    )
  })

  test("lateness counts from the due time: a delayed step that is on time is not gated", async () => {
    const processor = vi.fn().mockResolvedValue("done")
    const job = buildJob(stepData())
    job.timestamp = Date.now() - lateByMs
    job.opts.delay = lateByMs

    await gateChat(processor)(asJob(job), "tok")

    expect(mocks.admitSend).not.toHaveBeenCalled()
    expect(processor).toHaveBeenCalledOnce()
  })

  test("an on-time step runs untouched, without any gate call", async () => {
    const processor = vi.fn().mockResolvedValue("done")

    await gateChat(processor)(asJob(buildJob(stepData())), "tok")

    expect(mocks.admitSend).not.toHaveBeenCalled()
    expect(processor).toHaveBeenCalledOnce()
  })

  test("a late admitted step runs and never releases a claim, even when it fails for good", async () => {
    const late = buildJob(stepData(), 1)
    late.timestamp = Date.now() - lateByMs

    await gateChat(vi.fn().mockResolvedValue("done"))(asJob(late), "tok")
    await expect(
      gateChat(vi.fn().mockRejectedValue(new Error("boom")))(
        asJob(late),
        "tok",
      ),
    ).rejects.toThrow("boom")

    expect(mocks.releaseInFlight).not.toHaveBeenCalled()
  })

  test("a step does not count the parent's deferrals as its own", () => {
    expect(
      pacingDeferralsOf(
        chatBroadcastSendJob,
        stepData({ ...claimMetadata, paceDeferrals: 4 }) as never,
      ),
    ).toBe(0)
    expect(
      pacingDeferralsOf(
        chatBroadcastSendJob,
        templateData({ ...claimMetadata, paceDeferrals: 4 }) as never,
      ),
    ).toBe(4)
  })

  test("a live (non-broadcast) step is never gated", async () => {
    const processor = vi.fn().mockResolvedValue("done")
    const job = buildJob(stepData({ type: "sequenceSchedule" }))
    job.timestamp = Date.now() - lateByMs

    await gateChat(processor)(asJob(job), "tok")

    expect(mocks.admitSend).not.toHaveBeenCalled()
    expect(processor).toHaveBeenCalledOnce()
  })
})
