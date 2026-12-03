import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  queueAdd: vi.fn(async () => "job-id"),
  queueGetJob: vi.fn(),
  storePut: vi.fn(),
  storeGet: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { put: mocks.storePut, get: mocks.storeGet },
}))

// Mock bullmq's `Queue` so importing the real queues never opens a socket;
// only `add()` and `getJob()` calls are observed.
vi.mock("bullmq", () => ({
  Queue: class {
    add = mocks.queueAdd
    getJob = mocks.queueGetJob
  },
}))

vi.mock("../src/lib/connection", () => ({
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 5000 },
  },
  fakeQueue: { add: vi.fn() },
  getRedisConnection: () => ({}),
  getQueueConnection: () => ({}),
  isNoRedisEnv: () => false,
}))

const {
  DefaultJobAction,
  enqueueMetaClearInferredOwnerLabels,
  enqueueMetaRoutingRefresh,
} = await import("../src/queues/default")
const { IntegrationJobAction } = await import("../src/queues/integration")
const {
  enqueueMetaReplyWatch,
  enqueueMetaReplyWatchReplay,
  hasMetaReplyWatchJob,
  readMetaReplyWatchPreviousReplyAt,
  META_REPLY_WATCH_REPLAY_ATTEMPTS,
  metaReplyWatchReplayJobId,
  META_REPLY_WATCH_ATTEMPTS,
  META_REPLY_WATCH_DELAY_MS,
  metaReplyWatchJobId,
} = await import("../src/queues/meta-reply-watch")

beforeEach(() => {
  vi.clearAllMocks()
})

const REF = { workspaceId: "ws-1", inboxId: "inbox-1" }

describe("the reply-watch job", () => {
  const data = {
    ...REF,
    contactInboxId: "ci-1",
    contactId: "contact-1",
    generation: 4,
    replay: {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      messageId: "msg-1",
      payload: { entry: [] },
    },
  }

  test("is one job per thread and watch generation, delayed 5 minutes", async () => {
    await enqueueMetaReplyWatch(data)

    expect(metaReplyWatchJobId("ci-1", 4)).toBe("mba-reply-watch-ci-1-4")
    expect(mocks.queueAdd).toHaveBeenCalledExactlyOnceWith(
      IntegrationJobAction.metaReplyWatch,
      { type: IntegrationJobAction.metaReplyWatch, data },
      expect.objectContaining({
        jobId: "mba-reply-watch-ci-1-4",
        delay: META_REPLY_WATCH_DELAY_MS,
        attempts: META_REPLY_WATCH_ATTEMPTS,
      }),
    )
    expect(META_REPLY_WATCH_DELAY_MS).toBe(5 * 60 * 1000)
    expect(META_REPLY_WATCH_ATTEMPTS).toBe(3)
  })

  test("a re-armed watch (a new generation) is a new job", () => {
    expect(metaReplyWatchJobId("ci-1", 5)).not.toBe(
      metaReplyWatchJobId("ci-1", 4),
    )
  })

  test("a failed job is kept a day (its id keeps deduping, and the sweep re-queues it after), a completed one too", async () => {
    await enqueueMetaReplyWatch(data)

    const opts = mocks.queueAdd.mock.calls[0]?.[2] as {
      removeOnFail: { age: number }
      removeOnComplete: { age: number }
    }
    expect(opts.removeOnFail).toEqual({ age: 24 * 60 * 60 })
    expect(opts.removeOnComplete).toEqual({ age: 24 * 60 * 60 })
  })

  test("the recovery sweep queues it with no delay, and the payload-less job carries no replay", async () => {
    const { replay: _replay, ...withoutReplay } = data

    await enqueueMetaReplyWatch(withoutReplay, { delayMs: 0 })

    expect(mocks.queueAdd.mock.calls[0]?.[1]).toEqual({
      type: IntegrationJobAction.metaReplyWatch,
      data: withoutReplay,
    })
    expect(mocks.queueAdd.mock.calls[0]?.[2]).toMatchObject({ delay: 0 })
  })

  test.each([
    ["a job in any state exists", { id: "x" }, true],
    ["no job exists", undefined, false],
  ])("hasMetaReplyWatchJob: %s", async (_label, job, expected) => {
    mocks.queueGetJob.mockResolvedValue(job)

    await expect(hasMetaReplyWatchJob("ci-1", 4)).resolves.toBe(expected)
    expect(mocks.queueGetJob).toHaveBeenCalledWith("mba-reply-watch-ci-1-4")
  })

  describe("the reply watermark the watch armed over", () => {
    test("is stored in its own key, so a trimmed completed job cannot lose it", async () => {
      await enqueueMetaReplyWatch({
        ...data,
        previousReplyAt: "2026-10-01T08:00:00.000Z",
      })

      expect(mocks.storePut).toHaveBeenCalledExactlyOnceWith(
        "mba-reply-watch-previous-reply:ci-1:4",
        { at: "2026-10-01T08:00:00.000Z" },
        expect.any(Number),
      )
    })

    test("stores nothing when the watermark is unknown (a job queued again by the sweep)", async () => {
      await enqueueMetaReplyWatch(data)

      expect(mocks.storePut).not.toHaveBeenCalled()
    })

    test.each([
      [
        "a time",
        { at: "2026-10-01T08:00:00.000Z" },
        "2026-10-01T08:00:00.000Z",
      ],
      ["nothing earlier answered", { at: null }, null],
      ["unknown once the key is gone", null, undefined],
    ])("is read back: %s", async (_label, stored, expected) => {
      mocks.storeGet.mockResolvedValue(stored)

      await expect(readMetaReplyWatchPreviousReplyAt("ci-1", 4)).resolves.toBe(
        expected,
      )
      expect(mocks.storeGet).toHaveBeenCalledWith(
        "mba-reply-watch-previous-reply:ci-1:4",
      )
      // The finished job is never consulted: its data may already be trimmed.
      expect(mocks.queueGetJob).not.toHaveBeenCalled()
    })
  })
})

describe("the follow-up replay job of a watched burst", () => {
  const data = {
    workspaceId: "ws-1",
    inboxId: "inbox-1",
    contactInboxId: "ci-1",
    messageAt: "2026-10-01T09:00:10.000Z",
    replay: {
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      messageId: "msg-2",
      payload: { entry: [] },
    },
  }

  test("is one job per stored message, delayed as asked, retried with backoff and kept a day", async () => {
    await enqueueMetaReplyWatchReplay(data, { delayMs: 200_000 })

    expect(metaReplyWatchReplayJobId("msg-2")).toBe(
      "mba-reply-watch-replay-msg-2",
    )
    expect(mocks.queueAdd).toHaveBeenCalledExactlyOnceWith(
      IntegrationJobAction.metaReplyWatchReplay,
      { type: IntegrationJobAction.metaReplyWatchReplay, data },
      expect.objectContaining({
        jobId: "mba-reply-watch-replay-msg-2",
        delay: 200_000,
        attempts: META_REPLY_WATCH_REPLAY_ATTEMPTS,
        removeOnFail: { age: 24 * 60 * 60 },
      }),
    )
  })

  test("a duplicate webhook adds the same job id (BullMQ drops the duplicate)", async () => {
    await enqueueMetaReplyWatchReplay(data, { delayMs: 1000 })
    await enqueueMetaReplyWatchReplay(data, { delayMs: 1000 })

    const ids = mocks.queueAdd.mock.calls.map(
      (call) => (call[2] as { jobId: string }).jobId,
    )
    expect(new Set(ids).size).toBe(1)
  })
})

describe("the routing refresh job", () => {
  test("is throttled per inbox by BullMQ deduplication (ttl 60 s), and removed as soon as it ends", async () => {
    await enqueueMetaRoutingRefresh(REF)

    expect(mocks.queueAdd).toHaveBeenCalledExactlyOnceWith(
      DefaultJobAction.metaRoutingRefresh,
      { type: DefaultJobAction.metaRoutingRefresh, data: REF },
      expect.objectContaining({
        deduplication: { id: "mba-routing-refresh-inbox-1", ttl: 60_000 },
        removeOnComplete: true,
        removeOnFail: true,
      }),
    )
    // The window is the deduplication ttl, not the job id: no jobId is pinned.
    expect(mocks.queueAdd.mock.calls[0]?.[2]).not.toHaveProperty("jobId")
  })

  test("another inbox has its own window, and a later enqueue (after the ttl) is a new add call", async () => {
    await enqueueMetaRoutingRefresh(REF)
    await enqueueMetaRoutingRefresh({ ...REF, inboxId: "inbox-2" })
    await enqueueMetaRoutingRefresh(REF)

    const ids = mocks.queueAdd.mock.calls.map(
      (call) => (call[2] as { deduplication: { id: string } }).deduplication.id,
    )
    expect(ids).toEqual([
      "mba-routing-refresh-inbox-1",
      "mba-routing-refresh-inbox-2",
      "mba-routing-refresh-inbox-1",
    ])
  })
})

describe("the inferred-label clear job", () => {
  test("is one job per inbox, freed as soon as it ends (the next change queues another)", async () => {
    await enqueueMetaClearInferredOwnerLabels(REF)

    expect(mocks.queueAdd).toHaveBeenCalledExactlyOnceWith(
      DefaultJobAction.metaClearInferredOwnerLabels,
      { type: DefaultJobAction.metaClearInferredOwnerLabels, data: REF },
      expect.objectContaining({
        jobId: "mba-clear-inferred-inbox-1",
        removeOnComplete: true,
        removeOnFail: true,
      }),
    )
  })

  test("is exactly the scheduler the audience change takes (workspace and inbox in, nothing out)", async () => {
    // `MetaBusinessAgentRequest.scheduleInferredOwnerLabelClear` has this shape.
    const schedule: (input: {
      workspaceId: string
      inboxId: string
    }) => Promise<void> = enqueueMetaClearInferredOwnerLabels

    await expect(schedule(REF)).resolves.toBeUndefined()
  })
})
