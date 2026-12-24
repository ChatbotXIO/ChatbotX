import { UnrecoverableError } from "bullmq"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  attachToDraft: vi.fn(),
  blocked: false,
  claim: vi.fn(),
  deleteUnusedFiles: vi.fn(),
  finish: vi.fn(),
  renewLease: vi.fn(),
  enqueuePostStudioJob: vi.fn(),
  fail: vi.fn(),
  failStale: vi.fn(),
  findStale: vi.fn(),
  logJobFailed: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
  processJob: vi.fn<(job: unknown) => Promise<void>>(),
  workerOptions: [] as {
    onFailed: (job: unknown, err: Error) => void
    maxStalledCount: number
  }[],
  reconcileStalled: vi.fn(),
  requeueStale: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    // The real pure `filesMadeByAiMediaJob` runs; what touches the database, the library or the bus is replaced.
    ...actual,
    aiMediaJobService: {
      claim: state.claim,
      deleteUnusedFiles: state.deleteUnusedFiles,
      fail: state.fail,
      failStale: state.failStale,
      finish: state.finish,
      findStale: state.findStale,
      renewLease: state.renewLease,
      requeueStale: state.requeueStale,
    },
    attachFinishedMediaToDraft: state.attachToDraft,
    socialPostPlanService: { reconcileStalled: state.reconcileStalled },
    withBlockedOwnerGuard: async (_workspaceId: string, fn: () => unknown) =>
      state.blocked ? undefined : await fn(),
  }
})
vi.mock("@chatbotx.io/worker-config", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/worker-config")>(
    "@chatbotx.io/worker-config",
  )),
  enqueuePostStudioJob: state.enqueuePostStudioJob,
  // The empty table of this build, plus the kind a later task registers.
  postStudioActionByMediaKind: { image: "generateImage", video: "renderVideo" },
  queueNames: { enum: { postStudio: "postStudio" } },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: state.loggerError, info: vi.fn(), warn: state.loggerWarn },
}))
vi.mock("../src/lib/create-queue-worker", () => ({
  createQueueWorker: (
    _queue: string,
    processor: (job: unknown) => Promise<void>,
    options: never,
  ) => {
    state.processJob.mockImplementation(processor)
    state.workerOptions.push(options)
  },
  logJobFailed: state.logJobFailed,
}))
vi.mock("../src/env", () => ({
  env: { POST_STUDIO_WORKER_CONCURRENCY: 1 },
}))
vi.mock("../src/lib/run-job-with-audit-context", () => ({
  runJobWithAuditContext: async (_context: unknown, run: () => Promise<void>) =>
    await run(),
}))

const { processPostStudioJob } = await import("../src/post-studio/process-job")
const { runClaimedAiMediaJob } = await import(
  "../src/post-studio/run-claimed-media-job"
)
const { ClaimLostError } = await import("../src/post-studio/library-image")
const { postStudioHandlers } = await import("../src/post-studio/handlers")
const { startPostStudioWorker } = await import("../src/post-studio/start")
const { decideStaleJob, reconcileStaleAiMediaJobs } = await import(
  "../src/post-studio/reconcile-stale-jobs"
)

const NOW = new Date("2026-12-04T12:00:00.000Z")
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000)
const ACTIONS = { image: "generateImage", video: "renderVideo" } as const
const staleJob = (
  overrides: Partial<Parameters<typeof decideStaleJob>[0]> = {},
) => ({
  attempt: 1,
  leaseExpiresAt: minutesAgo(1),
  queuedAt: minutesAgo(5),
  kind: "video" as const,
  providerTaskId: null,
  status: "running" as const,
  ...overrides,
})

/** What every real row has (the real `filesMadeByAiMediaJob` reads them). */
const rowDefaults = { progress: { done: 0, total: 1 }, resultFileIds: [] }

beforeEach(() => {
  vi.clearAllMocks()
  state.workerOptions.length = 0
  state.blocked = false
})

describe("processPostStudioJob", () => {
  const data = { jobId: "job-1", workspaceId: "ws-1" }

  test("runs the handler of the job's action with the job data", async () => {
    const handler = vi.fn(async () => undefined)

    await processPostStudioJob(
      { type: "generateImage", data },
      {
        generateImage: handler,
      },
      1,
    )

    expect(handler).toHaveBeenCalledWith(data, 1)
  })

  test("a blocked workspace owner is a bare return: nothing runs", async () => {
    state.blocked = true
    const handler = vi.fn(async () => undefined)

    await expect(
      processPostStudioJob(
        { type: "generateImage", data },
        {
          generateImage: handler,
        },
        0,
      ),
    ).resolves.toBeUndefined()

    expect(handler).not.toHaveBeenCalled()
  })

  test("an action this build has no handler for fails the job for good", async () => {
    await expect(
      processPostStudioJob({ type: "generateImage", data }, {}, 0),
    ).rejects.toBeInstanceOf(UnrecoverableError)
  })
})

describe("runClaimedAiMediaJob", () => {
  const ref = { jobId: "job-1", workspaceId: "ws-1" }
  const outcome = ["old", "new"]
  const row = { id: "job-1", workspaceId: "ws-1" }
  const claimed = (attempt: number, job: Record<string, unknown> = {}) =>
    state.claim.mockResolvedValue({
      attempt,
      job: { ...rowDefaults, ...row, ...job },
    })
  const cleanup = (...fileIds: string[]) => ({
    ...row,
    trackedFileIds: new Set(fileIds),
  })

  test("a job that is not claimable (taken, canceled, done) runs nothing", async () => {
    state.claim.mockResolvedValue(null)
    const work = vi.fn()

    await runClaimedAiMediaJob(ref, work)

    expect(work).not.toHaveBeenCalled()
    expect(state.claim).toHaveBeenCalledWith(row)
  })

  test("finishes the job with the files the work returns and hands the tracked set to the cleanup", async () => {
    claimed(2)
    state.finish.mockResolvedValue(true)
    const work = vi.fn(() => Promise.resolve(outcome))

    await runClaimedAiMediaJob(ref, work)

    expect(work).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 2,
        job: expect.objectContaining(row),
      }),
    )
    expect(state.finish).toHaveBeenCalledWith({
      ...row,
      attempt: 2,
      resultFileIds: ["old", "new"],
    })
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith(cleanup())
  })

  test("after an accepted finish, the files go to the draft the job was made for", async () => {
    claimed(1, { input: { attachToSocialPostId: "post-1" } })
    state.finish.mockResolvedValue(true)

    await runClaimedAiMediaJob(ref, () => Promise.resolve(["f1"]))

    expect(state.attachToDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        ...row,
        input: { attachToSocialPostId: "post-1" },
        resultFileIds: ["f1"],
      }),
    )
  })

  test("a refused finish (canceled meanwhile) attaches nothing", async () => {
    claimed(1)
    state.finish.mockResolvedValue(false)

    await runClaimedAiMediaJob(ref, () => Promise.resolve(["f1"]))

    expect(state.attachToDraft).not.toHaveBeenCalled()
  })

  test("files an earlier claim made are this job's too: they are handed to the cleanup with the ones this run tracked", async () => {
    claimed(2, {
      progress: { done: 0, sceneImageFileIds: [null, "pic-1"], total: 2 },
      resultFileIds: ["voice-a"],
    })
    state.fail.mockResolvedValue(true)

    await runClaimedAiMediaJob(ref, async ({ fail, track }) => {
      track("s1")
      await fail("videoUnsupportedOnServer")
      return []
    })

    expect(state.deleteUnusedFiles).toHaveBeenCalledWith(
      cleanup("voice-a", "pic-1", "s1"),
    )
  })

  test("a finished run hands every tracked file to the cleanup, once", async () => {
    claimed(1)
    state.finish.mockResolvedValue(true)

    await runClaimedAiMediaJob(ref, ({ track }) => {
      track("voice-1")
      track("video")
      return Promise.resolve(["video"])
    })

    expect(state.deleteUnusedFiles).toHaveBeenCalledTimes(1)
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith(
      cleanup("voice-1", "video"),
    )
  })

  test("a work that fails itself fails the row with its fence, and the finish is refused", async () => {
    claimed(2)
    state.fail.mockResolvedValue(true)
    state.finish.mockResolvedValue(false)

    await runClaimedAiMediaJob(ref, async ({ fail }) => {
      await fail("imageModelUnavailable")
      return []
    })

    expect(state.fail).toHaveBeenCalledWith({
      ...row,
      attempt: 2,
      errorCode: "imageModelUnavailable",
    })
  })

  test("a work that throws while holding the claim fails the row, cleans up its files and rethrows", async () => {
    claimed(3)
    const boom = new Error("boom")

    await expect(
      runClaimedAiMediaJob(ref, ({ track }) => {
        track("s1")
        track("s2")
        return Promise.reject(boom)
      }),
    ).rejects.toBe(boom)

    expect(state.fail).toHaveBeenCalledWith({
      ...row,
      attempt: 3,
      errorCode: "internalError",
    })
    expect(state.finish).not.toHaveBeenCalled()
    expect(state.deleteUnusedFiles).toHaveBeenCalledTimes(1)
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith(cleanup("s1", "s2"))
  })

  test("a work that loses its claim at a write returns no files: the finish is refused, nothing is failed or rethrown", async () => {
    claimed(2)
    state.finish.mockResolvedValue(false)

    await runClaimedAiMediaJob(ref, ({ track }) => {
      track("s1")
      return Promise.reject(new ClaimLostError())
    })

    expect(state.finish).toHaveBeenCalledWith({
      ...row,
      attempt: 2,
      resultFileIds: [],
    })
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.deleteUnusedFiles).toHaveBeenCalledWith(cleanup("s1"))
  })

  describe("lease heartbeat", () => {
    const BEAT_MS = 40_000

    beforeEach(() => {
      vi.useFakeTimers()
      claimed(1)
      state.finish.mockResolvedValue(true)
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test("renews the lease while one long call runs, and stops when it ends", async () => {
      state.renewLease.mockResolvedValue(true)
      let release: () => void = () => undefined
      const running = runClaimedAiMediaJob(
        ref,
        () =>
          new Promise((resolve) => {
            release = () => resolve(outcome)
          }),
      )

      await vi.advanceTimersByTimeAsync(BEAT_MS * 3)
      expect(state.renewLease).toHaveBeenCalledTimes(3)
      expect(state.renewLease).toHaveBeenCalledWith({
        ...row,
        attempt: 1,
      })
      release()
      await running
      await vi.advanceTimersByTimeAsync(BEAT_MS * 3)

      expect(state.renewLease).toHaveBeenCalledTimes(3)
    })

    test("a renewal that finds the claim gone aborts the work", async () => {
      state.renewLease.mockResolvedValue(false)
      let seen: AbortSignal | undefined
      let release: () => void = () => undefined
      const running = runClaimedAiMediaJob(ref, ({ signal }) => {
        seen = signal
        return new Promise((resolve) => {
          release = () => resolve(outcome)
        })
      })

      await vi.advanceTimersByTimeAsync(BEAT_MS)

      expect(seen?.aborted).toBe(true)
      release()
      await running
    })

    test("an aborted run cleans up its files, is not failed and does not rethrow", async () => {
      state.renewLease.mockResolvedValue(false)
      const running = runClaimedAiMediaJob(
        ref,
        ({ signal, track }) =>
          new Promise<string[]>((_resolve, reject) => {
            track("s1")
            signal.addEventListener("abort", () =>
              reject(new Error("AbortError")),
            )
          }),
      )

      await vi.advanceTimersByTimeAsync(BEAT_MS)
      await expect(running).resolves.toBeUndefined()

      expect(state.fail).not.toHaveBeenCalled()
      expect(state.finish).not.toHaveBeenCalled()
      expect(state.deleteUnusedFiles).toHaveBeenCalledWith(cleanup("s1"))
    })

    test("a failed renewal does not abort: the next beat retries", async () => {
      state.renewLease
        .mockRejectedValueOnce(new Error("db"))
        .mockResolvedValue(true)
      let seen: AbortSignal | undefined
      let release: () => void = () => undefined
      const running = runClaimedAiMediaJob(ref, ({ signal }) => {
        seen = signal
        return new Promise((resolve) => {
          release = () => resolve(outcome)
        })
      })

      await vi.advanceTimersByTimeAsync(BEAT_MS * 2)

      expect(seen?.aborted).toBe(false)
      expect(state.renewLease).toHaveBeenCalledTimes(2)
      release()
      await running
    })
  })
})

describe("decideStaleJob (the policy is data on the kind)", () => {
  test("a queued row nobody claimed is enqueued again with its kind's action", () => {
    expect(
      decideStaleJob(staleJob({ status: "queued", attempt: 0 }), NOW, ACTIONS),
    ).toEqual({ to: "requeue", action: "renderVideo" })
  })

  test("a queued row that waited more than 15 minutes is failed, not enqueued", () => {
    expect(
      decideStaleJob(
        staleJob({ status: "queued", queuedAt: minutesAgo(16) }),
        NOW,
        ACTIONS,
      ),
    ).toEqual({ to: "fail", errorCode: "workerUnavailable" })
  })

  test("a run requeued late in the row's life is not failed for its age: the wait counts from queuedAt", () => {
    expect(
      decideStaleJob(
        staleJob({ status: "queued", attempt: 1, queuedAt: minutesAgo(3) }),
        NOW,
        ACTIONS,
      ),
    ).toEqual({ to: "requeue", action: "renderVideo" })
  })

  test("unpaid work whose worker died runs again, but only up to its claim limit", () => {
    expect(
      decideStaleJob(staleJob({ kind: "video", attempt: 1 }), NOW, ACTIONS),
    ).toEqual({ to: "requeue", action: "renderVideo" })
    expect(
      decideStaleJob(staleJob({ kind: "video", attempt: 2 }), NOW, ACTIONS),
    ).toEqual({ to: "fail", errorCode: "workerUnavailable" })
  })

  test("paid work without a provider task id is never submitted again", () => {
    expect(
      decideStaleJob(
        staleJob({ kind: "image", providerTaskId: null }),
        NOW,
        ACTIONS,
      ),
    ).toEqual({ to: "fail", errorCode: "resultUnknown" })
  })

  test("paid work with a provider task id is enqueued again to poll for the result", () => {
    expect(
      decideStaleJob(
        staleJob({ kind: "image", providerTaskId: "task-1" }),
        NOW,
        ACTIONS,
      ),
    ).toEqual({ to: "requeue", action: "generateImage" })
  })

  test("a kind this build has no action for cannot be enqueued, so it fails", () => {
    expect(
      decideStaleJob(staleJob({ kind: "video" }), NOW, {
        image: "generateImage",
      }),
    ).toEqual({ to: "fail", errorCode: "workerUnavailable" })
  })
})

describe("reconcileStaleAiMediaJobs: plans", () => {
  beforeEach(() => {
    state.findStale.mockResolvedValue([])
    state.reconcileStalled.mockResolvedValue(0)
  })

  test("takes stalled plans up again, a bounded number a run", async () => {
    state.reconcileStalled.mockResolvedValue(2)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.reconcileStalled).toHaveBeenCalledOnce()
    expect(state.reconcileStalled).toHaveBeenCalledWith({ limit: 10 })
  })

  test("a plan sweep that fails is logged and does not stop the next run", async () => {
    state.reconcileStalled.mockRejectedValue(new Error("db down"))

    await expect(reconcileStaleAiMediaJobs(NOW)).resolves.toBeUndefined()
    expect(state.loggerError).toHaveBeenCalledOnce()
  })

  test("the media jobs are settled first and are not held up by the plans", async () => {
    state.findStale.mockResolvedValueOnce([])
    state.reconcileStalled.mockImplementation(() => {
      expect(state.findStale).toHaveBeenCalled()
      return Promise.resolve(0)
    })

    await reconcileStaleAiMediaJobs(NOW)
  })
})

describe("reconcileStaleAiMediaJobs", () => {
  const stale = (id: string, overrides: Record<string, unknown> = {}) => ({
    ...staleJob(),
    id,
    progress: { done: 0, total: 1 },
    resultFileIds: [],
    workspaceId: "ws-1",
    ...overrides,
  })

  test("enqueues a requeued job only for the sweeper whose write landed", async () => {
    state.findStale.mockResolvedValue([stale("a"), stale("b")])
    state.requeueStale.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.enqueuePostStudioJob).toHaveBeenCalledTimes(1)
    expect(state.enqueuePostStudioJob).toHaveBeenCalledWith({
      action: "renderVideo",
      attempt: 1,
      jobId: "a",
      workspaceId: "ws-1",
    })
    expect(state.requeueStale).toHaveBeenCalledWith({
      job: expect.objectContaining({ id: "a" }),
      now: NOW,
    })
  })

  test("fails what cannot be saved, with the code of its policy, and enqueues nothing", async () => {
    state.findStale.mockResolvedValue([
      stale("p", { kind: "image", providerTaskId: null }),
    ])
    state.failStale.mockResolvedValue(true)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.failStale).toHaveBeenCalledWith({
      job: expect.objectContaining({ id: "p" }),
      now: NOW,
      to: "fail",
      errorCode: "resultUnknown",
    })
    expect(state.enqueuePostStudioJob).not.toHaveBeenCalled()
  })

  test("one row that throws does not stop the others", async () => {
    state.findStale.mockResolvedValue([stale("a"), stale("b")])
    state.requeueStale
      .mockRejectedValueOnce(new Error("db"))
      .mockResolvedValue(true)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.enqueuePostStudioJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "b" }),
    )
    expect(state.loggerError).toHaveBeenCalledTimes(1)
  })

  test("reads a bounded number of full batches per tick", async () => {
    state.findStale.mockImplementation(async () =>
      Array.from({ length: 100 }, (_, index) => stale(`j${index}`)),
    )
    state.requeueStale.mockResolvedValue(false)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.findStale).toHaveBeenCalledTimes(5)
  })

  test("stops at the first short batch", async () => {
    state.findStale.mockResolvedValue([stale("a")])
    state.requeueStale.mockResolvedValue(false)

    await reconcileStaleAiMediaJobs(NOW)

    expect(state.findStale).toHaveBeenCalledTimes(1)
  })
})

describe("startPostStudioWorker", () => {
  const options = () => {
    startPostStudioWorker()
    return state.workerOptions[0]
  }

  test("only a refused profile retains its completed job id for 15 minutes", async () => {
    const handler = vi
      .spyOn(postStudioHandlers, "buildPageProfile")
      .mockResolvedValueOnce("profileUnavailable")
      .mockResolvedValueOnce(undefined)
    const job = {
      attemptsMade: 0,
      data: {
        type: "buildPageProfile",
        data: { workspaceId: "w1", jobId: "d1" },
      },
      opts: { removeOnComplete: true },
    }
    startPostStudioWorker()
    try {
      await state.processJob(job)
      expect(job.opts.removeOnComplete).toEqual({ age: 900 })
      const success = { ...job, opts: { removeOnComplete: true } }
      await state.processJob(success)
      expect(success.opts.removeOnComplete).toBe(true)
    } finally {
      handler.mockRestore()
    }
  })

  test("a stalled job fails instead of running again: paid work is never repeated by BullMQ", () => {
    expect(options().maxStalledCount).toBe(0)
  })

  test("a stalled failure is routine (the sweeper handles it): warn, not error", () => {
    options().onFailed(
      { id: "j" },
      new Error("job stalled more than allowable limit"),
    )

    expect(state.loggerWarn).toHaveBeenCalledTimes(1)
    expect(state.logJobFailed).not.toHaveBeenCalled()
  })

  test("any other failure goes through the queue's default failure log", () => {
    const err = new Error("boom")
    const job = { id: "j" }

    options().onFailed(job, err)

    expect(state.logJobFailed).toHaveBeenCalledWith("postStudio", job, err)
  })
})
