import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listStaleReplyWatches: vi.fn(),
  clearExpiredAutoTakenWatches: vi.fn(),
  inboxFind: vi.fn(),
  hasMetaReplyWatchJob: vi.fn(),
  enqueueMetaReplyWatch: vi.fn(),
  runSweepExclusive: vi.fn(),
  isBlockedWorkspace: vi.fn(),
  settleWatchFlagged: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  listStaleReplyWatches: mocks.listStaleReplyWatches,
  clearExpiredAutoTakenWatches: mocks.clearExpiredAutoTakenWatches,
  inboxService: { find: mocks.inboxFind },
  settleWatchFlagged: mocks.settleWatchFlagged,
}))
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: mocks.isBlockedWorkspace,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  hasMetaReplyWatchJob: mocks.hasMetaReplyWatchJob,
  enqueueMetaReplyWatch: mocks.enqueueMetaReplyWatch,
}))
vi.mock("../src/lib/sweep-exclusive", () => ({
  runSweepExclusive: mocks.runSweepExclusive,
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    warn: vi.fn(),
  },
}))

const { clearExpiredReplyWatchOutcomes, recoverStaleReplyWatches } =
  await import("../src/meta-business-agent/reply-watch-sweeps")

const NOW = new Date("2026-10-01T10:00:00.000Z")
const MINUTE = 60 * 1000
const BATCH = 500

const watch = (id: number, overrides: Record<string, unknown> = {}) => ({
  contactInboxId: String(id),
  inboxId: "inbox-1",
  contactId: `contact-${id}`,
  generation: 2,
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  // Runs the body, as when the lock is free.
  mocks.runSweepExclusive.mockImplementation(
    (_key: string, _timeout: number, fn: () => Promise<void>) => fn(),
  )
  mocks.listStaleReplyWatches.mockResolvedValue([])
  mocks.clearExpiredAutoTakenWatches.mockResolvedValue(0)
  mocks.inboxFind.mockResolvedValue({ workspaceId: "ws-1" })
  mocks.hasMetaReplyWatchJob.mockResolvedValue(false)
  mocks.enqueueMetaReplyWatch.mockResolvedValue(undefined)
  mocks.isBlockedWorkspace.mockResolvedValue(false)
  mocks.settleWatchFlagged.mockResolvedValue(true)
})

describe("recoverStaleReplyWatches", () => {
  test("runs under its own lock, and reads watches armed more than 6 minutes ago", async () => {
    await recoverStaleReplyWatches(NOW)

    expect(mocks.runSweepExclusive).toHaveBeenCalledWith(
      "schedule:recover-reply-watches",
      expect.any(Number),
      expect.any(Function),
    )
    expect(mocks.listStaleReplyWatches).toHaveBeenCalledExactlyOnceWith({
      armedBefore: new Date(NOW.getTime() - 6 * MINUTE),
      afterId: undefined,
      limit: BATCH,
    })
  })

  test("a pending watch with no job is queued again, to run now, WITHOUT a replay payload", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([watch(7)])

    await recoverStaleReplyWatches(NOW)

    expect(mocks.hasMetaReplyWatchJob).toHaveBeenCalledWith("7", 2)
    expect(mocks.inboxFind).toHaveBeenCalledWith({ where: { id: "inbox-1" } })
    expect(mocks.enqueueMetaReplyWatch).toHaveBeenCalledExactlyOnceWith(
      {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInboxId: "7",
        contactId: "contact-7",
        generation: 2,
      },
      { delayMs: 0 },
    )
    expect(mocks.enqueueMetaReplyWatch.mock.calls[0][0]).not.toHaveProperty(
      "replay",
    )
  })

  test("a watch of a blocked workspace is settled flagged, not queued again", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([watch(7)])
    mocks.isBlockedWorkspace.mockResolvedValue(true)

    await recoverStaleReplyWatches(NOW)

    expect(mocks.settleWatchFlagged).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "7",
      generation: 2,
    })
    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
  })

  test("a watch whose job exists in any state is left alone (idempotent: two runs queue one job)", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([watch(7)])
    mocks.hasMetaReplyWatchJob.mockResolvedValue(true)

    await recoverStaleReplyWatches(NOW)
    await recoverStaleReplyWatches(NOW)

    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
  })

  test("the workspace of an inbox is looked up once per run, however many watches it has", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([
      watch(1),
      watch(2),
      watch(3),
    ])

    await recoverStaleReplyWatches(NOW)

    expect(mocks.inboxFind).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueMetaReplyWatch).toHaveBeenCalledTimes(3)
  })

  test("a watch whose inbox is gone is skipped", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([watch(1)])
    mocks.inboxFind.mockResolvedValue(undefined)

    await recoverStaleReplyWatches(NOW)

    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
  })

  test("a failure on one watch is logged and the run goes on", async () => {
    mocks.listStaleReplyWatches.mockResolvedValue([watch(1), watch(2)])
    mocks.enqueueMetaReplyWatch
      .mockRejectedValueOnce(new Error("redis down"))
      .mockResolvedValueOnce(undefined)

    await expect(recoverStaleReplyWatches(NOW)).resolves.toBeUndefined()

    expect(mocks.loggerError).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueMetaReplyWatch).toHaveBeenCalledTimes(2)
  })

  test("reads bounded pages by keyset (the last id of a full page), and stops at a short one", async () => {
    const fullPage = Array.from({ length: BATCH }, (_, index) =>
      watch(index + 1),
    )
    mocks.hasMetaReplyWatchJob.mockResolvedValue(true)
    mocks.listStaleReplyWatches
      .mockResolvedValueOnce(fullPage)
      .mockResolvedValueOnce([watch(900)])

    await recoverStaleReplyWatches(NOW)

    expect(mocks.listStaleReplyWatches).toHaveBeenCalledTimes(2)
    expect(mocks.listStaleReplyWatches.mock.calls[1][0]).toMatchObject({
      afterId: String(BATCH),
    })
  })

  test("never reads more than its page budget in one run", async () => {
    const fullPage = Array.from({ length: BATCH }, (_, index) =>
      watch(index + 1),
    )
    mocks.hasMetaReplyWatchJob.mockResolvedValue(true)
    mocks.listStaleReplyWatches.mockResolvedValue(fullPage)

    await recoverStaleReplyWatches(NOW)

    expect(mocks.listStaleReplyWatches).toHaveBeenCalledTimes(20)
  })
})

describe("clearExpiredReplyWatchOutcomes", () => {
  test("runs under its own lock and clears a bounded batch of old autoTaken outcomes", async () => {
    mocks.clearExpiredAutoTakenWatches.mockResolvedValue(3)

    await clearExpiredReplyWatchOutcomes(NOW)

    expect(mocks.runSweepExclusive).toHaveBeenCalledWith(
      "schedule:purge-reply-watches",
      expect.any(Number),
      expect.any(Function),
    )
    expect(mocks.clearExpiredAutoTakenWatches).toHaveBeenCalledExactlyOnceWith({
      now: NOW,
      limit: BATCH,
    })
  })

  test("loops until a batch comes back short", async () => {
    mocks.clearExpiredAutoTakenWatches
      .mockResolvedValueOnce(BATCH)
      .mockResolvedValueOnce(BATCH)
      .mockResolvedValueOnce(12)

    await clearExpiredReplyWatchOutcomes(NOW)

    expect(mocks.clearExpiredAutoTakenWatches).toHaveBeenCalledTimes(3)
  })

  test("is bounded: a table that always answers a full batch stops at the batch limit", async () => {
    mocks.clearExpiredAutoTakenWatches.mockResolvedValue(BATCH)

    await clearExpiredReplyWatchOutcomes(NOW)

    expect(mocks.clearExpiredAutoTakenWatches).toHaveBeenCalledTimes(200)
  })
})
