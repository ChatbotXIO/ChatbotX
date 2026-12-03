import { beforeEach, describe, expect, test, vi } from "vitest"
import type { TemporaryFileIntake } from "../src/temporary-file/destination"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"
import { temporaryFileRow } from "./helpers/temporary-file"

const mocks = vi.hoisted(() => ({
  countUnfinished: vi.fn(),
  deleteObject: vi.fn(),
  findById: vi.fn(),
  getPresignedUpload: vi.fn(),
  headObject: vi.fn(),
  insertAwaiting: vi.fn(),
  lockWorkspace: vi.fn(),
  markStorageDeleted: vi.fn(),
  scheduleStorageCleanup: vi.fn(),
  transaction: vi.fn(),
  transition: vi.fn(),
}))
const redis = createRedisState()
const tx = { id: "tx" }

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  temporaryFileRepository: {
    countUnfinished: mocks.countUnfinished,
    findById: mocks.findById,
    insertAwaiting: mocks.insertAwaiting,
    markStorageDeleted: mocks.markStorageDeleted,
    scheduleStorageCleanup: mocks.scheduleStorageCleanup,
    transition: mocks.transition,
  },
  workspaceRepository: { lockWorkspaceForChildWrite: mocks.lockWorkspace },
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    deleteObject: mocks.deleteObject,
    getPresignedUpload: mocks.getPresignedUpload,
    headObject: mocks.headObject,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWorkspaceUploadSweep: vi.fn(),
}))
vi.mock("../src/workspace-lifecycle/purge-batch", () => ({
  drainStoredObjects: vi.fn(),
}))

const { completeTemporaryFile, createTemporaryFile } = await import(
  "../src/temporary-file/intake"
)

const MAX_BYTES = 100
const POLICY = {
  uploadAllowanceMs: 65 * 60_000,
  leaseMs: 15 * 60_000,
  recoveryDelayMs: 10 * 60_000,
  latePutGuardMs: 10 * 60_000,
  failureRetentionMs: 30 * 24 * 60 * 60_000,
  removedRetentionMs: 0,
}
const SCOPE = { workspaceId: "ws-1", inboxId: "inbox-1" }
const enqueue = vi.fn()

/** A fake destination: only what the generic intake reads. */
const fakeDestination = (
  overrides: Partial<TemporaryFileIntake<string>> = {},
): TemporaryFileIntake<string> => ({
  purpose: "metaBusinessAgentKnowledge",
  ownerScope: "inbox",
  maxBytes: MAX_BYTES,
  limits: { perInbox: 1, perWorkspace: 2 },
  policy: POLICY,
  errors: {
    notFound: () => new Error("not found"),
    tooManyFiles: () => new Error("too many"),
    fileTooLarge: () => new Error("too large"),
    busy: () => new Error("busy"),
  },
  validate: () => ({
    destinationName: "a-0123456789ab.pdf",
    mimeType: "application/pdf",
  }),
  scopeKey: () => "scope-1",
  requireTarget: () => Promise.resolve("target"),
  findTarget: () => Promise.resolve("target"),
  findDeliveredIds: () => Promise.resolve([]),
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  mocks.transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(tx))
  mocks.lockWorkspace.mockResolvedValue(true)
  mocks.countUnfinished.mockResolvedValue({ inbox: 0, workspace: 0 })
  mocks.getPresignedUpload.mockResolvedValue("https://s3.example/put")
  mocks.insertAwaiting.mockResolvedValue(temporaryFileRow())
  mocks.deleteObject.mockResolvedValue(undefined)
  enqueue.mockResolvedValue(undefined)
})

describe("createTemporaryFile", () => {
  test("admission and the insert run in one transaction under a per-workspace lock", async () => {
    await createTemporaryFile(
      fakeDestination(),
      SCOPE,
      { fileName: "a.pdf", sizeBytes: 10 },
      null,
    )

    expect(redis.lockedKeys).toContain("temporary-file:admission:ws-1")
    expect(mocks.insertAwaiting).toHaveBeenCalledWith(expect.anything(), tx)
    expect(mocks.countUnfinished).toHaveBeenCalledWith(
      {
        purpose: "metaBusinessAgentKnowledge",
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      },
      tx,
    )
  })

  test("a lock that cannot be taken is the destination's busy error", async () => {
    redis.lockBusy.add("temporary-file:admission:ws-1")

    await expect(
      createTemporaryFile(
        fakeDestination(),
        SCOPE,
        { fileName: "a.pdf", sizeBytes: 10 },
        null,
      ),
    ).rejects.toThrow("busy")
  })

  test.each([
    ["the inbox", { inbox: 1, workspace: 1 }],
    ["the workspace", { inbox: 0, workspace: 2 }],
  ])("%s at its limit of unfinished files is refused", async (_name, counts) => {
    mocks.countUnfinished.mockResolvedValue(counts)

    await expect(
      createTemporaryFile(
        fakeDestination(),
        SCOPE,
        { fileName: "a.pdf", sizeBytes: 10 },
        null,
      ),
    ).rejects.toThrow("too many")

    expect(mocks.insertAwaiting).not.toHaveBeenCalled()
  })

  test("a workspace being purged is refused, and nothing is inserted", async () => {
    mocks.lockWorkspace.mockResolvedValue(false)

    await expect(
      createTemporaryFile(
        fakeDestination(),
        SCOPE,
        { fileName: "a.pdf", sizeBytes: 10 },
        null,
      ),
    ).rejects.toMatchObject({ code: "workspaceDeletionStarted" })

    expect(mocks.insertAwaiting).not.toHaveBeenCalled()
    expect(mocks.countUnfinished).not.toHaveBeenCalled()
  })

  test("a file over the destination's limit, an empty one and a fractional size are refused before anything is signed", async () => {
    await expect(
      createTemporaryFile(
        fakeDestination(),
        SCOPE,
        { fileName: "a.pdf", sizeBytes: MAX_BYTES + 1 },
        null,
      ),
    ).rejects.toThrow("too large")
    for (const sizeBytes of [0, 1.5]) {
      await expect(
        createTemporaryFile(
          fakeDestination(),
          SCOPE,
          { fileName: "a.pdf", sizeBytes },
          null,
        ),
      ).rejects.toMatchObject({ field: "sizeBytes" })
    }

    expect(mocks.getPresignedUpload).not.toHaveBeenCalled()
  })
})

describe("a workspace-scoped destination", () => {
  test("stores the file under the workspace segment, with no inbox, and counts without one", async () => {
    const created = await createTemporaryFile(
      fakeDestination({ ownerScope: "workspace" }),
      { workspaceId: "ws-1" },
      { fileName: "a.pdf", sizeBytes: 10 },
      "user-1",
    )

    const inserted = mocks.insertAwaiting.mock.calls[0]?.[0]
    expect(inserted).toMatchObject({
      inboxId: null,
      workspaceId: "ws-1",
      createdByUserId: "user-1",
      storagePath: `temporary-files/ws-1/metaBusinessAgentKnowledge/workspace/${created.id}`,
    })
    expect(mocks.getPresignedUpload).toHaveBeenCalledWith(inserted.storagePath)
    expect(mocks.countUnfinished).toHaveBeenCalledWith(
      {
        purpose: "metaBusinessAgentKnowledge",
        workspaceId: "ws-1",
        inboxId: undefined,
      },
      tx,
    )
  })

  test("finds its file by workspace and id alone", async () => {
    mocks.findById.mockResolvedValue(temporaryFileRow({ status: "queued" }))

    await completeTemporaryFile(
      fakeDestination({ ownerScope: "workspace" }),
      { workspaceId: "ws-1" },
      "up-1",
      enqueue,
    )

    expect(mocks.findById).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
      inboxId: undefined,
    })
  })
})

describe("an inbox-scoped destination", () => {
  test("refuses a scope without an inbox as not found, before anything is signed", async () => {
    await expect(
      createTemporaryFile(
        fakeDestination(),
        { workspaceId: "ws-1" },
        { fileName: "a.pdf", sizeBytes: 10 },
        null,
      ),
    ).rejects.toThrow("not found")

    expect(mocks.getPresignedUpload).not.toHaveBeenCalled()
    expect(mocks.insertAwaiting).not.toHaveBeenCalled()
  })
})

describe("completeTemporaryFile", () => {
  const awaiting = temporaryFileRow({
    status: "awaitingUpload",
    revision: 0,
    sizeBytes: String(MAX_BYTES),
  })

  test("a file that is not awaiting upload is returned as it is, touching neither storage nor the queue", async () => {
    mocks.findById.mockResolvedValue(temporaryFileRow({ status: "succeeded" }))

    const result = await completeTemporaryFile(
      fakeDestination(),
      SCOPE,
      "up-1",
      enqueue,
    )

    expect(result.status).toBe("succeeded")
    expect(mocks.headObject).not.toHaveBeenCalled()
    expect(mocks.transition).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })

  test("a foreign or unknown file, or one of another purpose, is the destination's not-found", async () => {
    mocks.findById.mockResolvedValue(null)

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-9", enqueue),
    ).rejects.toThrow("not found")
  })

  test("a verified object is queued by compare-and-set with its ETag, and the job is enqueued once with the generation in its id", async () => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockResolvedValue({
      ContentLength: MAX_BYTES,
      ETag: '"e1"',
    })
    mocks.transition.mockResolvedValue(
      temporaryFileRow({ status: "queued", revision: 1 }),
    )

    const result = await completeTemporaryFile(
      fakeDestination(),
      SCOPE,
      "up-1",
      enqueue,
    )

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "awaitingUpload", revision: 0 },
      patch: {
        status: "queued",
        revision: 1,
        storageETag: '"e1"',
        verifiedAt: expect.any(Date),
        nextActionAt: expect.any(Date),
      },
    })
    expect(enqueue).toHaveBeenCalledExactlyOnceWith({
      jobId: "temporary-file-up-1-2",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      uploadId: "up-1",
    })
    expect(result.status).toBe("queued")
  })

  test("a concurrent complete that loses the compare-and-set returns the winner's row and enqueues nothing", async () => {
    mocks.findById
      .mockResolvedValueOnce(awaiting)
      .mockResolvedValueOnce(
        temporaryFileRow({ status: "queued", revision: 1 }),
      )
    mocks.headObject.mockResolvedValue({
      ContentLength: MAX_BYTES,
      ETag: '"e"',
    })
    mocks.transition.mockResolvedValue(null)

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).resolves.toMatchObject({ status: "queued" })

    expect(enqueue).not.toHaveBeenCalled()
  })

  test("a failed enqueue leaves the row queued for the recovery sweep, and the call still answers", async () => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockResolvedValue({
      ContentLength: MAX_BYTES,
      ETag: '"e"',
    })
    mocks.transition.mockResolvedValue(
      temporaryFileRow({ status: "queued", revision: 1 }),
    )
    enqueue.mockRejectedValue(new Error("redis down"))

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).resolves.toMatchObject({ status: "queued" })
    expect(mocks.transition).toHaveBeenCalledTimes(1)
  })

  test.each([
    [
      "is missing",
      Object.assign(new Error("nf"), { name: "NotFound" }),
      "objectMissing",
    ],
    [
      "is missing (404)",
      Object.assign(new Error("nf"), { $metadata: { httpStatusCode: 404 } }),
      "objectMissing",
    ],
  ])("an object that %s fails the file and deletes what it can", async (_name, error, errorCode) => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockRejectedValue(error)
    mocks.transition.mockResolvedValue(
      temporaryFileRow({ status: "failed", errorCode, revision: 1 }),
    )

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).resolves.toMatchObject({ status: "failed", errorCode })

    expect(mocks.transition).toHaveBeenCalledWith({
      from: { id: "up-1", status: "awaitingUpload", revision: 0 },
      patch: expect.objectContaining({ status: "failed", errorCode }),
    })
    expect(enqueue).not.toHaveBeenCalled()
  })

  test.each([
    [
      "over the destination's limit",
      { ContentLength: MAX_BYTES + 1, ETag: '"e"' },
      "fileTooLarge",
    ],
    [
      "not the declared size",
      { ContentLength: MAX_BYTES - 1, ETag: '"e"' },
      "sizeMismatch",
    ],
    ["without an ETag", { ContentLength: MAX_BYTES }, "objectMissing"],
  ])("an object %s fails the file and its object is deleted", async (_name, head, errorCode) => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockResolvedValue(head)
    mocks.transition.mockResolvedValue(
      temporaryFileRow({ status: "failed", errorCode, revision: 1 }),
    )

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).resolves.toMatchObject({ status: "failed", errorCode })

    expect(mocks.deleteObject).toHaveBeenCalledWith(awaiting.storagePath)
    expect(enqueue).not.toHaveBeenCalled()
  })

  test("a failing object delete after a rejection is logged only; the sweep deletes it later", async () => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockResolvedValue({ ContentLength: 5, ETag: '"e"' })
    mocks.transition.mockResolvedValue(
      temporaryFileRow({ status: "failed", errorCode: "sizeMismatch" }),
    )
    mocks.deleteObject.mockRejectedValue(new Error("s3 down"))

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).resolves.toMatchObject({ status: "failed" })
  })

  test("a storage error that is not a missing object leaves the row untouched, so the client may complete again", async () => {
    mocks.findById.mockResolvedValue(awaiting)
    mocks.headObject.mockRejectedValue(new Error("network"))

    await expect(
      completeTemporaryFile(fakeDestination(), SCOPE, "up-1", enqueue),
    ).rejects.toThrow("network")

    expect(mocks.transition).not.toHaveBeenCalled()
  })
})
