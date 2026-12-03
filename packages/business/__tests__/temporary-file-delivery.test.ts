import { beforeEach, describe, expect, test, vi } from "vitest"
import type { TemporaryFileIntake } from "../src/temporary-file/destination"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"
import { temporaryFileRow } from "./helpers/temporary-file"

const mocks = vi.hoisted(() => ({
  deleteObject: vi.fn(),
  findById: vi.fn(),
  markStorageDeleted: vi.fn(),
  scheduleStorageCleanup: vi.fn(),
  transition: vi.fn(),
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("@chatbotx.io/database/repositories", () => ({
  temporaryFileRepository: {
    findById: mocks.findById,
    markStorageDeleted: mocks.markStorageDeleted,
    scheduleStorageCleanup: mocks.scheduleStorageCleanup,
    transition: mocks.transition,
  },
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { deleteObject: mocks.deleteObject },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWorkspaceUploadSweep: vi.fn(),
}))
vi.mock("../src/workspace-lifecycle/purge-batch", () => ({
  drainStoredObjects: vi.fn(),
}))

const {
  checkTemporaryFile,
  completeDeliveredTemporaryFile,
  reconcileTemporaryFile,
  runTemporaryFileExclusive,
} = await import("../src/temporary-file/delivery")

const SCOPE = { workspaceId: "ws-1", inboxId: "inbox-1" }
const afterDelivered = vi.fn()
const findDeliveredIds = vi.fn()

/** A fake destination: only what reconciling reads. */
const destination: TemporaryFileIntake<string> = {
  purpose: "metaBusinessAgentKnowledge",
  ownerScope: "inbox",
  maxBytes: 100,
  limits: { perInbox: 1, perWorkspace: 1 },
  policy: {
    uploadAllowanceMs: 1000,
    leaseMs: 1000,
    recoveryDelayMs: 1000,
    latePutGuardMs: 1000,
    failureRetentionMs: 1000,
    removedRetentionMs: 0,
  },
  errors: {
    notFound: () => new Error("not found"),
    tooManyFiles: () => new Error("too many"),
    fileTooLarge: () => new Error("too large"),
    busy: () => new Error("busy"),
  },
  validate: () => ({ destinationName: "a.pdf", mimeType: "application/pdf" }),
  scopeKey: () => "scope-1",
  requireTarget: () => Promise.resolve("target"),
  findTarget: () => Promise.resolve("target"),
  findDeliveredIds,
  afterDelivered,
}

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  mocks.deleteObject.mockResolvedValue(undefined)
  mocks.transition.mockImplementation((input) =>
    Promise.resolve({ ...temporaryFileRow(), ...input.patch }),
  )
})

describe("reconcileTemporaryFile", () => {
  test("exactly one match is succeeded with its id; storage is cleaned and the destination told", async () => {
    findDeliveredIds.mockResolvedValue(["f-1"])
    const unknown = temporaryFileRow({ status: "outcomeUnknown", revision: 3 })

    const result = await reconcileTemporaryFile(destination, "target", unknown)

    expect(findDeliveredIds).toHaveBeenCalledWith(
      "target",
      "a-0123456789ab.pdf",
    )
    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "outcomeUnknown", revision: 3 },
      patch: expect.objectContaining({
        status: "succeeded",
        revision: 4,
        externalId: "f-1",
        deleteAfterAt: null,
      }),
    })
    expect(result.status).toBe("succeeded")
    expect(afterDelivered).toHaveBeenCalledOnce()
    expect(mocks.deleteObject).toHaveBeenCalledOnce()
  })

  test.each([
    ["no match", []],
    ["two matches", ["f-1", "f-2"]],
  ])("an abandoned processing lease with %s becomes unknown (never retention-eligible), cleans storage and tells nobody", async (_name, ids) => {
    findDeliveredIds.mockResolvedValue(ids)

    const result = await reconcileTemporaryFile(
      destination,
      "target",
      temporaryFileRow({ status: "processing", revision: 2 }),
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "processing", revision: 2 },
      patch: expect.objectContaining({
        status: "outcomeUnknown",
        revision: 3,
        leaseExpiresAt: null,
        nextActionAt: null,
      }),
    })
    expect(result.status).toBe("outcomeUnknown")
    expect(afterDelivered).not.toHaveBeenCalled()
    expect(mocks.deleteObject).toHaveBeenCalledOnce()
  })

  test("an unknown outcome with no match stays unknown and is never re-sent", async () => {
    findDeliveredIds.mockResolvedValue([])

    const result = await reconcileTemporaryFile(
      destination,
      "target",
      temporaryFileRow({ status: "outcomeUnknown" }),
    )

    expect(result.status).toBe("outcomeUnknown")
    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a reconcile that loses the compare-and-set reports the row that won", async () => {
    findDeliveredIds.mockResolvedValue(["f-1"])
    mocks.transition.mockResolvedValue(null)
    mocks.findById.mockResolvedValue(
      temporaryFileRow({ status: "succeeded", externalId: "f-1" }),
    )

    const result = await reconcileTemporaryFile(
      destination,
      "target",
      temporaryFileRow({ status: "outcomeUnknown" }),
    )

    expect(result.status).toBe("succeeded")
    expect(afterDelivered).not.toHaveBeenCalled()
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("a failing lookup leaves the row untouched, for the caller to retry", async () => {
    findDeliveredIds.mockRejectedValue(new Error("destination down"))

    await expect(
      reconcileTemporaryFile(
        destination,
        "target",
        temporaryFileRow({ status: "outcomeUnknown" }),
      ),
    ).rejects.toThrow("destination down")
    expect(mocks.transition).not.toHaveBeenCalled()
  })
})

describe("completeDeliveredTemporaryFile", () => {
  test("completes the row, cleans its storage and tells the destination", async () => {
    const result = await completeDeliveredTemporaryFile(
      destination,
      temporaryFileRow({ status: "processing" }),
      "f-1",
    )

    expect(result?.status).toBe("succeeded")
    expect(afterDelivered).toHaveBeenCalledOnce()
    expect(mocks.deleteObject).toHaveBeenCalledOnce()
  })

  test("a storage cleanup that throws does not stop the destination being told", async () => {
    mocks.deleteObject.mockRejectedValueOnce(new Error("s3 down"))
    mocks.scheduleStorageCleanup.mockRejectedValueOnce(new Error("db down"))

    const result = await completeDeliveredTemporaryFile(
      destination,
      temporaryFileRow({ status: "processing" }),
      "f-1",
    )

    expect(result?.status).toBe("succeeded")
    expect(afterDelivered).toHaveBeenCalledOnce()
  })

  test("a completion that lost to a sweep tells nobody and cleans nothing", async () => {
    mocks.transition.mockResolvedValue(null)

    expect(
      await completeDeliveredTemporaryFile(
        destination,
        temporaryFileRow({ status: "processing" }),
        "f-1",
      ),
    ).toBeNull()
    expect(afterDelivered).not.toHaveBeenCalled()
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })
})

describe("checkTemporaryFile", () => {
  test.each([
    ["awaitingUpload"],
    ["queued"],
    ["succeeded"],
    ["failed"],
    ["expired"],
  ] as const)("a %s file is not re-checked", async (status) => {
    mocks.findById.mockResolvedValue(temporaryFileRow({ status }))

    const result = await checkTemporaryFile(destination, SCOPE, "up-1")

    expect(result.status).toBe(status)
    expect(findDeliveredIds).not.toHaveBeenCalled()
  })

  test("a processing file whose lease is still valid is not re-checked", async () => {
    mocks.findById.mockResolvedValue(
      temporaryFileRow({
        status: "processing",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      }),
    )

    await checkTemporaryFile(destination, SCOPE, "up-1")

    expect(findDeliveredIds).not.toHaveBeenCalled()
  })

  test("an unknown outcome is reconciled, under the file's lock", async () => {
    mocks.findById.mockResolvedValue(
      temporaryFileRow({ status: "outcomeUnknown" }),
    )
    findDeliveredIds.mockResolvedValue(["f-1"])

    const result = await checkTemporaryFile(destination, SCOPE, "up-1")

    expect(result.status).toBe("succeeded")
    expect(redis.lockedKeys).toContain("temporary-file:file:up-1")
  })

  test("a check while another worker holds the file returns the row as it is, asking the destination nothing", async () => {
    mocks.findById.mockResolvedValue(
      temporaryFileRow({ status: "outcomeUnknown" }),
    )
    redis.lockBusy.add("temporary-file:file:up-1")

    const result = await checkTemporaryFile(destination, SCOPE, "up-1")

    expect(result.status).toBe("outcomeUnknown")
    expect(findDeliveredIds).not.toHaveBeenCalled()
    expect(mocks.transition).not.toHaveBeenCalled()
  })
})

describe("runTemporaryFileExclusive", () => {
  test("runs the work under the file's lock", async () => {
    const work = vi.fn(() => Promise.resolve())

    expect(await runTemporaryFileExclusive("up-1", work)).toBe(true)

    expect(work).toHaveBeenCalledOnce()
    expect(redis.lockedKeys).toContain("temporary-file:file:up-1")
  })

  test("is false and does not run when another worker holds the file", async () => {
    const work = vi.fn(() => Promise.resolve())
    redis.lockBusy.add("temporary-file:file:up-1")

    expect(await runTemporaryFileExclusive("up-1", work)).toBe(false)
    expect(work).not.toHaveBeenCalled()
  })

  test("the work's own failure is not mistaken for a busy lock", async () => {
    await expect(
      runTemporaryFileExclusive("up-1", () =>
        Promise.reject(new Error("destination down")),
      ),
    ).rejects.toThrow("destination down")
  })
})
