import { Readable } from "node:stream"
import {
  type MetaBusinessAgentErrorCode,
  MetaBusinessAgentException,
} from "@chatbotx.io/integration-meta-business-agent"
import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  blockedOwner: { value: false },
  busy: { value: false },
  completeDelivered: vi.fn(),
  service: {
    claim: vi.fn(),
    end: vi.fn(),
    findForJob: vi.fn(),
    requeue: vi.fn(),
    sweepWorkspacePrefix: vi.fn(),
  },
  findFileUploadTarget: vi.fn(),
  reconcileTemporaryFile: vi.fn(),
  getObject: vi.fn(),
  getObjectStream: vi.fn(),
  uploadKnowledgeFile: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}))

// The real Meta destination (its failure classes are part of what the job settles
// on); only its runtime lookups are replaced.
vi.mock("../../../packages/business/src/meta-business-agent/runtime", () => ({
  findTarget: mocks.findFileUploadTarget,
  requireTarget: vi.fn(),
  callMeta: vi.fn(),
  invalidateOverview: vi.fn(),
}))
vi.mock("@chatbotx.io/business", async () => {
  const destination = await import(
    "../../../packages/business/src/meta-business-agent/knowledge-file-destination"
  )
  return {
    completeDeliveredTemporaryFile: mocks.completeDelivered,
    createMetaBusinessAgentKnowledgeDestination:
      destination.createMetaBusinessAgentKnowledgeDestination,
    temporaryFileService: mocks.service,
    reconcileTemporaryFile: mocks.reconcileTemporaryFile,
    runTemporaryFileExclusive: async (_id: string, fn: () => Promise<void>) => {
      if (mocks.busy.value) {
        return false
      }
      await fn()
      return true
    },
    withBlockedOwnerGuard: async (
      _workspaceId: string,
      fn: () => Promise<void>,
    ) => {
      if (mocks.blockedOwner.value) {
        return
      }
      await fn()
    },
  }
})
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getObject: mocks.getObject,
    getObjectStream: mocks.getObjectStream,
  },
}))
vi.mock(
  "@chatbotx.io/integration-meta-business-agent/node/file-upload",
  () => ({
    uploadKnowledgeFile: mocks.uploadKnowledgeFile,
  }),
)
vi.mock("@chatbotx.io/worker-config", () => ({
  queueNames: { enum: { temporaryFileDelivery: "temporaryFileDelivery" } },
  TemporaryFileDeliveryJobAction: {
    upload: "upload",
    sweepWorkspaceUploads: "sweepWorkspaceUploads",
  },
}))
vi.mock("../src/lib/create-queue-worker", () => ({
  logJobFailed: (queue: string, job: { id?: string } | undefined, err: Error) =>
    mocks.error({ queue, jobId: job?.id, err }, "Job has failed"),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.error, info: mocks.info, warn: mocks.warn },
}))
vi.mock("../src/lib/meta-business-agent-gateway", () => ({
  metaBusinessAgentGateway: { listFiles: vi.fn() },
}))
vi.mock("../src/lib/run-job-with-audit-context", () => ({
  runJobWithAuditContext: async (_context: unknown, fn: () => Promise<void>) =>
    await fn(),
}))

const { DeliveryFailedError, DeliveryRetryError, logDeliveryJobFailed } =
  await import("../src/temporary-file/errors")
const { processTemporaryFileDeliveryJob } = await import(
  "../src/temporary-file/process-job"
)

const DATA = { workspaceId: "ws-1", inboxId: "inbox-1", uploadId: "up-1" }
const SIZE = 100
const TARGET = { entityId: "phone-1", accessToken: "token-never-logged" }

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "up-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  purpose: "metaBusinessAgentKnowledge",
  status: "queued",
  revision: 2,
  storagePath: "temporary-files/ws-1/metaBusinessAgentKnowledge/inbox-1/up-1",
  storageETag: '"etag-1"',
  sizeBytes: String(SIZE),
  destinationName: "Price-List-abcdef123456.pdf",
  ...overrides,
})

type JobOverrides = { attemptsMade?: number; attempts?: number }

const runUpload = (overrides: JobOverrides = {}) =>
  processTemporaryFileDeliveryJob({
    id: "temporary-file-up-1-0",
    attemptsMade: overrides.attemptsMade ?? 0,
    opts: { attempts: overrides.attempts ?? 3 },
    data: { type: "upload", data: DATA },
  } as never)

const metaFailure = (
  code: MetaBusinessAgentErrorCode,
  options: { httpStatusCode?: number; outcomeUnknown?: boolean } = {},
) =>
  new MetaBusinessAgentException(
    { httpStatusCode: options.httpStatusCode ?? 400 },
    { code, outcomeUnknown: options.outcomeUnknown ?? false },
  )

const storageError = (httpStatusCode: number) =>
  Object.assign(new Error("s3"), { $metadata: { httpStatusCode } })

const drain = async (stream: Readable): Promise<void> => {
  for await (const _chunk of stream) {
    // Consumed like the HTTP body: one chunk at a time.
  }
}

/** The stored object: `bytes` long, in 10-byte chunks. */
const storedObject = (bytes: number) =>
  Readable.from(
    Array.from({ length: Math.ceil(bytes / 10) }, (_, index) =>
      Buffer.alloc(Math.min(10, bytes - index * 10), 1),
    ),
  )

beforeEach(() => {
  vi.resetAllMocks()
  mocks.blockedOwner.value = false
  mocks.busy.value = false
  mocks.service.findForJob.mockResolvedValue(row())
  mocks.findFileUploadTarget.mockResolvedValue(TARGET)
  mocks.service.claim.mockImplementation(async (claimed) => ({
    ...claimed,
    status: "processing",
    revision: claimed.revision + 1,
  }))
  mocks.service.requeue.mockImplementation(async (claimed) => ({
    ...claimed,
    status: "queued",
  }))
  mocks.service.end.mockImplementation(async (claimed, outcome) => ({
    ...claimed,
    ...outcome,
  }))
  mocks.completeDelivered.mockImplementation(
    async (_destination, claimed, fileId) => ({
      ...claimed,
      status: "succeeded",
      externalId: fileId,
    }),
  )
  mocks.getObjectStream.mockImplementation(async () => ({
    stream: storedObject(SIZE),
  }))
  mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
    await drain(input.content)
    return { id: "meta-file-1" }
  })
  mocks.reconcileTemporaryFile.mockImplementation(
    async (_destination, _target, claimed) => ({
      ...claimed,
      status: "outcomeUnknown",
    }),
  )
})

describe("a successful upload", () => {
  test("claims the row, streams the object once and completes it with Meta's file id", async () => {
    await runUpload()

    expect(mocks.service.findForJob).toHaveBeenCalledWith(DATA)
    expect(mocks.service.claim).toHaveBeenCalledOnce()
    expect(mocks.uploadKnowledgeFile).toHaveBeenCalledOnce()
    const [target, input] = mocks.uploadKnowledgeFile.mock.calls[0] as [
      unknown,
      { fileName: string; sizeBytes: number; content: Readable },
    ]
    expect(target).toBe(TARGET)
    expect(input.fileName).toBe("Price-List-abcdef123456.pdf")
    expect(input.sizeBytes).toBe(SIZE)
    expect(mocks.completeDelivered).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "metaBusinessAgentKnowledge" }),
      expect.objectContaining({ status: "processing" }),
      "meta-file-1",
    )
  })

  test("reads the object IfMatch the stored ETag, as a stream, never into memory", async () => {
    await runUpload()

    expect(mocks.getObjectStream).toHaveBeenCalledWith(
      "temporary-files/ws-1/metaBusinessAgentKnowledge/inbox-1/up-1",
      { ifMatch: '"etag-1"' },
    )
    // The buffering reader is never used, and Meta gets a Readable, not a Buffer.
    expect(mocks.getObject).not.toHaveBeenCalled()
    const input = (mocks.uploadKnowledgeFile.mock.calls[0] as unknown[])[1] as {
      content: unknown
    }
    expect(input.content).toBeInstanceOf(Readable)
  })

  test("destroys the object's stream when the call is over", async () => {
    const source = storedObject(SIZE)
    mocks.getObjectStream.mockResolvedValue({ stream: source })

    await runUpload()

    expect(source.destroyed).toBe(true)
  })

  test("a completion that lost to a sweep is logged", async () => {
    mocks.completeDelivered.mockResolvedValue(null)

    await runUpload()

    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe("a job that has nothing to do", () => {
  test("a missing row (or one of another inbox) is skipped", async () => {
    mocks.service.findForJob.mockResolvedValue(null)

    await runUpload()

    expect(mocks.service.claim).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })

  test.each([
    "awaitingUpload",
    "processing",
    "succeeded",
    "failed",
    "outcomeUnknown",
  ])("a %s row is skipped: never sent again", async (status) => {
    mocks.service.findForJob.mockResolvedValue(row({ status }))

    await runUpload()

    expect(mocks.service.claim).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })

  test("losing the claim to another worker ends the job without sending", async () => {
    mocks.service.claim.mockResolvedValue(null)

    await runUpload()

    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
    expect(mocks.getObjectStream).not.toHaveBeenCalled()
  })

  test("a blocked owner is a bare return: nothing is read, claimed or thrown", async () => {
    mocks.blockedOwner.value = true

    await expect(runUpload()).resolves.toBeUndefined()

    expect(mocks.service.findForJob).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })

  test("an upload another worker holds is skipped", async () => {
    mocks.busy.value = true

    await expect(runUpload()).resolves.toBeUndefined()

    expect(mocks.service.findForJob).not.toHaveBeenCalled()
  })
})

describe("the target", () => {
  test("a disconnected or deleted inbox fails the row as targetUnavailable", async () => {
    mocks.findFileUploadTarget.mockResolvedValue(null)

    await expect(runUpload()).rejects.toBeInstanceOf(UnrecoverableError)

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "queued" }),
      { status: "failed", errorCode: "targetUnavailable" },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.service.claim).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })
})

describe("reading the stored object", () => {
  test("a changed object (ETag mismatch, 412) fails the row as fileChanged without sending", async () => {
    mocks.getObjectStream.mockRejectedValue(storageError(412))

    await expect(runUpload()).rejects.toMatchObject({
      name: "DeliveryFailedError",
      errorCode: "fileChanged",
    })

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "failed", errorCode: "fileChanged" },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })

  test("a missing object fails the row as objectMissing", async () => {
    mocks.getObjectStream.mockRejectedValue(storageError(404))

    await expect(runUpload()).rejects.toMatchObject({
      errorCode: "objectMissing",
    })
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })

  test("a storage outage was never sent: the row goes back to queued and BullMQ retries", async () => {
    mocks.getObjectStream.mockRejectedValue(storageError(503))

    await expect(runUpload()).rejects.toBeInstanceOf(DeliveryRetryError)

    expect(mocks.service.requeue).toHaveBeenCalledOnce()
    expect(mocks.uploadKnowledgeFile).not.toHaveBeenCalled()
  })
})

describe("the size guard", () => {
  test("a stored object longer than verified aborts the upload and fails sizeMismatch, not reconciled", async () => {
    mocks.getObjectStream.mockResolvedValue({ stream: storedObject(SIZE + 30) })
    mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
      try {
        await drain(input.content)
      } catch {
        // The HTTP client wraps what the body stream raised.
        throw metaFailure("unavailable", {
          httpStatusCode: 502,
          outcomeUnknown: true,
        })
      }
      return { id: "meta-file-1" }
    })

    await expect(runUpload()).rejects.toMatchObject({
      errorCode: "sizeMismatch",
    })

    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
    expect(mocks.completeDelivered).not.toHaveBeenCalled()
  })

  test("a short read fails sizeMismatch as well", async () => {
    mocks.getObjectStream.mockResolvedValue({ stream: storedObject(SIZE - 30) })
    mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
      try {
        await drain(input.content)
      } catch {
        throw metaFailure("unavailable", {
          httpStatusCode: 502,
          outcomeUnknown: true,
        })
      }
      return { id: "meta-file-1" }
    })

    await expect(runUpload()).rejects.toMatchObject({
      errorCode: "sizeMismatch",
    })
    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
  })
})

describe("failure classes", () => {
  test.each([
    ["a 429", metaFailure("rateLimited", { httpStatusCode: 429 })],
    [
      "a request that never left (connection refused)",
      metaFailure("unavailable", { httpStatusCode: 502 }),
    ],
  ])("%s is proven not applied: queued again and retried", async (_name, error) => {
    mocks.uploadKnowledgeFile.mockRejectedValue(error)

    await expect(runUpload()).rejects.toBeInstanceOf(DeliveryRetryError)

    expect(mocks.service.requeue).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
    expect(mocks.service.end).not.toHaveBeenCalled()
  })

  test("on the last attempt a not-applied failure fails the row as retriesExhausted", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(
      metaFailure("rateLimited", { httpStatusCode: 429 }),
    )

    const error = await runUpload({ attemptsMade: 2, attempts: 3 }).catch(
      (thrown: unknown) => thrown,
    )

    expect(error).toBeInstanceOf(UnrecoverableError)
    expect(error).toMatchObject({ errorCode: "retriesExhausted" })
    expect(mocks.service.requeue).not.toHaveBeenCalled()
    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "failed", errorCode: "retriesExhausted" },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
  })

  test("a requeue that lost the race ends quietly: the row moved on", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(
      metaFailure("rateLimited", { httpStatusCode: 429 }),
    )
    mocks.service.requeue.mockResolvedValue(null)

    await expect(runUpload()).resolves.toBeUndefined()
    expect(mocks.service.end).not.toHaveBeenCalled()
    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
  })

  describe("a requeue that throws after a not-applied failure", () => {
    const failNotApplied = () =>
      mocks.uploadKnowledgeFile.mockRejectedValue(
        metaFailure("rateLimited", { httpStatusCode: 429 }),
      )

    test("a blip is retried in place, so the row is queued again and BullMQ retries the job", async () => {
      vi.useFakeTimers()
      try {
        failNotApplied()
        mocks.service.requeue
          .mockRejectedValueOnce(new Error("db blip"))
          .mockResolvedValueOnce(row({ status: "queued" }))

        const pending = runUpload().catch((thrown: unknown) => thrown)
        await vi.advanceTimersByTimeAsync(1000)

        expect(await pending).toBeInstanceOf(DeliveryRetryError)
        expect(mocks.service.requeue).toHaveBeenCalledTimes(2)
        expect(mocks.service.end).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    test("an outage that lasts throws the requeue error without failing the row or reconciling it", async () => {
      vi.useFakeTimers()
      try {
        failNotApplied()
        mocks.service.requeue.mockRejectedValue(new Error("db down"))

        const pending = runUpload().catch((thrown: unknown) => thrown)
        await vi.advanceTimersByTimeAsync(2000)

        expect(await pending).toMatchObject({ message: "db down" })
        expect(mocks.service.requeue).toHaveBeenCalledTimes(3)
        expect(mocks.service.end).not.toHaveBeenCalled()
        expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  test("a 400 is final: the row fails as contentRejected, no retry", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(metaFailure("contentRejected"))

    const error = await runUpload().catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(UnrecoverableError)
    expect(error).toBeInstanceOf(DeliveryFailedError)
    expect(error).toMatchObject({ errorCode: "contentRejected" })
    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "failed", errorCode: "contentRejected" },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.service.requeue).not.toHaveBeenCalled()
  })

  test.each([
    [
      "no access",
      metaFailure("noAccess", { httpStatusCode: 403 }),
      "accessDenied",
    ],
    [
      "terms not accepted",
      metaFailure("termsRequired", { httpStatusCode: 403 }),
      "notReady",
    ],
    ["not onboarded", metaFailure("notOnboarded"), "notReady"],
    ["routing not set up", metaFailure("routingSetupRequired"), "notReady"],
    ["payment required", metaFailure("paymentRequired"), "notReady"],
    [
      "a 404",
      metaFailure("notFound", { httpStatusCode: 404 }),
      "targetUnavailable",
    ],
  ])("%s is a definite refusal: final with its own code, never retried", async (_name, error, errorCode) => {
    mocks.uploadKnowledgeFile.mockRejectedValue(error)

    await expect(runUpload()).rejects.toMatchObject({ errorCode })

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "failed", errorCode },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.service.requeue).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).toHaveBeenCalledOnce()
  })

  test.each([
    [
      "a 403 refusal",
      metaFailure("noAccess", { httpStatusCode: 403 }),
      "accessDenied",
    ],
    ["a 400 rejection", metaFailure("contentRejected"), "contentRejected"],
  ])("%s answered early while the body was cancelled keeps its own settlement", async (_name, error, errorCode) => {
    const source = new Readable({
      read() {
        this.destroy(new Error("aborted by the client"))
      },
    })
    mocks.getObjectStream.mockResolvedValue({ stream: source })
    mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
      await drain(input.content).catch(() => undefined)
      throw error
    })

    await expect(runUpload()).rejects.toMatchObject({ errorCode })

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "failed", errorCode },
      expect.objectContaining({ recoveryDelayMs: expect.any(Number) }),
    )
    expect(mocks.service.requeue).not.toHaveBeenCalled()
  })

  test("a storage read that fails mid-stream sent an incomplete body: not applied, retried, not reconciled", async () => {
    const source = new Readable({
      read() {
        this.destroy(new Error("connection reset"))
      },
    })
    mocks.getObjectStream.mockResolvedValue({ stream: source })
    mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
      try {
        await drain(input.content)
      } catch {
        throw metaFailure("unavailable", {
          httpStatusCode: 502,
          outcomeUnknown: true,
        })
      }
      return { id: "meta-file-1" }
    })

    await expect(runUpload()).rejects.toBeInstanceOf(DeliveryRetryError)

    expect(mocks.service.requeue).toHaveBeenCalledOnce()
    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
  })

  test("a destination that gives up and cancels the body is a maybe-applied failure, not a storage failure: reconciled, never re-sent", async () => {
    const source = storedObject(SIZE)
    mocks.getObjectStream.mockResolvedValue({ stream: source })
    mocks.uploadKnowledgeFile.mockImplementation(async (_target, input) => {
      // The HTTP client cancels the request body, then reports the timeout.
      input.content.on("error", () => undefined)
      input.content.destroy(new Error("body cancelled"))
      await new Promise((resolve) => setImmediate(resolve))
      throw metaFailure("unavailable", {
        httpStatusCode: 504,
        outcomeUnknown: true,
      })
    })

    await expect(runUpload()).resolves.toBeUndefined()

    expect(source.destroyed).toBe(true)
    expect(mocks.reconcileTemporaryFile).toHaveBeenCalledOnce()
    expect(mocks.service.requeue).not.toHaveBeenCalled()
    expect(mocks.service.end).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).toHaveBeenCalledOnce()
  })

  test.each([
    [
      "a timeout or dropped connection",
      metaFailure("unavailable", { httpStatusCode: 502, outcomeUnknown: true }),
    ],
    [
      "a 503",
      metaFailure("unavailable", { httpStatusCode: 503, outcomeUnknown: true }),
    ],
    [
      "a 409 duplicate name",
      metaFailure("alreadyExists", { httpStatusCode: 409 }),
    ],
  ])("%s may have applied: reconciled, and the file is never sent again", async (_name, error) => {
    mocks.uploadKnowledgeFile.mockRejectedValue(error)

    await expect(runUpload()).resolves.toBeUndefined()

    expect(mocks.reconcileTemporaryFile).toHaveBeenCalledOnce()
    expect(mocks.uploadKnowledgeFile).toHaveBeenCalledOnce()
    expect(mocks.service.requeue).not.toHaveBeenCalled()
    expect(mocks.service.end).not.toHaveBeenCalled()
  })

  test("a reconcile that itself fails does not fail the job: the lease sweep reconciles later", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 504, outcomeUnknown: true }),
    )
    mocks.reconcileTemporaryFile.mockRejectedValue(new Error("meta list down"))

    await expect(runUpload()).resolves.toBeUndefined()

    expect(mocks.service.requeue).not.toHaveBeenCalled()
    expect(mocks.uploadKnowledgeFile).toHaveBeenCalledOnce()
  })

  test("an error that is not Meta's is reconciled, never retried blindly", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(new TypeError("fetch failed"))

    await expect(runUpload()).resolves.toBeUndefined()

    expect(mocks.reconcileTemporaryFile).toHaveBeenCalledOnce()
    expect(mocks.service.requeue).not.toHaveBeenCalled()
  })

  test("a settlement that lost to a sweep (fail returns null) ends the job quietly", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(metaFailure("contentRejected"))
    mocks.service.end.mockResolvedValue(null)

    await expect(runUpload()).resolves.toBeUndefined()
  })
})

describe("never logs secrets", () => {
  test("no log call carries the access token", async () => {
    mocks.uploadKnowledgeFile.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 504, outcomeUnknown: true }),
    )

    await runUpload()

    const logged = JSON.stringify([
      mocks.warn.mock.calls,
      mocks.error.mock.calls,
      mocks.info.mock.calls,
    ])
    expect(logged).not.toContain("token-never-logged")
  })
})

describe("the queue's other job", () => {
  test("a purged workspace's late-PUT sweep deletes the prefix, outside the blocked-owner guard", async () => {
    mocks.blockedOwner.value = true
    mocks.service.sweepWorkspacePrefix.mockResolvedValue(2)

    await processTemporaryFileDeliveryJob({
      id: "temporary-file-sweep-ws-1",
      data: { type: "sweepWorkspaceUploads", data: { workspaceId: "ws-1" } },
    } as never)

    expect(mocks.service.sweepWorkspacePrefix).toHaveBeenCalledWith("ws-1")
    expect(mocks.service.findForJob).not.toHaveBeenCalled()
  })

  test("a failed sweep throws so BullMQ retries it", async () => {
    mocks.service.sweepWorkspacePrefix.mockRejectedValue(new Error("s3 down"))

    await expect(
      processTemporaryFileDeliveryJob({
        data: { type: "sweepWorkspaceUploads", data: { workspaceId: "ws-1" } },
      } as never),
    ).rejects.toThrow("s3 down")
  })

  test("an unknown job type is a no-op", async () => {
    await expect(
      processTemporaryFileDeliveryJob({
        data: { type: "somethingElse", data: {} },
      } as never),
    ).resolves.toBeUndefined()
  })
})

describe("logDeliveryJobFailed", () => {
  const job = { id: "temporary-file-up-1-0" } as never

  test.each([
    ["a retry", new DeliveryRetryError({ cause: new Error("429") })],
    ["a final failure", new DeliveryFailedError("contentRejected")],
  ])("%s is an expected outcome logged at warn", (_name, error) => {
    logDeliveryJobFailed(job, error)

    expect(mocks.warn).toHaveBeenCalledOnce()
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test("anything else is an error", () => {
    logDeliveryJobFailed(job, new Error("boom"))

    expect(mocks.error).toHaveBeenCalledWith(
      expect.objectContaining({ queue: "temporaryFileDelivery" }),
      "Job has failed",
    )
    expect(mocks.warn).not.toHaveBeenCalled()
  })
})
