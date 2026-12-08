import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByUncached: vi.fn(),
  resolveCurrentState: vi.fn(),
  enqueueOwnerReplay: vi.fn(),
  readPreviousReplyAt: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: { findByUncached: mocks.findByUncached },
  threadControlService: { resolveCurrentState: mocks.resolveCurrentState },
  // The real rule is unit-tested in business: owned, taken by us, recovery set.
  canReplayAfterAutoTake: (
    current: {
      state: string
      lastEvent: string | null
      recovery?: unknown
    } | null,
  ) =>
    current?.state === "owned" &&
    current.lastEvent === "taken" &&
    current.recovery != null,
}))
vi.mock("../src/integration/handlers/ai-handover-take-back", () => ({
  enqueueOwnerReplay: mocks.enqueueOwnerReplay,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  readMetaReplyWatchPreviousReplyAt: mocks.readPreviousReplyAt,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: mocks.loggerWarn },
}))

const { runMetaReplyWatchReplay } = await import(
  "../src/meta-business-agent/reply-watch-replay-job"
)

const SINCE = new Date("2026-10-01T09:00:00.000Z")
const at = (offsetMs: number) =>
  new Date(SINCE.getTime() + offsetMs).toISOString()
const replay = (n: number) => ({
  integrationType: "whatsapp",
  integrationIdentifier: "phone-1",
  messageId: `msg-${n}`,
  payload: { n },
})
const data = (n: number, messageAt = at(n * 10_000)) => ({
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  contactInboxId: "ci-1",
  messageAt,
  replay: replay(n),
})
const row = (overrides: Record<string, unknown> = {}) => ({
  id: "ci-1",
  aiReplyWatchOutcome: "autoTaken",
  aiReplyWatchSince: SINCE,
  ...overrides,
})
const ourTake = {
  state: "owned",
  lastEvent: "taken",
  recovery: { recoveryReason: "testOnlyNoReply" },
}
const NOT_FINAL = { isFinalAttempt: false }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findByUncached.mockResolvedValue(row())
  mocks.resolveCurrentState.mockResolvedValue(ourTake)
  mocks.enqueueOwnerReplay.mockResolvedValue(undefined)
})

describe("replays a later message of the burst after the watch took the thread", () => {
  test("a 3-message burst: the first rides in the watch job, the two follow-ups replay, each with its own payload and in order", async () => {
    await runMetaReplyWatchReplay(data(2), NOT_FINAL)
    await runMetaReplyWatchReplay(data(3), NOT_FINAL)

    expect(mocks.enqueueOwnerReplay.mock.calls.map((call) => call[0])).toEqual([
      replay(2),
      replay(3),
    ])
  })

  test("reads the thread bound to its inbox, and the current state workspace-scoped", async () => {
    await runMetaReplyWatchReplay(data(2), NOT_FINAL)

    expect(mocks.findByUncached).toHaveBeenCalledWith({
      where: { id: "ci-1", inboxId: "inbox-1" },
    })
    expect(mocks.resolveCurrentState).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
    })
  })
})

describe("waits for the take while the watch is pending", () => {
  beforeEach(() => {
    mocks.findByUncached.mockResolvedValue(
      row({ aiReplyWatchOutcome: "pending" }),
    )
  })

  test("throws so BullMQ retries with backoff", async () => {
    await expect(runMetaReplyWatchReplay(data(2), NOT_FINAL)).rejects.toThrow(
      "retrying",
    )

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("on the last attempt it drops the message with a warning instead of failing", async () => {
    await expect(
      runMetaReplyWatchReplay(data(2), { isFinalAttempt: true }),
    ).resolves.toBeUndefined()

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
    expect(mocks.loggerWarn).toHaveBeenCalled()
  })
})

describe("drops the message (no extra replay)", () => {
  test.each([
    [
      "a person took the thread (no recovery, watch cleared)",
      null,
      { state: "owned", lastEvent: "taken", recovery: null },
    ],
    ["a late qualifying reply cleared the watch", null, ourTake],
    ["the take was refused and the thread flagged", "flagged", ourTake],
    [
      "the thread is back on standby",
      "autoTaken",
      { state: "standby", lastEvent: "standbyReceived", recovery: null },
    ],
    [
      "the take was the agent-off one, not the watch's",
      "autoTaken",
      { ...ourTake, recovery: { recoveryReason: "agentOff" } },
    ],
    ["the thread is gone", "autoTaken", null],
  ])("%s", async (_label, outcome, current) => {
    mocks.findByUncached.mockResolvedValue(
      row({
        aiReplyWatchOutcome: outcome,
        // A cleared watch has no start: nothing covers the message.
        aiReplyWatchSince: outcome === null ? null : SINCE,
      }),
    )
    mocks.resolveCurrentState.mockResolvedValue(current)

    await expect(
      runMetaReplyWatchReplay(data(2), NOT_FINAL),
    ).resolves.toBeUndefined()

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  describe("a message delivered after the one that armed the watch, but older than it", () => {
    const earlier = data(1, at(-1000))

    test("is replayed when it came after the reply the watch armed over (M2 armed first, then M1)", async () => {
      mocks.findByUncached.mockResolvedValue(row({ aiReplyWatchGeneration: 4 }))
      mocks.readPreviousReplyAt.mockResolvedValue(at(-60_000))

      await runMetaReplyWatchReplay(earlier, NOT_FINAL)

      expect(mocks.readPreviousReplyAt).toHaveBeenCalledWith("ci-1", 4)
      expect(mocks.enqueueOwnerReplay).toHaveBeenCalledExactlyOnceWith(
        replay(1),
      )
    })

    test("is replayed when nothing earlier was ever answered (previousReplyAt null)", async () => {
      mocks.findByUncached.mockResolvedValue(row({ aiReplyWatchGeneration: 4 }))
      mocks.readPreviousReplyAt.mockResolvedValue(null)

      await runMetaReplyWatchReplay(earlier, NOT_FINAL)

      expect(mocks.enqueueOwnerReplay).toHaveBeenCalledTimes(1)
    })

    test("is dropped when an earlier reply already answered it", async () => {
      mocks.findByUncached.mockResolvedValue(row({ aiReplyWatchGeneration: 4 }))
      mocks.readPreviousReplyAt.mockResolvedValue(at(-500))

      await runMetaReplyWatchReplay(earlier, NOT_FINAL)

      expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
    })

    test("is dropped when the watermark is unknown (the key expired, or the sweep re-queued the job)", async () => {
      mocks.findByUncached.mockResolvedValue(row({ aiReplyWatchGeneration: 4 }))
      mocks.readPreviousReplyAt.mockResolvedValue(undefined)

      await runMetaReplyWatchReplay(earlier, NOT_FINAL)

      expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
    })
  })

  test("a thread that no longer exists", async () => {
    mocks.findByUncached.mockResolvedValue(undefined)

    await runMetaReplyWatchReplay(data(2), NOT_FINAL)

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })
})

test("a failed replay enqueue rethrows so the job retries (the replay id keeps it to once)", async () => {
  mocks.enqueueOwnerReplay.mockRejectedValue(new Error("redis"))

  await expect(runMetaReplyWatchReplay(data(2), NOT_FINAL)).rejects.toThrow(
    "redis",
  )
})
