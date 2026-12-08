import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  queueAdd: vi.fn(async () => "job-id"),
  getJob: vi.fn(),
}))

// Mock bullmq's `Queue` so importing the real queue never opens a socket.
vi.mock("bullmq", () => ({
  Queue: class {
    add = mocks.queueAdd
    getJob = mocks.getJob
  },
}))

vi.mock("../src/lib/connection", () => ({
  fakeQueue: { add: vi.fn() },
  getQueueConnection: () => ({}),
  isNoRedisEnv: () => false,
}))

const {
  enqueueTemporaryFileDelivery,
  enqueueWorkspaceUploadSweep,
  TemporaryFileDeliveryJobAction,
  getTemporaryFileDeliveryJobState,
  WORKSPACE_UPLOAD_SWEEP_DELAY_MS,
} = await import("../src/queues/temporary-file-delivery")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("enqueueTemporaryFileDelivery", () => {
  test("adds one job under the caller's id, with the shared three-attempt budget", async () => {
    await enqueueTemporaryFileDelivery({
      jobId: "temporary-file-up-1-0",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      uploadId: "up-1",
    })

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      TemporaryFileDeliveryJobAction.upload,
      {
        type: TemporaryFileDeliveryJobAction.upload,
        data: { workspaceId: "ws-1", inboxId: "inbox-1", uploadId: "up-1" },
      },
      expect.objectContaining({
        jobId: "temporary-file-up-1-0",
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
      }),
    )
  })

  test("keeps a failed job longer than a completed one, and neither is dropped at once, so the id keeps deduping and the sweep can read a failure", async () => {
    await enqueueTemporaryFileDelivery({
      jobId: "temporary-file-up-1-0",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      uploadId: "up-1",
    })

    const options = (mocks.queueAdd.mock.calls[0] as unknown[])[2] as {
      removeOnComplete: { age: number }
      removeOnFail: { age: number }
    }
    expect(options.removeOnComplete.age).toBeGreaterThan(0)
    expect(options.removeOnFail.age).toBeGreaterThan(
      options.removeOnComplete.age,
    )
  })
})

describe("enqueueWorkspaceUploadSweep", () => {
  test("is one delayed job per workspace, a colon-free id, after the last signature expired", async () => {
    await enqueueWorkspaceUploadSweep("ws-1")

    const [name, payload, options] = mocks.queueAdd.mock.calls[0] as [
      string,
      unknown,
      { jobId: string; delay: number },
    ]
    expect(name).toBe(TemporaryFileDeliveryJobAction.sweepWorkspaceUploads)
    expect(payload).toEqual({
      type: TemporaryFileDeliveryJobAction.sweepWorkspaceUploads,
      data: { workspaceId: "ws-1" },
    })
    expect(options.jobId).toBe("temporary-file-sweep-ws-1")
    expect(options.jobId).not.toContain(":")
    expect(options.delay).toBe(WORKSPACE_UPLOAD_SWEEP_DELAY_MS)
    // Five-minute presigned PUT plus margin.
    expect(options.delay).toBeGreaterThan(5 * 60 * 1000)
  })
})

describe("getTemporaryFileDeliveryJobState", () => {
  test("is missing when no job has the id", async () => {
    mocks.getJob.mockResolvedValue(undefined)

    expect(await getTemporaryFileDeliveryJobState("j-1")).toBe("missing")
  })

  test.each([
    ["waiting", "live"],
    ["active", "live"],
    ["delayed", "live"],
    ["prioritized", "live"],
    ["waiting-children", "live"],
    ["unknown", "live"],
    ["completed", "completed"],
    ["failed", "failed"],
  ])("maps the BullMQ state %s to %s", async (bullmqState, expected) => {
    mocks.getJob.mockResolvedValue({ getState: async () => bullmqState })

    expect(await getTemporaryFileDeliveryJobState("j-1")).toBe(expected)
    expect(mocks.getJob).toHaveBeenCalledWith("j-1")
  })
})
