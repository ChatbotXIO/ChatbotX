import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  ChannelError,
  ChannelErrorCategory,
  ThreadControlTakeRefusedError,
} from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isConfiguredAndInactive: vi.fn(),
  readDisablement: vi.fn(),
  resolveCurrentState: vi.fn(),
  requestThreadControlAction: vi.fn(),
  integrationQueueAdd: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  authorizeAgentOffTake: vi.fn(),
  recoverFromSignal: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  aiHandoverSettingsService: {
    isConfiguredAndInactive: mocks.isConfiguredAndInactive,
  },
  metaBusinessAgentService: {
    readDisablement: mocks.readDisablement,
  },
  threadControlService: { resolveCurrentState: mocks.resolveCurrentState },
  // The real rule is unit-tested in business: an automatic take leaves `recovery` set.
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
vi.mock("../src/meta-business-agent/agent-off-take", () => ({
  authorizeAgentOffTake: mocks.authorizeAgentOffTake,
}))
vi.mock("../src/meta-business-agent/recovery", () => ({
  recoverFromSignal: mocks.recoverFromSignal,
}))
vi.mock("@chatbotx.io/channel-registry/thread-control", () => ({
  requestThreadControlAction: mocks.requestThreadControlAction,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    aiHandoverTakeBack: "aiHandoverTakeBack",
    incomingMessage: "incomingMessage",
  },
  integrationQueue: { add: mocks.integrationQueueAdd },
}))
const gateway = vi.hoisted(() => ({ name: "worker-gateway" }))
vi.mock("../src/lib/meta-business-agent-gateway", () => ({
  metaBusinessAgentGateway: gateway,
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

const { enqueueAiHandoverTakeBackIfDue, runAiHandoverTakeBack } = await import(
  "../src/integration/handlers/ai-handover-take-back"
)

const AI_APP_ID = "ai-app"
const APP_IDENTITY = { kind: "appId", appId: AI_APP_ID } as const
const ROLE_IDENTITY = { kind: "role" } as const
const UPDATED_AT = new Date("2026-10-01T09:00:00.000Z")
const REPLAY = { object: "page", entry: [{ messaging: [{ message: {} }] }] }

type EnqueueProps = Parameters<typeof enqueueAiHandoverTakeBackIfDue>[0]

const enqueueProps = (overrides: Partial<EnqueueProps> = {}): EnqueueProps => ({
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  integrationType: "messenger",
  integrationIdentifier: "page-1",
  ownerReplayPayload: REPLAY,
  aiAgentIdentity: APP_IDENTITY,
  standbyCopy: {
    id: "msg-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    messageType: "incoming",
  },
  ...overrides,
})

const jobData = {
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  integrationType: "messenger",
  integrationIdentifier: "page-1",
  contactInboxId: "ci-1",
  conversationId: "conv-1",
  messageId: "msg-1",
  aiAgentIdentity: APP_IDENTITY,
  // Written for one release so a pre-identity consumer still replays a burst.
  aiAgentAppId: AI_APP_ID,
  threadControlUpdatedAt: UPDATED_AT.toISOString(),
  ownerReplayPayload: REPLAY,
}

const NO_EVIDENCE = { role: null, source: null, observedAt: null }
/** The AI agent holds the thread. */
const heldByAi = {
  state: "standby",
  ownerRole: "ai_agent",
  lastEvent: "standbyReceived",
  previousOwnerAppId: null,
  previousOwnerRole: null,
  threadControlUpdatedAt: UPDATED_AT,
  recovery: null,
  ownerEvidence: NO_EVIDENCE,
}
/** This app already took the thread from the AI agent. */
const takenFromAi = {
  state: "owned",
  ownerRole: null,
  lastEvent: "taken",
  previousOwnerAppId: AI_APP_ID,
  previousOwnerRole: null,
  threadControlUpdatedAt: UPDATED_AT,
  recovery: null,
  ownerEvidence: NO_EVIDENCE,
}
/** WhatsApp: this app took the thread back on its own (`threadRecovery` set), whoever held it before. */
const takenFromAiRole = {
  ...takenFromAi,
  previousOwnerAppId: null,
  previousOwnerRole: "ai_agent",
  recovery: {
    recoveryReason: "agentOff",
    takenThreadControlUpdatedAt: UPDATED_AT.toISOString(),
  },
}
const { aiAgentAppId: _legacyAppId, ...roleJobData } = jobData
const WA_REPLAY_JOB = {
  ...roleJobData,
  integrationType: "whatsapp",
  aiAgentIdentity: ROLE_IDENTITY,
}

const replayCall = () => [
  "incomingMessage",
  {
    type: "incomingMessage",
    data: {
      integrationType: "messenger",
      integrationIdentifier: "page-1",
      payload: REPLAY,
    },
  },
  { jobId: "ai-takeback-replay-msg-1" },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isConfiguredAndInactive.mockResolvedValue(true)
  mocks.readDisablement.mockResolvedValue("disabled")
  mocks.resolveCurrentState.mockResolvedValue(heldByAi)
  mocks.requestThreadControlAction.mockResolvedValue({
    threadControlState: "owned",
    threadControlLastEvent: "taken",
  })
  mocks.integrationQueueAdd.mockResolvedValue(undefined)
  mocks.authorizeAgentOffTake.mockResolvedValue(true)
  mocks.recoverFromSignal.mockResolvedValue(undefined)
})

describe("enqueueAiHandoverTakeBackIfDue", () => {
  test("queues one take-back per message when the AI holds the thread and the automation is inactive, carrying the version it saw", async () => {
    await enqueueAiHandoverTakeBackIfDue(enqueueProps())

    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      "aiHandoverTakeBack",
      { type: "aiHandoverTakeBack", data: jobData },
      {
        jobId: "ai-takeback-msg-1",
        attempts: 5,
        backoff: { type: "exponential", delay: 10_000 },
        removeOnFail: true,
      },
    )
    expect(mocks.isConfiguredAndInactive).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("queues a replay for a later message of a burst once we took the thread from the AI (the automation is still not running)", async () => {
    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)

    await enqueueAiHandoverTakeBackIfDue(enqueueProps())

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("never replays for a thread a human took from the AI while the automation is running (the AI already answered)", async () => {
    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)
    mocks.isConfiguredAndInactive.mockResolvedValue(false)

    await enqueueAiHandoverTakeBackIfDue(enqueueProps())

    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test.each([
    ["the channel gave no replay payload", { ownerReplayPayload: undefined }],
    ["the channel has no AI identity", { aiAgentIdentity: undefined }],
    [
      "the standby copy is an outgoing message (the AI's own reply)",
      {
        standbyCopy: {
          id: "msg-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          messageType: "outgoing",
        },
      },
    ],
    [
      "the channel has no AI hand-off or Meta Business Agent",
      { integrationType: "telegram" },
    ],
  ])("queues nothing when %s", async (_label, overrides) => {
    await enqueueAiHandoverTakeBackIfDue(enqueueProps(overrides))
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a workspace that never configured the automation queues nothing", async () => {
    mocks.isConfiguredAndInactive.mockResolvedValue(false)
    await enqueueAiHandoverTakeBackIfDue(enqueueProps())
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("queues nothing for a take while the automation is running", async () => {
    mocks.isConfiguredAndInactive.mockResolvedValue(false)
    await enqueueAiHandoverTakeBackIfDue(enqueueProps())
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a Page without AI hand-over (notDisabled) never reads the thread row, on either channel", async () => {
    mocks.isConfiguredAndInactive.mockResolvedValue(false)
    mocks.readDisablement.mockResolvedValue("notDisabled")

    await enqueueAiHandoverTakeBackIfDue(enqueueProps())
    await enqueueAiHandoverTakeBackIfDue(
      enqueueProps({
        integrationType: "whatsapp",
        aiAgentIdentity: ROLE_IDENTITY,
      }),
    )

    expect(mocks.resolveCurrentState).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("an unreadable agent state defers only when a stage applies (no re-check job for any other standby message)", async () => {
    mocks.readDisablement.mockResolvedValue("unknown")
    const whatsapp = enqueueProps({
      integrationType: "whatsapp",
      aiAgentIdentity: ROLE_IDENTITY,
    })
    for (const current of [{ ...heldByAi, state: "idle" }, null]) {
      mocks.resolveCurrentState.mockResolvedValue(current)
      await enqueueAiHandoverTakeBackIfDue(whatsapp)
    }

    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  // D1: no API names a WhatsApp thread's owner, so ANY standby thread is a take
  // candidate and the owner-evidence rule decides right before the take.
  test("a WhatsApp standby thread is a candidate whatever its label says (the evidence rule decides in the job)", async () => {
    mocks.readDisablement.mockResolvedValue("unknown")
    mocks.resolveCurrentState.mockResolvedValue({
      ...heldByAi,
      ownerRole: "escalation",
    })

    await enqueueAiHandoverTakeBackIfDue(
      enqueueProps({
        integrationType: "whatsapp",
        aiAgentIdentity: ROLE_IDENTITY,
      }),
    )

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["a partner holds it", { ...heldByAi, ownerRole: "escalation" }],
    ["its owner is unknown", { ...heldByAi, ownerRole: null }],
    ["it is idle", { ...heldByAi, state: "idle" }],
    [
      "we own it from a take that was not from the AI",
      { ...takenFromAi, previousOwnerAppId: "partner-app" },
    ],
    [
      "we own it but not through a take",
      { ...takenFromAi, lastEvent: "controlPassed" },
    ],
    ["routing was never observed", null],
  ])("queues nothing when %s (never takes from or answers for another app)", async (_label, current) => {
    mocks.resolveCurrentState.mockResolvedValue(current)
    await enqueueAiHandoverTakeBackIfDue(enqueueProps())
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })
})

describe("runAiHandoverTakeBack", () => {
  test("takes the thread at the version it was queued for, then replays the message as an owner delivery", async () => {
    await runAiHandoverTakeBack(jobData)

    expect(mocks.requestThreadControlAction).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "take",
      expectedThreadControlUpdatedAt: UPDATED_AT,
    })
    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      ...replayCall(),
    )
    // The job re-checks the SAME Page's automation, not a workspace-wide one.
    expect(mocks.isConfiguredAndInactive).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("a job that carried no version expects none (null), never the current one", async () => {
    await runAiHandoverTakeBack({ ...jobData, threadControlUpdatedAt: null })
    expect(
      mocks.requestThreadControlAction.mock.calls[0][0]
        .expectedThreadControlUpdatedAt,
    ).toBeNull()
  })

  test("does nothing when the automation became active since it was queued", async () => {
    mocks.isConfiguredAndInactive.mockResolvedValue(false)
    await runAiHandoverTakeBack(jobData)
    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("does not replay when the AI handed the thread back between the read and the take (owned, but not through our take)", async () => {
    mocks.requestThreadControlAction.mockResolvedValue({
      threadControlState: "owned",
      threadControlLastEvent: "controlPassed",
    })
    await runAiHandoverTakeBack(jobData)
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("does not replay when a newer event won the race (the take came back not owned)", async () => {
    mocks.requestThreadControlAction.mockResolvedValue({
      threadControlState: "standby",
    })
    await runAiHandoverTakeBack(jobData)
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("replays only, whatever the settings are now, when we already took it from the AI (burst or retry after the take)", async () => {
    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)
    mocks.isConfiguredAndInactive.mockResolvedValue(false)

    await runAiHandoverTakeBack(jobData)

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      ...replayCall(),
    )
  })

  test.each([
    ["a partner holds it", { ...heldByAi, ownerRole: "escalation" }],
    ["it is idle", { ...heldByAi, state: "idle" }],
    [
      "a human took it, not us from the AI",
      { ...takenFromAi, previousOwnerAppId: null },
    ],
    ["the contact is gone", null],
  ])("never takes or replays when %s", async (_label, current) => {
    mocks.resolveCurrentState.mockResolvedValue(current)
    await runAiHandoverTakeBack(jobData)
    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test.each([
    [
      "Meta refuses the take",
      new ThreadControlTakeRefusedError(
        "refused",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    ],
    [
      "a permanent channel error",
      new ChannelError("nope", ChannelErrorCategory.PERMISSION_DENIED),
    ],
    ["a domain rejection", new ChatbotXException("not found", "notFound", 404)],
  ])("%s: logged, no replay, the job completes (the bot stays silent)", async (_label, error) => {
    mocks.requestThreadControlAction.mockRejectedValue(error)

    await expect(runAiHandoverTakeBack(jobData)).resolves.toBeUndefined()

    expect(mocks.loggerWarn).toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a refusal because a concurrent take of the same burst already got us the thread still replays the message", async () => {
    mocks.resolveCurrentState
      .mockResolvedValueOnce(heldByAi) // this job's own read
      .mockResolvedValueOnce(takenFromAi) // after the refusal: already ours
    mocks.requestThreadControlAction.mockRejectedValue(
      new ThreadControlTakeRefusedError(
        "already owner",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    )

    await runAiHandoverTakeBack(jobData)

    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      ...replayCall(),
    )
    expect(mocks.loggerWarn).not.toHaveBeenCalled()
  })

  test("an unclassified failure (e.g. a transport timeout) rethrows too: it is not a refusal, so the message must not be dropped", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChannelError("timed out", ChannelErrorCategory.UNKNOWN),
    )

    await expect(runAiHandoverTakeBack(jobData)).rejects.toThrow("timed out")
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a retryable channel error rethrows so the job retries, and nothing is replayed", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChannelError("rate limited", ChannelErrorCategory.RATE_LIMITED),
    )

    await expect(runAiHandoverTakeBack(jobData)).rejects.toThrow("rate limited")
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a failed replay enqueue rethrows; the retry finds the thread taken from the AI and replays even if the settings changed", async () => {
    mocks.integrationQueueAdd.mockRejectedValueOnce(new Error("redis down"))
    await expect(runAiHandoverTakeBack(jobData)).rejects.toThrow("redis down")

    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)
    mocks.isConfiguredAndInactive.mockResolvedValue(false)
    await runAiHandoverTakeBack(jobData)

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(2)
    expect(mocks.requestThreadControlAction).toHaveBeenCalledTimes(1)
  })

  test("a channel with no AI agent does nothing", async () => {
    await runAiHandoverTakeBack({ ...jobData, integrationType: "telegram" })
    expect(mocks.resolveCurrentState).not.toHaveBeenCalled()
  })

  test("an old queued job that carries aiAgentAppId still runs as an app-id identity", async () => {
    const { aiAgentIdentity: _identity, ...rest } = jobData
    const legacyJob = { ...rest, aiAgentAppId: AI_APP_ID }

    await runAiHandoverTakeBack(legacyJob)
    expect(mocks.requestThreadControlAction).toHaveBeenCalledTimes(1)

    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)
    await runAiHandoverTakeBack(legacyJob)
    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(2)

    mocks.integrationQueueAdd.mockClear()
    mocks.resolveCurrentState.mockResolvedValue({
      ...takenFromAi,
      previousOwnerAppId: "another-app",
    })
    await runAiHandoverTakeBack(legacyJob)
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })
})

describe("WhatsApp take-back (Meta Business Agent, identity by role)", () => {
  const waProps = (overrides: Partial<EnqueueProps> = {}) =>
    enqueueProps({
      integrationType: "whatsapp",
      integrationIdentifier: "phone-1",
      aiAgentIdentity: ROLE_IDENTITY,
      ...overrides,
    })

  test("queues the take-back when the agent is configured but switched off, asking Meta Business Agent through the worker gateway", async () => {
    await enqueueAiHandoverTakeBackIfDue(waProps())

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
    expect(
      mocks.integrationQueueAdd.mock.calls[0][1].data.aiAgentIdentity,
    ).toEqual(ROLE_IDENTITY)
    // A role identity has no app id to mirror for an old consumer.
    expect(mocks.integrationQueueAdd.mock.calls[0][1].data).not.toHaveProperty(
      "aiAgentAppId",
    )
    expect(mocks.readDisablement).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      gateway,
    })
    // The Messenger check is never consulted for WhatsApp.
    expect(mocks.isConfiguredAndInactive).not.toHaveBeenCalled()
  })

  test("queues nothing while the agent is on or not set up", async () => {
    mocks.readDisablement.mockResolvedValue("notDisabled")

    await enqueueAiHandoverTakeBackIfDue(waProps())

    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  describe("an agent state that cannot be read (never take on a guess, never drop the message)", () => {
    const deferred = (deferrals: number) => [
      "aiHandoverTakeBack",
      {
        type: "aiHandoverTakeBack",
        data: { ...WA_REPLAY_JOB, deferrals },
      },
      {
        jobId: `ai-takeback-msg-1-recheck-${deferrals}`,
        attempts: 5,
        backoff: { type: "exponential", delay: 10_000 },
        removeOnFail: true,
        delay: 45_000,
      },
    ]

    test("a message that arrives while the state is unreadable queues a delayed re-check (past the 30 s failure marker) instead of the take", async () => {
      mocks.readDisablement.mockResolvedValue("unknown")

      await enqueueAiHandoverTakeBackIfDue(waProps())

      const [, job, options] = deferred(1)
      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        "aiHandoverTakeBack",
        {
          type: "aiHandoverTakeBack",
          data: expect.objectContaining({
            messageId: "msg-1",
            integrationIdentifier: "phone-1",
            deferrals: 1,
          }),
        },
        options,
      )
      expect(job).toBeDefined()
      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    })

    test("the re-check takes and replays once disablement is confirmed", async () => {
      mocks.readDisablement.mockResolvedValue("unknown")
      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 1 })
      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        ...deferred(2),
      )
      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()

      mocks.integrationQueueAdd.mockClear()
      mocks.readDisablement.mockResolvedValue("disabled")
      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 2 })

      expect(mocks.requestThreadControlAction).toHaveBeenCalledTimes(1)
      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        "incomingMessage",
        expect.anything(),
        { jobId: "ai-takeback-replay-msg-1" },
      )
    })

    test("a re-check that finds the agent on again stops quietly", async () => {
      mocks.readDisablement.mockResolvedValue("notDisabled")

      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 1 })

      expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    })

    test("a deferred job on a thread already taken from the agent confirms the agent is off before it replays: agent live again means no replay", async () => {
      mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)
      mocks.readDisablement.mockResolvedValue("notDisabled")

      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 1 })

      expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    })

    test("a deferred replay whose agent state is still unreadable defers again instead of replaying, and replays once the agent is confirmed off", async () => {
      mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)
      mocks.readDisablement.mockResolvedValue("unknown")
      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 1 })
      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        ...deferred(2),
      )

      mocks.integrationQueueAdd.mockClear()
      mocks.readDisablement.mockResolvedValue("disabled")
      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 2 })

      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        "incomingMessage",
        expect.anything(),
        { jobId: "ai-takeback-replay-msg-1" },
      )
    })

    describe("a deferred job's confirmation is bound to the thread version it covered", () => {
      type JobData = Parameters<typeof runAiHandoverTakeBack>[0]
      const TAKEN_AT = new Date("2026-10-01T09:05:00.000Z")
      const HUMAN_TAKE_AT = new Date("2026-10-01T09:20:00.000Z")
      /** What BullMQ does: the saved data is what the retry receives. */
      const savingJob = () => {
        const job = {
          saved: { ...WA_REPLAY_JOB, deferrals: 1 } as JobData,
        }
        const persist = vi.fn((data: JobData) => {
          job.saved = data
          return Promise.resolve()
        })
        return { job, persist }
      }
      const replayCalls = () =>
        mocks.integrationQueueAdd.mock.calls.filter(
          ([name]) => name === "incomingMessage",
        )

      test("it took the thread and the replay enqueue fails: the retry replays once even though the agent was switched on again", async () => {
        const { job, persist } = savingJob()
        mocks.requestThreadControlAction.mockResolvedValue({
          threadControlState: "owned",
          threadControlLastEvent: "taken",
          threadControlUpdatedAt: TAKEN_AT,
        })
        mocks.integrationQueueAdd.mockRejectedValueOnce(new Error("redis down"))

        await expect(runAiHandoverTakeBack(job.saved, persist)).rejects.toThrow(
          "redis down",
        )
        expect(persist).toHaveBeenCalledWith(
          expect.objectContaining({
            confirmedThreadVersion: TAKEN_AT.toISOString(),
          }),
        )

        mocks.resolveCurrentState.mockResolvedValue({
          ...takenFromAiRole,
          threadControlUpdatedAt: TAKEN_AT,
        })
        mocks.readDisablement.mockResolvedValue("notDisabled")
        mocks.integrationQueueAdd.mockClear()
        mocks.requestThreadControlAction.mockClear()
        await runAiHandoverTakeBack(job.saved, persist)

        expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
        expect(replayCalls()).toHaveLength(1)
      })

      test("another job of the burst took the thread, this one confirms the agent is off and its replay enqueue fails: the retry still replays once", async () => {
        const { job, persist } = savingJob()
        mocks.resolveCurrentState.mockResolvedValue({
          ...takenFromAiRole,
          threadControlUpdatedAt: TAKEN_AT,
        })
        mocks.integrationQueueAdd.mockRejectedValueOnce(new Error("redis down"))

        await expect(runAiHandoverTakeBack(job.saved, persist)).rejects.toThrow(
          "redis down",
        )

        mocks.readDisablement.mockResolvedValue("notDisabled")
        mocks.integrationQueueAdd.mockClear()
        await runAiHandoverTakeBack(job.saved, persist)

        expect(replayCalls()).toHaveLength(1)
      })

      test("the take failed before ownership changed, the agent was switched on and a human took the thread: the retry does not replay", async () => {
        const { job, persist } = savingJob()
        mocks.requestThreadControlAction.mockRejectedValueOnce(
          new Error("timed out"),
        )

        await expect(runAiHandoverTakeBack(job.saved, persist)).rejects.toThrow(
          "timed out",
        )
        // Nothing was owned, so no confirmation is kept.
        expect(persist).not.toHaveBeenCalled()

        mocks.resolveCurrentState.mockResolvedValue({
          ...takenFromAiRole,
          threadControlUpdatedAt: HUMAN_TAKE_AT,
        })
        mocks.readDisablement.mockResolvedValue("notDisabled")
        await runAiHandoverTakeBack(job.saved, persist)

        expect(replayCalls()).toHaveLength(0)
      })

      test("a confirmation saved for an earlier version does not cover a later human take", async () => {
        const { job, persist } = savingJob()
        job.saved = {
          ...job.saved,
          confirmedThreadVersion: TAKEN_AT.toISOString(),
        }
        mocks.resolveCurrentState.mockResolvedValue({
          ...takenFromAiRole,
          threadControlUpdatedAt: HUMAN_TAKE_AT,
        })
        mocks.readDisablement.mockResolvedValue("notDisabled")

        await runAiHandoverTakeBack(job.saved, persist)

        expect(replayCalls()).toHaveLength(0)
      })
    })

    test("after the bounded re-checks it warns and stops: no take, no further job", async () => {
      mocks.readDisablement.mockResolvedValue("unknown")

      await runAiHandoverTakeBack({ ...WA_REPLAY_JOB, deferrals: 3 })

      expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "msg-1" }),
        expect.stringContaining("stopped"),
      )
    })
  })

  test("a burst: a later message queues a replay once we took the thread from the agent", async () => {
    mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)

    await enqueueAiHandoverTakeBackIfDue(waProps())

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  // D1: a replay needs OUR automatic take (`threadRecovery`), whoever held the
  // thread before it.
  test.each([
    ["a human agent", "human_agent"],
    ["a partner", "escalation"],
    ["nobody known", null],
  ])("replays after our automatic take whatever the previous owner was (%s)", async (_label, previousOwnerRole) => {
    mocks.resolveCurrentState.mockResolvedValue({
      ...takenFromAiRole,
      previousOwnerRole,
    })

    await enqueueAiHandoverTakeBackIfDue(waProps())
    await runAiHandoverTakeBack(WA_REPLAY_JOB)

    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(2)
  })

  test.each([
    [
      "a person took it (no automatic take is recorded)",
      { ...takenFromAiRole, recovery: null },
    ],
    [
      "it was owned through a hand-over, not a take",
      { ...takenFromAiRole, lastEvent: "controlPassed" },
    ],
    [
      "only an app id matches (a role identity ignores it)",
      { ...takenFromAi, previousOwnerRole: null },
    ],
  ])("never replays when %s", async (_label, current) => {
    mocks.resolveCurrentState.mockResolvedValue(current)

    await enqueueAiHandoverTakeBackIfDue(waProps())
    await runAiHandoverTakeBack(WA_REPLAY_JOB)

    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
  })

  test("the job takes the thread at the queued version, then replays the owner delivery", async () => {
    await runAiHandoverTakeBack(WA_REPLAY_JOB)

    expect(mocks.requestThreadControlAction).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "take",
      expectedThreadControlUpdatedAt: UPDATED_AT,
      // D1: the take is recorded as automatic, which is what lets a replay follow.
      recoveryReason: "agentOff",
    })
    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      "incomingMessage",
      {
        type: "incomingMessage",
        data: {
          integrationType: "whatsapp",
          integrationIdentifier: "page-1",
          payload: REPLAY,
        },
      },
      { jobId: "ai-takeback-replay-msg-1" },
    )
  })

  test("the job does not take when the agent was switched on again since it was queued", async () => {
    mocks.readDisablement.mockResolvedValue("notDisabled")

    await runAiHandoverTakeBack(WA_REPLAY_JOB)

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a stale version (a newer event won) takes nothing and replays nothing", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChatbotXException("stale", "conflict", 409),
    )

    await expect(runAiHandoverTakeBack(WA_REPLAY_JOB)).resolves.toBeUndefined()

    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  describe("a replay of a role-identity job re-checks the agent unless the thread version is confirmed (deferred or not)", () => {
    type JobData = Parameters<typeof runAiHandoverTakeBack>[0]
    const TAKEN_AT = new Date("2026-10-01T09:05:00.000Z")
    const HUMAN_TAKE_AT = new Date("2026-10-01T09:20:00.000Z")
    const savingJob = () => {
      const job = { saved: { ...WA_REPLAY_JOB } as JobData }
      const persist = vi.fn((data: JobData) => {
        job.saved = data
        return Promise.resolve()
      })
      return { job, persist }
    }
    const replayCalls = () =>
      mocks.integrationQueueAdd.mock.calls.filter(
        ([name]) => name === "incomingMessage",
      )

    test("(a) a normal job whose take failed, the agent switched on again and a human took the thread: the retry does not replay", async () => {
      const { job, persist } = savingJob()
      mocks.requestThreadControlAction.mockRejectedValueOnce(
        new Error("timed out"),
      )
      await expect(runAiHandoverTakeBack(job.saved, persist)).rejects.toThrow(
        "timed out",
      )
      expect(persist).not.toHaveBeenCalled()

      mocks.resolveCurrentState.mockResolvedValue({
        ...takenFromAiRole,
        threadControlUpdatedAt: HUMAN_TAKE_AT,
      })
      mocks.readDisablement.mockResolvedValue("notDisabled")
      await runAiHandoverTakeBack(job.saved, persist)

      expect(replayCalls()).toHaveLength(0)
    })

    test("(b) a normal job took the thread and the replay enqueue failed: the retry replays once even though the agent was switched on again", async () => {
      const { job, persist } = savingJob()
      mocks.requestThreadControlAction.mockResolvedValue({
        threadControlState: "owned",
        threadControlLastEvent: "taken",
        threadControlUpdatedAt: TAKEN_AT,
      })
      mocks.integrationQueueAdd.mockRejectedValueOnce(new Error("redis down"))
      await expect(runAiHandoverTakeBack(job.saved, persist)).rejects.toThrow(
        "redis down",
      )
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({
          confirmedThreadVersion: TAKEN_AT.toISOString(),
        }),
      )

      mocks.resolveCurrentState.mockResolvedValue({
        ...takenFromAiRole,
        threadControlUpdatedAt: TAKEN_AT,
      })
      mocks.readDisablement.mockResolvedValue("notDisabled")
      mocks.integrationQueueAdd.mockClear()
      mocks.requestThreadControlAction.mockClear()
      await runAiHandoverTakeBack(job.saved, persist)

      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
      expect(replayCalls()).toHaveLength(1)
    })

    test("(c) a burst sibling with the agent still off replays", async () => {
      mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)
      mocks.readDisablement.mockResolvedValue("disabled")

      await runAiHandoverTakeBack(WA_REPLAY_JOB)

      expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
      expect(replayCalls()).toHaveLength(1)
    })

    test("(d) a burst sibling with the agent switched on again stops (accepted trade-off)", async () => {
      mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)
      mocks.readDisablement.mockResolvedValue("notDisabled")

      await runAiHandoverTakeBack(WA_REPLAY_JOB)

      expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
    })

    test("(e) a burst sibling whose agent state cannot be read defers", async () => {
      mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)
      mocks.readDisablement.mockResolvedValue("unknown")

      await runAiHandoverTakeBack(WA_REPLAY_JOB)

      expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
        "aiHandoverTakeBack",
        {
          type: "aiHandoverTakeBack",
          data: { ...WA_REPLAY_JOB, deferrals: 1 },
        },
        expect.objectContaining({ delay: 45_000 }),
      )
    })
  })
})

describe("Messenger (appId identity) take-back replays are unchanged", () => {
  test("(f) a burst message and a retry after our take replay whatever the settings are now, and nothing is persisted", async () => {
    const persist = vi.fn()
    mocks.resolveCurrentState.mockResolvedValue(takenFromAi)
    mocks.isConfiguredAndInactive.mockResolvedValue(false)

    await runAiHandoverTakeBack(jobData, persist)

    expect(mocks.isConfiguredAndInactive).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).toHaveBeenCalledExactlyOnceWith(
      ...replayCall(),
    )
    expect(persist).not.toHaveBeenCalled()
  })
})

describe("D1: the agent-off take-back decides on owner evidence, not on an AI label", () => {
  const CUSTOMER_AT = new Date("2026-10-01T09:00:30.000Z")
  const evidence = {
    role: "customer_service",
    source: "metaEvent",
    observedAt: new Date("2026-10-01T08:00:00.000Z"),
  }
  const roleJob = {
    ...WA_REPLAY_JOB,
    customerMessageAt: CUSTOMER_AT.toISOString(),
  }

  test("the enqueue carries the customer's message time, for the 24 h evidence window", async () => {
    await enqueueAiHandoverTakeBackIfDue(
      enqueueProps({
        integrationType: "whatsapp",
        aiAgentIdentity: ROLE_IDENTITY,
        standbyCopy: {
          id: "msg-1",
          conversationId: "conv-1",
          contactInboxId: "ci-1",
          messageType: "incoming",
          createdAt: CUSTOMER_AT,
        },
      }),
    )

    expect(
      mocks.integrationQueueAdd.mock.calls[0][1].data.customerMessageAt,
    ).toBe(CUSTOMER_AT.toISOString())
  })

  test("the gate gets the thread's last observed owner, the message time and the ids; a take it allows is recorded as automatic", async () => {
    mocks.resolveCurrentState.mockResolvedValue({
      ...heldByAi,
      ownerEvidence: evidence,
    })

    await runAiHandoverTakeBack(roleJob)

    expect(mocks.authorizeAgentOffTake).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      contactInboxId: "ci-1",
      messageId: "msg-1",
      customerMessageAt: CUSTOMER_AT,
      evidence,
    })
    expect(mocks.requestThreadControlAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "take", recoveryReason: "agentOff" }),
    )
    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("a job queued before the message time was carried is judged against the time it runs", async () => {
    await runAiHandoverTakeBack(WA_REPLAY_JOB)

    const { customerMessageAt } = mocks.authorizeAgentOffTake.mock.calls[0][0]
    expect(customerMessageAt).toBeInstanceOf(Date)
    expect(Date.now() - customerMessageAt.getTime()).toBeLessThan(5000)
  })

  test("a clear other owner (or a routing state that cannot take) is not taken and not replayed; the job completes", async () => {
    mocks.authorizeAgentOffTake.mockResolvedValue(false)

    await expect(runAiHandoverTakeBack(roleJob)).resolves.toBeUndefined()

    expect(mocks.requestThreadControlAction).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("the gate is asked only for a take: a replay of our own automatic take never re-decides", async () => {
    mocks.resolveCurrentState.mockResolvedValue(takenFromAiRole)

    await runAiHandoverTakeBack(roleJob)

    expect(mocks.authorizeAgentOffTake).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("Meta refusing the take (2494191) records the recovery signal and replays nothing", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ThreadControlTakeRefusedError(
        "refused",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    )

    await runAiHandoverTakeBack(roleJob)

    expect(mocks.recoverFromSignal).toHaveBeenCalledExactlyOnceWith(
      "takeRefusedNoRole",
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInboxId: "ci-1",
        conversationId: "conv-1",
      }),
    )
    expect(mocks.integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("another permanent failure is not a missing take role: no recovery signal", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ChannelError("nope", ChannelErrorCategory.PERMISSION_DENIED),
    )

    await runAiHandoverTakeBack(roleJob)

    expect(mocks.recoverFromSignal).not.toHaveBeenCalled()
  })

  test("a refusal because a concurrent take of the burst already got us the thread is not a missing role", async () => {
    mocks.resolveCurrentState
      .mockResolvedValueOnce(heldByAi)
      .mockResolvedValueOnce(takenFromAiRole)
    mocks.requestThreadControlAction.mockRejectedValue(
      new ThreadControlTakeRefusedError(
        "already owner",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    )

    await runAiHandoverTakeBack(roleJob)

    expect(mocks.recoverFromSignal).not.toHaveBeenCalled()
    expect(mocks.integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("Messenger keeps its own rule: no evidence gate, no recovery signal, an ordinary take", async () => {
    mocks.requestThreadControlAction.mockRejectedValue(
      new ThreadControlTakeRefusedError(
        "refused",
        ChannelErrorCategory.PERMISSION_DENIED,
      ),
    )

    await runAiHandoverTakeBack(jobData)

    expect(mocks.authorizeAgentOffTake).not.toHaveBeenCalled()
    expect(mocks.recoverFromSignal).not.toHaveBeenCalled()
    expect(mocks.requestThreadControlAction).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "take",
      expectedThreadControlUpdatedAt: UPDATED_AT,
    })
  })
})
