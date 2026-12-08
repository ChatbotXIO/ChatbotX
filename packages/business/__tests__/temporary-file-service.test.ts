import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { temporaryFileRow } from "./helpers/temporary-file"

const mocks = vi.hoisted(() => ({
  bumpEnqueueGeneration: vi.fn(),
  deleteById: vi.fn(),
  deleteObject: vi.fn(),
  deleteStorageCleaned: vi.fn(),
  drain: vi.fn(),
  enqueueSweep: vi.fn(),
  findById: vi.fn(),
  listBatch: vi.fn(),
  listDeletable: vi.fn(),
  listDue: vi.fn(),
  listOrphaned: vi.fn(),
  postponeNextAction: vi.fn(),
  listObjects: vi.fn(),
  listPendingStorageCleanup: vi.fn(),
  markRemoved: vi.fn(),
  markStorageDeleted: vi.fn(),
  scheduleStorageCleanup: vi.fn(),
  transition: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  temporaryFileRepository: {
    bumpEnqueueGeneration: mocks.bumpEnqueueGeneration,
    deleteById: mocks.deleteById,
    deleteStorageCleaned: mocks.deleteStorageCleaned,
    findById: mocks.findById,
    listDeletable: mocks.listDeletable,
    listDue: mocks.listDue,
    listOrphaned: mocks.listOrphaned,
    postponeNextAction: mocks.postponeNextAction,
    listPendingStorageCleanup: mocks.listPendingStorageCleanup,
    listWorkspaceBatch: mocks.listBatch,
    markRemoved: mocks.markRemoved,
    markStorageDeleted: mocks.markStorageDeleted,
    scheduleStorageCleanup: mocks.scheduleStorageCleanup,
    transition: mocks.transition,
  },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    deleteObject: mocks.deleteObject,
    listObjects: mocks.listObjects,
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWorkspaceUploadSweep: mocks.enqueueSweep,
}))

vi.mock("../src/workspace-lifecycle/purge-batch", () => ({
  drainStoredObjects: mocks.drain,
}))

const { temporaryFileService } = await import("../src/temporary-file/service")

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const NOW = new Date("2026-12-01T12:00:00.000Z")
const minutesFromNow = (minutes: number) =>
  new Date(NOW.getTime() + minutes * MINUTE_MS)

const POLICY = {
  uploadAllowanceMs: 65 * MINUTE_MS,
  leaseMs: 15 * MINUTE_MS,
  recoveryDelayMs: 10 * MINUTE_MS,
  latePutGuardMs: 10 * MINUTE_MS,
  failureRetentionMs: 30 * DAY_MS,
  removedRetentionMs: 0,
}

const upload = temporaryFileRow

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  mocks.drain.mockResolvedValue({ complete: true, deleted: 0 })
  mocks.deleteObject.mockResolvedValue(undefined)
  mocks.enqueueSweep.mockResolvedValue(undefined)
  mocks.transition.mockImplementation(async (input) => ({
    ...upload(),
    ...input.patch,
  }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe("temporaryFileService.purgeWorkspace", () => {
  test("drains the workspace's uploads through the shared stored-object drain", async () => {
    const tx = { tx: true }

    await expect(
      temporaryFileService.purgeWorkspace({
        batchSize: 5,
        deadlineAt: 99,
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual({ complete: true, deleted: 0 })

    const props = mocks.drain.mock.calls[0]?.[0]
    expect(props).toMatchObject({
      batchSize: 5,
      deadlineAt: 99,
      table: "TemporaryFile",
      workspaceId: "ws-1",
    })
    await props.listBatch(7, tx)
    expect(
      props.objectPath({
        id: "1",
        storagePath: "temporary-files/ws-1/1",
      }),
    ).toBe("temporary-files/ws-1/1")
    await props.deleteObject("temporary-files/ws-1/1")
    await props.deleteRow("1", tx)
    expect(mocks.listBatch).toHaveBeenCalledWith(
      { limit: 7, workspaceId: "ws-1" },
      tx,
    )
    expect(mocks.deleteObject).toHaveBeenCalledWith("temporary-files/ws-1/1")
    expect(mocks.deleteById).toHaveBeenCalledWith("1", tx)
  })

  test("schedules the late-PUT sweep of the workspace once the drain is complete", async () => {
    await temporaryFileService.purgeWorkspace({
      workspaceId: "ws-1",
    })

    expect(mocks.enqueueSweep).toHaveBeenCalledWith("ws-1")
  })

  test("does not schedule the sweep while the drain is incomplete", async () => {
    mocks.drain.mockResolvedValue({ complete: false, deleted: 3 })

    await temporaryFileService.purgeWorkspace({
      workspaceId: "ws-1",
    })

    expect(mocks.enqueueSweep).not.toHaveBeenCalled()
  })

  test("fails the pass when the sweep cannot be queued, so the purge job retries it", async () => {
    mocks.enqueueSweep.mockRejectedValue(new Error("redis down"))

    await expect(
      temporaryFileService.purgeWorkspace({ workspaceId: "ws-1" }),
    ).rejects.toThrow("redis down")
  })
})

describe("temporaryFileService.sweepWorkspacePrefix", () => {
  test("lists the workspace's upload prefix and deletes every object found", async () => {
    mocks.listObjects.mockResolvedValue({
      Contents: [{ Key: "temporary-files/ws-1/a" }, { Key: "x/b" }, {}],
      IsTruncated: false,
    })

    const deleted = await temporaryFileService.sweepWorkspacePrefix("ws-1")

    expect(mocks.listObjects).toHaveBeenCalledWith("temporary-files/ws-1/", {
      MaxKeys: 1000,
    })
    expect(mocks.deleteObject.mock.calls).toEqual([
      ["temporary-files/ws-1/a"],
      ["x/b"],
    ])
    expect(deleted).toBe(2)
  })

  test("does nothing for an empty prefix", async () => {
    mocks.listObjects.mockResolvedValue({ IsTruncated: false })

    expect(await temporaryFileService.sweepWorkspacePrefix("ws-1")).toBe(0)
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("lists again while the listing is truncated, bounded to a few pages", async () => {
    mocks.listObjects
      .mockResolvedValueOnce({ Contents: [{ Key: "a" }], IsTruncated: true })
      .mockResolvedValueOnce({ Contents: [{ Key: "b" }], IsTruncated: false })

    expect(await temporaryFileService.sweepWorkspacePrefix("ws-1")).toBe(2)
    expect(mocks.listObjects).toHaveBeenCalledTimes(2)
  })

  test("throws, so the job retries, when the listing never ends", async () => {
    mocks.listObjects.mockResolvedValue({
      Contents: [{ Key: "a" }],
      IsTruncated: true,
    })

    await expect(
      temporaryFileService.sweepWorkspacePrefix("ws-1"),
    ).rejects.toThrow("has more than")
    expect(mocks.listObjects).toHaveBeenCalledTimes(10)
  })

  test("a failed delete throws, so the job retries", async () => {
    mocks.listObjects.mockResolvedValue({
      Contents: [{ Key: "a" }],
      IsTruncated: false,
    })
    mocks.deleteObject.mockRejectedValue(new Error("s3 down"))

    await expect(
      temporaryFileService.sweepWorkspacePrefix("ws-1"),
    ).rejects.toThrow("s3 down")
  })
})

describe("compare-and-set transitions", () => {
  test("claim moves queued to processing with the policy's lease, due at its expiry", async () => {
    await temporaryFileService.claim(upload(), POLICY)

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "queued", revision: 4 },
      patch: {
        status: "processing",
        revision: 5,
        leaseExpiresAt: minutesFromNow(15),
        nextActionAt: minutesFromNow(15),
      },
    })
  })

  test("a claim that lost the race is null", async () => {
    mocks.transition.mockResolvedValue(null)

    expect(await temporaryFileService.claim(upload(), POLICY)).toBeNull()
  })

  test("requeue moves processing back to queued, clears the lease and waits the recovery delay", async () => {
    await temporaryFileService.requeue(
      upload({ status: "processing", revision: 5 }),
      POLICY,
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "processing", revision: 5 },
      patch: {
        status: "queued",
        revision: 6,
        leaseExpiresAt: null,
        nextActionAt: minutesFromNow(10),
      },
    })
  })

  test("complete stores the destination's id, ends the work, keeps the row and cleans its storage", async () => {
    await temporaryFileService.complete(
      upload({ status: "processing", revision: 5 }),
      "file-9",
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "processing", revision: 5 },
      patch: {
        status: "succeeded",
        revision: 6,
        externalId: "file-9",
        leaseExpiresAt: null,
        nextActionAt: null,
        errorCode: null,
        finishedAt: NOW,
        storageCleanupAt: NOW,
        deleteAfterAt: null,
      },
    })
    expect(mocks.deleteObject).toHaveBeenCalledOnce()
  })

  test.each([
    "awaitingUpload",
    "queued",
    "failed",
    "succeeded",
  ] as const)("a %s row cannot be completed: no compare-and-set is tried", async (status) => {
    expect(
      await temporaryFileService.complete(upload({ status }), "file-9"),
    ).toBeNull()
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a storage cleanup that throws after a won transition does not fail it: the row is returned and the sweep retries", async () => {
    for (let call = 0; call < 2; call++) {
      mocks.deleteObject.mockRejectedValueOnce(new Error("s3 down"))
      mocks.scheduleStorageCleanup.mockRejectedValueOnce(new Error("db down"))
    }

    const completed = await temporaryFileService.complete(
      upload({ status: "processing" }),
      "file-9",
    )
    const ended = await temporaryFileService.end(
      upload({ status: "processing" }),
      { status: "outcomeUnknown" },
      POLICY,
    )

    expect(completed?.status).toBe("succeeded")
    expect(ended?.status).toBe("outcomeUnknown")
  })

  test("a complete that lost the race cleans nothing", async () => {
    mocks.transition.mockResolvedValue(null)

    expect(await temporaryFileService.complete(upload(), "file-9")).toBeNull()
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("end(failed) compares against the row's own status, stores the code, sets the retention and cleans storage", async () => {
    await temporaryFileService.end(
      upload({ status: "awaitingUpload" }),
      { status: "failed", errorCode: "retriesExhausted" },
      POLICY,
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "awaitingUpload", revision: 4 },
      patch: {
        status: "failed",
        revision: 5,
        leaseExpiresAt: null,
        nextActionAt: null,
        errorCode: "retriesExhausted",
        finishedAt: NOW,
        storageCleanupAt: NOW,
        deleteAfterAt: new Date(NOW.getTime() + 30 * DAY_MS),
      },
    })
    expect(mocks.deleteObject).toHaveBeenCalledOnce()
  })

  test("end(expired) ends an unfinished upload as expired, without an error code", async () => {
    await temporaryFileService.end(
      upload({ status: "awaitingUpload" }),
      { status: "expired" },
      POLICY,
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "awaitingUpload", revision: 4 },
      patch: expect.objectContaining({
        status: "expired",
        errorCode: null,
        deleteAfterAt: new Date(NOW.getTime() + 30 * DAY_MS),
      }),
    })
  })

  test("end(outcomeUnknown) ends a processing row as unknown, never retention-eligible", async () => {
    await temporaryFileService.end(
      upload({ status: "processing", revision: 5 }),
      { status: "outcomeUnknown" },
      POLICY,
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "processing", revision: 5 },
      patch: expect.objectContaining({
        status: "outcomeUnknown",
        revision: 6,
        nextActionAt: null,
        storageCleanupAt: NOW,
      }),
    })
    expect(mocks.transition.mock.calls[0]?.[0].patch).not.toHaveProperty(
      "deleteAfterAt",
    )
  })

  test("an end that lost the race is null and cleans nothing: the winner owns the row", async () => {
    mocks.transition.mockResolvedValue(null)

    expect(
      await temporaryFileService.end(upload(), { status: "expired" }, POLICY),
    ).toBeNull()
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("bumpEnqueueGeneration compares the generation the sweep read and moves the due time on", async () => {
    mocks.bumpEnqueueGeneration.mockResolvedValue(upload())

    await temporaryFileService.bumpEnqueueGeneration(upload(), POLICY)

    expect(mocks.bumpEnqueueGeneration).toHaveBeenCalledWith({
      from: {
        id: "up-1",
        status: "queued",
        revision: 4,
        enqueueGeneration: 2,
      },
      nextActionAt: minutesFromNow(10),
    })
  })

  test("postpone moves the next action one recovery delay on without bumping the revision", async () => {
    mocks.postponeNextAction.mockResolvedValue(true)

    await temporaryFileService.postpone(upload(), POLICY)

    expect(mocks.postponeNextAction).toHaveBeenCalledWith({
      from: { id: "up-1", status: "queued", revision: 4 },
      nextActionAt: minutesFromNow(10),
    })
  })

  test("finds the job's row scoped to its workspace and inbox", async () => {
    await temporaryFileService.findForJob({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      uploadId: "up-1",
    })
    await temporaryFileService.findForJob({
      workspaceId: "ws-1",
      inboxId: null,
      uploadId: "up-2",
    })

    expect(mocks.findById).toHaveBeenLastCalledWith({
      id: "up-2",
      workspaceId: "ws-1",
      inboxId: undefined,
    })
    expect(mocks.findById).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("markRemoved dates the row's deletion from the policy and passes the metadata on", async () => {
    await temporaryFileService.markRemoved(upload(), POLICY, {
      version: 1,
    })

    expect(mocks.markRemoved).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
      deleteAfterAt: NOW,
      metadata: { version: 1 },
    })
  })
})

describe("temporaryFileService.cleanupStorage (late-PUT guard)", () => {
  test("a delete after storageFinalizeAfter marks the storage deleted", async () => {
    const row = upload({ storageFinalizeAfter: minutesFromNow(-1) })

    expect(await temporaryFileService.cleanupStorage(row)).toBe(true)

    expect(mocks.deleteObject).toHaveBeenCalledWith(
      "temporary-files/ws-1/metaBusinessAgentKnowledge/inbox-1/up-1",
    )
    expect(mocks.markStorageDeleted).toHaveBeenCalledWith({
      id: "up-1",
      deletedAt: NOW,
    })
  })

  test("an earlier delete schedules the next one for storageFinalizeAfter, leaving storageDeletedAt null", async () => {
    const finalizeAfter = minutesFromNow(12)
    const row = upload({ storageFinalizeAfter: finalizeAfter })

    expect(await temporaryFileService.cleanupStorage(row)).toBe(false)

    expect(mocks.deleteObject).toHaveBeenCalledOnce()
    expect(mocks.markStorageDeleted).not.toHaveBeenCalled()
    expect(mocks.scheduleStorageCleanup).toHaveBeenCalledWith({
      id: "up-1",
      at: finalizeAfter,
    })
  })

  test("an object already known deleted is not deleted again", async () => {
    expect(
      await temporaryFileService.cleanupStorage(
        upload({ storageDeletedAt: minutesFromNow(-5) }),
      ),
    ).toBe(true)
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("the guard boundary is inclusive at exactly storageFinalizeAfter", async () => {
    const row = upload({ storageFinalizeAfter: NOW })

    expect(await temporaryFileService.cleanupStorage(row)).toBe(true)
  })

  test("a failed delete is logged, never thrown, scheduled for an hour later and not marked deleted", async () => {
    mocks.deleteObject.mockRejectedValue(new Error("s3 down"))

    expect(await temporaryFileService.cleanupStorage(upload())).toBe(false)
    expect(mocks.markStorageDeleted).not.toHaveBeenCalled()
    expect(mocks.scheduleStorageCleanup).toHaveBeenCalledWith({
      id: "up-1",
      at: minutesFromNow(60),
    })
  })

  test("a retried delete after a failed one then marks the storage deleted", async () => {
    mocks.deleteObject
      .mockRejectedValueOnce(new Error("s3 down"))
      .mockResolvedValueOnce(undefined)

    expect(await temporaryFileService.cleanupStorage(upload())).toBe(false)
    expect(await temporaryFileService.cleanupStorage(upload())).toBe(true)
    expect(mocks.markStorageDeleted).toHaveBeenCalledOnce()
  })
})

describe("sweep lists read their deadline at now", () => {
  const page = { limit: 500, after: { at: NOW, id: "up-0" }, now: NOW }

  test.each([
    ["due actions", "listDue", "listDue"],
    [
      "pending storage cleanup",
      "listPendingStorageCleanup",
      "listPendingStorageCleanup",
    ],
    ["deletable rows", "listDeletable", "listDeletable"],
  ] as const)("%s", async (_name, method, repositoryMock) => {
    mocks[repositoryMock].mockResolvedValue({ rows: [] })

    await temporaryFileService[method](page)

    expect(mocks[repositoryMock]).toHaveBeenCalledWith(page)
  })

  test("orphaned rows are asked for by purpose", async () => {
    mocks.listOrphaned.mockResolvedValue({ rows: [] })
    const input = {
      limit: 500,
      purposes: ["metaBusinessAgentKnowledge"],
    } as const

    await temporaryFileService.listOrphaned({
      ...input,
      purposes: [...input.purposes],
    })

    expect(mocks.listOrphaned).toHaveBeenCalledWith(input)
  })

  test("deleteCleaned asks the repository, which refuses an unclean row", async () => {
    mocks.deleteStorageCleaned.mockResolvedValue(false)

    expect(await temporaryFileService.deleteCleaned("up-1")).toBe(false)
    expect(mocks.deleteStorageCleaned).toHaveBeenCalledWith("up-1")
  })
})
