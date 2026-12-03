import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  ChannelError,
  ChannelErrorCategory,
  ThreadControlTakeRefusedError,
} from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  runReplyWatchJob: vi.fn(),
  settleWatchAutoTaken: vi.fn(),
  settleWatchFlagged: vi.fn(),
  clearWatchForGeneration: vi.fn(),
  flagThreadForPerson: vi.fn(),
  isWatchStillPending: vi.fn(),
  findByUncached: vi.fn(),
  findOrCreate: vi.fn(),
  requestThreadControlAction: vi.fn(),
  enqueueOwnerReplay: vi.fn(),
  recoverFromSignal: vi.fn(),
  resolveCurrentState: vi.fn(),
  canReplayAfterAutoTake: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  runReplyWatchJob: mocks.runReplyWatchJob,
  settleWatchAutoTaken: mocks.settleWatchAutoTaken,
  settleWatchFlagged: mocks.settleWatchFlagged,
  clearWatchForGeneration: mocks.clearWatchForGeneration,
  flagThreadForPerson: mocks.flagThreadForPerson,
  isWatchStillPending: mocks.isWatchStillPending,
  contactInboxService: { findByUncached: mocks.findByUncached },
  conversationService: { findOrCreate: mocks.findOrCreate },
  threadControlService: { resolveCurrentState: mocks.resolveCurrentState },
  canReplayAfterAutoTake: mocks.canReplayAfterAutoTake,
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  requestThreadControlAction: mocks.requestThreadControlAction,
}))
// The replay queue and the failure classifier belong to the agent-off take-back.
vi.mock("../src/integration/handlers/ai-handover-take-back", async () => {
  const { ChatbotXException: Domain } = await import(
    "@chatbotx.io/business/errors"
  )
  const { ChannelError: Channel } = await import("@chatbotx.io/sdk")
  return {
    enqueueOwnerReplay: mocks.enqueueOwnerReplay,
    isPermanentThreadControlFailure: (err: unknown) =>
      (err instanceof Channel && err.isPermanent) || err instanceof Domain,
  }
})
vi.mock("../src/meta-business-agent/recovery", () => ({
  recoverFromSignal: mocks.recoverFromSignal,
}))
vi.mock("../src/meta-business-agent/routing", () => ({
  metaBusinessAgentWorkerRequest: (ref: {
    workspaceId: string
    inboxId: string
  }) => ({ workspaceId: ref.workspaceId, inboxId: ref.inboxId, gateway: "gw" }),
  routingRefreshPorts: { name: "ports" },
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
    debug: vi.fn(),
  },
}))

const { runMetaReplyWatch } = await import(
  "../src/meta-business-agent/reply-watch-job"
)

const TAKEN_AT = new Date("2026-10-01T09:00:00.000Z")
const REPLAY = {
  integrationType: "whatsapp",
  integrationIdentifier: "phone-1",
  messageId: "msg-1",
  payload: { entry: [] },
}
const data = {
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  contactInboxId: "ci-1",
  contactId: "contact-1",
  generation: 3,
  replay: REPLAY,
}
const scope = { workspaceId: "ws-1", contactInboxId: "ci-1", generation: 3 }
const LAST_ATTEMPT = { isFinalAttempt: true }
const FIRST_ATTEMPT = { isFinalAttempt: false }

const outcome = (action: string, overrides: Record<string, unknown> = {}) => ({
  action,
  reason: "aiAgentOwner",
  threadControlUpdatedAt: TAKEN_AT,
  ...overrides,
})
const takenSnapshot = {
  threadControlState: "owned",
  threadControlLastEvent: "taken",
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.runReplyWatchJob.mockResolvedValue(outcome("take"))
  mocks.findOrCreate.mockResolvedValue({ id: "conv-1" })
  mocks.requestThreadControlAction.mockResolvedValue(takenSnapshot)
  mocks.settleWatchAutoTaken.mockResolvedValue(true)
  mocks.isWatchStillPending.mockResolvedValue(true)
  mocks.settleWatchFlagged.mockResolvedValue(true)
  mocks.clearWatchForGeneration.mockResolvedValue(true)
  mocks.enqueueOwnerReplay.mockResolvedValue(undefined)
  mocks.recoverFromSignal.mockResolvedValue(undefined)
  mocks.findByUncached.mockResolvedValue({
    id: "ci-1",
    aiReplyWatchOutcome: "autoTaken",
    aiReplyWatchGeneration: 3,
  })
  mocks.flagThreadForPerson.mockResolvedValue(true)
})

describe("the job asks business what the watch needs", () => {
  test("with the worker request, the routing ports, the generation of the job id and the attempt state", async () => {
    await runMetaReplyWatch(data, LAST_ATTEMPT)

    expect(mocks.runReplyWatchJob).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: "ws-1", inboxId: "inbox-1", gateway: "gw" },
      { name: "ports" },
      { contactInboxId: "ci-1", generation: 3, isFinalAttempt: true },
    )
  })

  test.each([
    ["stale", "staleGeneration"],
    ["cleared", "notExcluded"],
    ["flagged", "noTakeRole"],
  ])("a %s outcome takes nothing, replays nothing and settles nothing more (business already did)", async (action, reason) => {
    mocks.runReplyWatchJob.mockResolvedValue(outcome(action, { reason }))

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.settleWatchAutoTaken).not.toHaveBeenCalled()
    expect(mocks.settleWatchFlagged).not.toHaveBeenCalled()
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })
})

describe("replay: a retry of a watch settled autoTaken before its replay was queued", () => {
  const replayOutcome = () =>
    mocks.runReplyWatchJob.mockResolvedValue(
      outcome("replay", { reason: "settledBeforeReplay" }),
    )
  const ourTake = {
    state: "owned",
    recovery: { recoveryReason: "testOnlyNoReply" },
  }

  test("a person took the thread before the rerun: nothing is replayed", async () => {
    replayOutcome()
    mocks.resolveCurrentState.mockResolvedValue({
      state: "owned",
      recovery: null,
    })
    mocks.canReplayAfterAutoTake.mockReturnValue(false)

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
    expect(mocks.flagThreadForPerson).not.toHaveBeenCalled()
  })

  test("queues only the idempotent replay (no take, no settle)", async () => {
    replayOutcome()
    mocks.resolveCurrentState.mockResolvedValue(ourTake)
    mocks.canReplayAfterAutoTake.mockReturnValue(true)

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.enqueueOwnerReplay).toHaveBeenCalledExactlyOnceWith(REPLAY)
    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.settleWatchAutoTaken).not.toHaveBeenCalled()
  })
})

describe("take: take, settle, then replay once", () => {
  test("takes at the version it decided on, recorded as the no-reply recovery, in the contact's conversation", async () => {
    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.findOrCreate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      sourceId: null,
    })
    expect(mocks.requestThreadControlAction).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "take",
      expectedThreadControlUpdatedAt: TAKEN_AT,
      recoveryReason: "testOnlyNoReply",
    })
  })

  test("does not take when a reply cleared the watch while the job read Meta's state", async () => {
    mocks.isWatchStillPending.mockResolvedValue(false)

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.isWatchStillPending).toHaveBeenCalledWith(scope)
    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.settleWatchAutoTaken).not.toHaveBeenCalled()
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("the watch is re-read after the conversation lookup, right before the take", async () => {
    mocks.findOrCreate.mockImplementation(() => {
      // A reply lands while the conversation is being looked up.
      mocks.isWatchStillPending.mockResolvedValue(false)
      return Promise.resolve({ id: "conv-1" })
    })

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("settles the watch BEFORE the replay is queued, and replays the first unanswered message", async () => {
    const order: string[] = []
    mocks.settleWatchAutoTaken.mockImplementation(() => {
      order.push("settle")
      return Promise.resolve(true)
    })
    mocks.enqueueOwnerReplay.mockImplementation(() => {
      order.push("replay")
      return Promise.resolve()
    })

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(order).toEqual(["settle", "replay"])
    expect(mocks.settleWatchAutoTaken).toHaveBeenCalledWith(scope)
    expect(mocks.enqueueOwnerReplay).toHaveBeenCalledExactlyOnceWith(REPLAY)
  })

  test("a qualifying reply that landed meanwhile (the settle lost): the thread was taken but nothing is replayed", async () => {
    mocks.settleWatchAutoTaken.mockResolvedValue(false)

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
    expect(mocks.settleWatchFlagged).not.toHaveBeenCalled()
  })

  test("a job with no replay payload (queued again by the sweep) takes, replays nothing and flags the thread", async () => {
    const { replay: _replay, ...withoutReplay } = data

    await runMetaReplyWatch(withoutReplay, FIRST_ATTEMPT)

    expect(mocks.requestThreadControlAction).toHaveBeenCalledTimes(1)
    expect(mocks.settleWatchAutoTaken).not.toHaveBeenCalled()
    expect(mocks.settleWatchFlagged).toHaveBeenCalledExactlyOnceWith(scope)
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("a newer event won the race (the take came back not owned): the watch is cleared for its generation, nothing is replayed", async () => {
    mocks.requestThreadControlAction.mockResolvedValue({
      threadControlState: "standby",
      threadControlLastEvent: "standbyReceived",
    })

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.clearWatchForGeneration).toHaveBeenCalledExactlyOnceWith(scope)
    expect(mocks.settleWatchAutoTaken).not.toHaveBeenCalled()
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("a replay that cannot be queued after the settle flags the thread for a person instead of losing it", async () => {
    mocks.enqueueOwnerReplay.mockRejectedValue(new Error("redis down"))

    await expect(
      runMetaReplyWatch(data, FIRST_ATTEMPT),
    ).resolves.toBeUndefined()

    expect(mocks.flagThreadForPerson).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        contactInboxId: "ci-1",
        messageId: "msg-1",
      }),
    )
    expect(mocks.loggerError).toHaveBeenCalled()
  })
})

describe("resume: a previous attempt already took the thread", () => {
  beforeEach(() => {
    mocks.runReplyWatchJob.mockResolvedValue(
      outcome("resume", { reason: "takeAlreadyDone" }),
    )
  })

  test("never takes again: it settles, then replays", async () => {
    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.settleWatchAutoTaken).toHaveBeenCalledWith(scope)
    expect(mocks.enqueueOwnerReplay).toHaveBeenCalledExactlyOnceWith(REPLAY)
  })

  test("with no replay payload it flags the thread", async () => {
    const { replay: _replay, ...withoutReplay } = data

    await runMetaReplyWatch(withoutReplay, FIRST_ATTEMPT)

    expect(mocks.settleWatchFlagged).toHaveBeenCalledExactlyOnceWith(scope)
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test("a settle that lost (cleared meanwhile) replays nothing", async () => {
    mocks.settleWatchAutoTaken.mockResolvedValue(false)

    await runMetaReplyWatch(data, FIRST_ATTEMPT)

    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })
})

describe("a take that fails", () => {
  test("Meta refusing it (2494191) records takeRefusedNoRole and flags the thread; nothing is replayed, nothing retried", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ThreadControlTakeRefusedError(
        "refused",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    )

    await expect(
      runMetaReplyWatch(data, FIRST_ATTEMPT),
    ).resolves.toBeUndefined()

    expect(mocks.recoverFromSignal).toHaveBeenCalledExactlyOnceWith(
      "takeRefusedNoRole",
      {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInboxId: "ci-1",
        conversationId: "conv-1",
      },
    )
    expect(mocks.settleWatchFlagged).toHaveBeenCalledExactlyOnceWith(scope)
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })

  test.each([
    [
      "a permanent channel error",
      new ChannelError("nope", ChannelErrorCategory.PERMISSION_DENIED),
    ],
    ["a domain rejection", new ChatbotXException("gone", "notFound", 404)],
  ])("%s flags the thread without a recovery signal and without a retry", async (_label, error) => {
    mocks.requestThreadControlAction.mockRejectedValue(error)

    await expect(
      runMetaReplyWatch(data, FIRST_ATTEMPT),
    ).resolves.toBeUndefined()

    expect(mocks.recoverFromSignal).not.toHaveBeenCalled()
    expect(mocks.settleWatchFlagged).toHaveBeenCalledWith(scope)
  })

  test("a failure a retry can fix rethrows, so BullMQ retries the job (the watch stays pending)", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChannelError("rate limited", ChannelErrorCategory.RATE_LIMITED),
    )

    await expect(runMetaReplyWatch(data, FIRST_ATTEMPT)).rejects.toThrow(
      "rate limited",
    )

    expect(mocks.settleWatchFlagged).not.toHaveBeenCalled()
  })

  test("on the FINAL attempt it flags instead of rethrowing: a failed job is kept, so nothing would ever queue the watch again", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChannelError("rate limited", ChannelErrorCategory.RATE_LIMITED),
    )

    await expect(runMetaReplyWatch(data, LAST_ATTEMPT)).resolves.toBeUndefined()

    expect(mocks.settleWatchFlagged).toHaveBeenCalledExactlyOnceWith(scope)
    expect(mocks.enqueueOwnerReplay).not.toHaveBeenCalled()
  })
})
