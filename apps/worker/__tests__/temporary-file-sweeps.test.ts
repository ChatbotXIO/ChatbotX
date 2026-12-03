import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  blockedOwner: { value: false },
  busy: { value: false },
  lockHeld: { value: false },
  ownerScope: { value: "inbox" },
  service: {
    bumpEnqueueGeneration: vi.fn(),
    cleanupStorage: vi.fn(),
    deleteCleaned: vi.fn(),
    end: vi.fn(),
    listDeletable: vi.fn(),
    listDue: vi.fn(),
    listOrphaned: vi.fn(),
    listPendingStorageCleanup: vi.fn(),
    markRemoved: vi.fn(),
    postpone: vi.fn(),
  },
  findTarget: vi.fn(),
  reconcileTemporaryFile: vi.fn(),
  enqueue: vi.fn(),
  getJobState: vi.fn(),
  runExclusive: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}))

class FakeLockError extends Error {
  readonly key: string
  constructor(key: string) {
    super("lock")
    this.key = key
  }
}

vi.mock("@chatbotx.io/business", () => ({
  temporaryFileService: mocks.service,
  temporaryFileJobId: (uploadId: string, generation: number) =>
    `temporary-file-${uploadId}-${generation}`,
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
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<void>
    }) => {
      mocks.runExclusive(key)
      if (mocks.lockHeld.value) {
        throw new FakeLockError(key)
      }
      await fn()
    },
  },
  isLockAcquisitionError: (error: unknown, key?: string) =>
    error instanceof FakeLockError && (key === undefined || error.key === key),
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueTemporaryFileDelivery: mocks.enqueue,
  getTemporaryFileDeliveryJobState: mocks.getJobState,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.error, info: mocks.info, warn: mocks.warn },
}))
vi.mock("../src/temporary-file/destinations", () => ({
  temporaryFileDestinations: {
    metaBusinessAgentKnowledge: {
      get ownerScope() {
        return mocks.ownerScope.value
      },
      policy: { recoveryDelayMs: 600_000 },
      findTarget: mocks.findTarget,
    },
  },
}))

const { recoverTemporaryFiles } = await import("../src/temporary-file/recovery")
const { purgeTemporaryFiles } = await import("../src/temporary-file/retention")

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "up-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  purpose: "metaBusinessAgentKnowledge",
  status: "queued",
  revision: 3,
  enqueueGeneration: 0,
  nextActionAt: new Date("2026-12-01T10:00:00.000Z"),
  ...overrides,
})

/** A sweep result: one short page, so the walk stops after it. */
const page = (rows: unknown[]) => ({ rows })

const BATCH = 500

beforeEach(() => {
  vi.resetAllMocks()
  mocks.blockedOwner.value = false
  mocks.busy.value = false
  mocks.lockHeld.value = false
  mocks.ownerScope.value = "inbox"
  mocks.service.postpone.mockResolvedValue(true)
  for (const list of [
    mocks.service.listOrphaned,
    mocks.service.listDue,
    mocks.service.listPendingStorageCleanup,
    mocks.service.listDeletable,
  ]) {
    list.mockResolvedValue(page([]))
  }
  mocks.service.end.mockImplementation(async (claimed, outcome) => ({
    ...claimed,
    ...outcome,
  }))
  mocks.service.bumpEnqueueGeneration.mockImplementation(async (claimed) => ({
    ...claimed,
    enqueueGeneration: claimed.enqueueGeneration + 1,
  }))
  mocks.service.cleanupStorage.mockResolvedValue(true)
  mocks.service.deleteCleaned.mockResolvedValue(true)
  mocks.findTarget.mockResolvedValue({ entityId: "phone-1" })
  mocks.reconcileTemporaryFile.mockImplementation(async (_d, _t, claimed) => ({
    ...claimed,
    status: "outcomeUnknown",
  }))
  mocks.getJobState.mockResolvedValue("live")
  mocks.enqueue.mockResolvedValue(undefined)
})

describe("recovery sweep: awaitingUpload past its allowance", () => {
  test("expires the row and deletes its object", async () => {
    mocks.service.listDue.mockResolvedValue(
      page([row({ status: "awaitingUpload" })]),
    )

    await recoverTemporaryFiles()

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
      { status: "expired" },
      expect.objectContaining({ recoveryDelayMs: 600_000 }),
    )
  })
})

describe("recovery sweep: stale queued rows, by the job's state", () => {
  beforeEach(() => {
    mocks.service.listDue.mockResolvedValue(page([row()]))
  })

  test("a missing job (the enqueue itself failed) is queued again under the next generation", async () => {
    mocks.getJobState.mockResolvedValue("missing")

    await recoverTemporaryFiles()

    expect(mocks.getJobState).toHaveBeenCalledWith("temporary-file-up-1-0")
    expect(mocks.service.bumpEnqueueGeneration).toHaveBeenCalledOnce()
    expect(mocks.enqueue).toHaveBeenCalledWith({
      jobId: "temporary-file-up-1-1",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      uploadId: "up-1",
    })
    expect(mocks.enqueue.mock.calls[0]?.[0].jobId).not.toContain(":")
  })

  test("a pass that lost the generation bump queues nothing", async () => {
    mocks.getJobState.mockResolvedValue("missing")
    mocks.service.bumpEnqueueGeneration.mockResolvedValue(null)

    await recoverTemporaryFiles()

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failed enqueue is logged, the row keeps its bumped generation for the next pass", async () => {
    mocks.getJobState.mockResolvedValue("missing")
    mocks.enqueue.mockRejectedValue(new Error("redis down"))

    await expect(recoverTemporaryFiles()).resolves.toBeUndefined()

    expect(mocks.error).toHaveBeenCalled()
  })

  test("a job that ran out of attempts fails the row as retriesExhausted and is never queued again", async () => {
    mocks.getJobState.mockResolvedValue("failed")

    await recoverTemporaryFiles()

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
      { status: "failed", errorCode: "retriesExhausted" },
      expect.anything(),
    )
    expect(mocks.service.bumpEnqueueGeneration).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test.each([
    "live",
    "completed",
  ])("a %s job is left to settle the row", async (state) => {
    mocks.getJobState.mockResolvedValue(state)

    await recoverTemporaryFiles()

    expect(mocks.service.bumpEnqueueGeneration).not.toHaveBeenCalled()
    expect(mocks.service.end).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a retry in its backoff (job delayed) and the sweep at the same time: the sweep does nothing", async () => {
    // BullMQ keeps the retry as a delayed job under the same id; the row is `queued` again.
    mocks.getJobState.mockResolvedValue("live")

    await recoverTemporaryFiles()

    expect(mocks.service.bumpEnqueueGeneration).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})

describe("recovery sweep: processing rows with an expired lease", () => {
  beforeEach(() => {
    mocks.service.listDue.mockResolvedValue(
      page([row({ status: "processing" })]),
    )
  })

  test("reconciles instead of re-sending: the earlier attempt may have reached Meta", async () => {
    await recoverTemporaryFiles()

    expect(mocks.reconcileTemporaryFile).toHaveBeenCalledWith(
      expect.objectContaining({ policy: expect.anything() }),
      { entityId: "phone-1" },
      expect.objectContaining({ id: "up-1" }),
    )
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a live attempt that overran its lease holds the upload lock: the sweep skips it", async () => {
    mocks.busy.value = true

    await recoverTemporaryFiles()

    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
  })

  test("a disconnected inbox cannot be asked: the row becomes outcomeUnknown, not failed", async () => {
    mocks.findTarget.mockResolvedValue(null)

    await recoverTemporaryFiles()

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1", status: "processing" }),
      { status: "outcomeUnknown" },
      expect.anything(),
    )
    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
  })

  test("a blocked owner's row is skipped without calling Meta", async () => {
    mocks.blockedOwner.value = true

    await recoverTemporaryFiles()

    expect(mocks.reconcileTemporaryFile).not.toHaveBeenCalled()
    expect(mocks.findTarget).not.toHaveBeenCalled()
  })

  test("a Meta list that fails leaves the row for the next sweep and does not stop the others", async () => {
    mocks.service.listDue.mockResolvedValue(
      page([
        row({ id: "up-1", status: "processing" }),
        row({ id: "up-2", status: "processing" }),
      ]),
    )
    mocks.reconcileTemporaryFile
      .mockRejectedValueOnce(new Error("meta list down"))
      .mockImplementation(async (_d, _t, claimed) => ({
        ...claimed,
        status: "succeeded",
      }))

    await recoverTemporaryFiles()

    expect(mocks.reconcileTemporaryFile).toHaveBeenCalledTimes(2)
    expect(mocks.error).toHaveBeenCalledWith(
      expect.objectContaining({ uploadId: "up-1" }),
      expect.any(String),
    )
  })
})

describe("recovery sweep: a row whose inbox is gone", () => {
  test.each([
    "awaitingUpload",
    "queued",
  ])("a %s row was never sent: it fails as targetUnavailable, without calling the destination", async (status) => {
    mocks.service.listDue.mockResolvedValue(
      page([row({ status, inboxId: null })]),
    )

    await recoverTemporaryFiles()

    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
      { status: "failed", errorCode: "targetUnavailable" },
      expect.anything(),
    )
    expect(mocks.findTarget).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a processing row may be at the destination: it becomes outcomeUnknown, never failed", async () => {
    mocks.service.listDue.mockResolvedValue(
      page([row({ status: "processing", inboxId: null })]),
    )

    await recoverTemporaryFiles()

    expect(mocks.service.end).toHaveBeenCalledOnce()
    expect(mocks.service.end).toHaveBeenCalledWith(
      expect.objectContaining({ status: "processing" }),
      { status: "outcomeUnknown" },
      expect.anything(),
    )
    expect(mocks.findTarget).not.toHaveBeenCalled()
  })

  test("a workspace-scoped purpose has no inbox to lose: its row is recovered like any other", async () => {
    mocks.ownerScope.value = "workspace"
    mocks.service.listDue.mockResolvedValue(page([row({ inboxId: null })]))
    mocks.getJobState.mockResolvedValue("missing")

    await recoverTemporaryFiles()

    expect(mocks.service.end).not.toHaveBeenCalled()
    expect(mocks.enqueue).toHaveBeenCalledWith({
      jobId: "temporary-file-up-1-1",
      workspaceId: "ws-1",
      inboxId: null,
      uploadId: "up-1",
    })
  })
})

describe("recovery sweep: rows it leaves alone", () => {
  test("every due row's next action is moved on before it is looked at, so a live job is not read again next run", async () => {
    mocks.service.listDue.mockResolvedValue(page([row()]))
    mocks.getJobState.mockResolvedValue("live")

    await recoverTemporaryFiles()

    expect(mocks.service.postpone).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
      expect.objectContaining({ recoveryDelayMs: 600_000 }),
    )
    expect(mocks.service.bumpEnqueueGeneration).not.toHaveBeenCalled()
  })

  test("a row left alone does not block the rows behind it on the next run", async () => {
    // A store that applies the repository's rules: a row is due while its
    // nextActionAt is not after `now`, and `postpone` moves it forward.
    const store = [
      row({ id: "live-1", nextActionAt: new Date(1) }),
      row({ id: "live-2", nextActionAt: new Date(2) }),
      row({ id: "later", nextActionAt: new Date(3) }),
    ]
    mocks.service.listDue.mockImplementation(async ({ now }) => ({
      rows: store.filter((entry) => entry.nextActionAt <= now),
    }))
    mocks.service.postpone.mockImplementation((claimed) => {
      const entry = store.find((candidate) => candidate.id === claimed.id)
      if (entry) {
        entry.nextActionAt = new Date(Date.now() + 600_000)
      }
      return Promise.resolve(true)
    })
    mocks.getJobState.mockImplementation(async (jobId: string) =>
      jobId.includes("later") ? "missing" : "live",
    )

    await recoverTemporaryFiles()
    expect(mocks.enqueue).toHaveBeenCalledTimes(1)
    mocks.service.listDue.mockClear()
    await recoverTemporaryFiles()

    const secondRun = mocks.service.listDue.mock.results[0]
    await expect(secondRun?.value).resolves.toEqual({ rows: [] })
  })
})

describe("sweep paging and exclusivity", () => {
  test("reads bounded pages of 500 and continues after the cursor the page returned", async () => {
    const firstPage = Array.from({ length: BATCH }, (_, index) =>
      row({ id: `up-${index}` }),
    )
    const cursor = {
      at: new Date("2026-12-01T10:00:00.000Z"),
      id: `up-${BATCH - 1}`,
    }
    mocks.service.listDue
      .mockResolvedValueOnce({ rows: firstPage, next: cursor })
      .mockResolvedValueOnce(page([row({ id: "up-last" })]))

    await recoverTemporaryFiles()

    const [first, second] = mocks.service.listDue.mock.calls
    expect(first?.[0]).toEqual({
      limit: BATCH,
      after: undefined,
      now: expect.any(Date),
    })
    expect(second?.[0]).toEqual({
      limit: BATCH,
      after: cursor,
      now: first?.[0].now,
    })
    expect(mocks.service.listDue).toHaveBeenCalledTimes(2)
  })

  test("stops reading once a page has no continuation", async () => {
    mocks.service.listDue.mockResolvedValue(page([row()]))

    await recoverTemporaryFiles()

    expect(mocks.service.listDue).toHaveBeenCalledOnce()
  })

  test("a run that finds the previous one still holding the lock is skipped", async () => {
    mocks.lockHeld.value = true

    await expect(recoverTemporaryFiles()).resolves.toBeUndefined()

    expect(mocks.service.listDue).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe("retention sweep", () => {
  test("deletes the object of finished uploads past the late-PUT guard", async () => {
    mocks.service.listPendingStorageCleanup.mockResolvedValue(
      page([
        row({ id: "up-1", status: "succeeded" }),
        row({ id: "up-2", status: "failed" }),
      ]),
    )

    await purgeTemporaryFiles()

    expect(mocks.service.cleanupStorage).toHaveBeenCalledTimes(2)
  })

  test("deletes rows whose storage is clean: unsuccessful for 30 days, or the Meta file is gone", async () => {
    mocks.service.listDeletable.mockResolvedValue(
      page([row({ id: "up-1" }), row({ id: "up-2" })]),
    )

    await purgeTemporaryFiles()

    expect(mocks.service.deleteCleaned.mock.calls).toEqual([["up-1"], ["up-2"]])
  })

  test("gives the finished files of a deleted inbox a deadline, from their purpose's policy", async () => {
    mocks.service.listOrphaned.mockResolvedValue(
      page([row({ id: "up-1", status: "succeeded", inboxId: null })]),
    )

    await purgeTemporaryFiles()

    expect(mocks.service.listOrphaned).toHaveBeenCalledWith(
      expect.objectContaining({
        purposes: ["metaBusinessAgentKnowledge"],
      }),
    )
    expect(mocks.service.markRemoved).toHaveBeenCalledWith(
      expect.objectContaining({ id: "up-1" }),
      expect.objectContaining({ recoveryDelayMs: 600_000 }),
    )
  })

  test("a workspace-scoped purpose is never looked for among orphans", async () => {
    mocks.ownerScope.value = "workspace"

    await purgeTemporaryFiles()

    expect(mocks.service.listOrphaned).toHaveBeenCalledWith(
      expect.objectContaining({ purposes: [] }),
    )
  })

  test("cleans storage before it deletes any row", async () => {
    const order: string[] = []
    mocks.service.listPendingStorageCleanup.mockResolvedValue(page([row()]))
    mocks.service.cleanupStorage.mockImplementation(() => {
      order.push("cleanup")
      return Promise.resolve(true)
    })
    mocks.service.listDeletable.mockResolvedValue(page([row()]))
    mocks.service.deleteCleaned.mockImplementation(() => {
      order.push("delete")
      return Promise.resolve(true)
    })

    await purgeTemporaryFiles()

    expect(order).toEqual(["cleanup", "delete"])
  })

  test("a failed storage delete is passed over and retried tomorrow, the sweep goes on", async () => {
    mocks.service.listPendingStorageCleanup.mockResolvedValue(
      page([row({ id: "up-1" }), row({ id: "up-2" })]),
    )
    mocks.service.cleanupStorage
      .mockRejectedValueOnce(new Error("s3 down"))
      .mockResolvedValueOnce(true)

    await purgeTemporaryFiles()

    expect(mocks.service.cleanupStorage).toHaveBeenCalledTimes(2)
  })

  test("a row whose storage is not clean is not deleted (the repository refuses)", async () => {
    mocks.service.listDeletable.mockResolvedValue(page([row()]))
    mocks.service.deleteCleaned.mockResolvedValue(false)

    await expect(purgeTemporaryFiles()).resolves.toBeUndefined()
  })

  test("is skipped while another run holds the lock", async () => {
    mocks.lockHeld.value = true

    await purgeTemporaryFiles()

    expect(mocks.service.listPendingStorageCleanup).not.toHaveBeenCalled()
  })
})
