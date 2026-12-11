import {
  type ThreadControlEvent,
  type ThreadControlRole,
  threadControlRoles,
} from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  applyThreadControlTransition: vi.fn(),
  promoteStandbyToOwnerDelivery: vi.fn(),
  findModelByIdForWorkspace: vi.fn(),
  touchThreadControlSeen: vi.fn(),
  createOrUpdate: vi.fn(),
  clearInferredOwnerLabels: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { bulkUpdateTracking: vi.fn() },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    applyThreadControlTransition: mocks.applyThreadControlTransition,
    promoteStandbyToOwnerDelivery: mocks.promoteStandbyToOwnerDelivery,
    findModelByIdForWorkspace: mocks.findModelByIdForWorkspace,
  },
  contactInboxAiReplyWatchRepository: {
    clearInferredOwnerLabels: mocks.clearInferredOwnerLabels,
  },
  inboxRepository: { touchThreadControlSeen: mocks.touchThreadControlSeen },
  createMessageRepository: vi.fn().mockResolvedValue({
    createOrUpdate: mocks.createOrUpdate,
  }),
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  bloomFilter: { addMany: vi.fn().mockResolvedValue([]) },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { threadControlAction: "threadControlAction" },
  enqueueIntegrationJob: vi.fn(),
  PURGE_WORKSPACES_INTERVAL_MINUTES: 30,
}))
vi.mock("../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn(),
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.loggerWarn, error: vi.fn(), info: vi.fn() },
}))

const evidence = await import("../src/thread-control/owner-evidence")
const recovery = await import("../src/thread-control/thread-recovery")
const { threadControlService } = await import("../src/thread-control/service")

const NOW = new Date("2026-12-01T12:00:00.000Z")
const HOUR = 3_600_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)

describe("defaultOwnerRoleProvenance", () => {
  test.each([
    ["controlTaken", "metaEvent"],
    ["controlPassed", "metaEvent"],
    ["taken", "ourAction"],
    ["passed", "ourAction"],
    ["released", "ourAction"],
  ] as const)("%s with a named role is %s, stamped with the event time", (event, source) => {
    expect(
      evidence.defaultOwnerRoleProvenance(event, "escalation", NOW),
    ).toEqual({ source, observedAt: NOW })
  })

  test.each([
    "inboundReceived",
    "standbyReceived",
    "serviceSent",
    "serviceRejected",
  ] as const)("%s stores no provenance (nothing established the role)", (event) => {
    expect(
      evidence.defaultOwnerRoleProvenance(event, "ai_agent", NOW),
    ).toBeNull()
  })

  test("a transition that names no role stores none, so no label outlives its role", () => {
    expect(evidence.defaultOwnerRoleProvenance("taken", null, NOW)).toBeNull()
  })
})

describe("ownerEvidenceOf", () => {
  test("a role with its source and time is the evidence", () => {
    expect(
      evidence.ownerEvidenceOf({
        threadOwnerRole: "customer_service",
        threadOwnerRoleSource: "metaEvent",
        threadOwnerRoleObservedAt: ago(HOUR),
        threadControlUpdatedAt: ago(HOUR),
      }),
    ).toEqual({
      role: "customer_service",
      source: "metaEvent",
      observedAt: ago(HOUR),
    })
  })

  test("an ai_agent label without a source stays unknown (it could have been inferred)", () => {
    expect(
      evidence.ownerEvidenceOf({
        threadOwnerRole: "ai_agent",
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
        threadControlUpdatedAt: ago(HOUR),
      }),
    ).toEqual({ role: null, source: null, observedAt: null })
  })

  test("a non-AI role from before provenance was a Meta event, observed when the thread version was written", () => {
    expect(
      evidence.ownerEvidenceOf({
        threadOwnerRole: "customer_service",
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
        threadControlUpdatedAt: ago(HOUR),
      }),
    ).toEqual({
      role: "customer_service",
      source: "metaEvent",
      observedAt: ago(HOUR),
    })
  })

  test("a non-AI role without a source and without a version time stays unknown", () => {
    expect(
      evidence.ownerEvidenceOf({
        threadOwnerRole: "customer_service",
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
        threadControlUpdatedAt: null,
      }),
    ).toEqual({ role: null, source: null, observedAt: null })
  })

  test("a role Meta added later is unknown, never a guess", () => {
    expect(
      evidence.ownerEvidenceOf({
        threadOwnerRole: "brand_new_role" as ThreadControlRole,
        threadOwnerRoleSource: "metaEvent",
        threadOwnerRoleObservedAt: ago(HOUR),
        threadControlUpdatedAt: ago(HOUR),
      }).role,
    ).toBeNull()
  })
})

describe("resolveTakeBackDecision", () => {
  const decide = (
    role: ThreadControlRole | null,
    options: {
      source?: "metaEvent" | "ourAction" | "inferredLiveEveryone"
      ageMs?: number
      ownRoles?: string[]
    } = {},
  ) =>
    evidence.resolveTakeBackDecision({
      evidence: {
        role,
        source: role ? (options.source ?? "metaEvent") : null,
        observedAt: role ? ago(options.ageMs ?? HOUR) : null,
      },
      customerMessageAt: NOW,
      ownRoles: options.ownRoles ?? ["calls", "escalation"],
    })

  test("no evidence: unclear, take", () => {
    expect(decide(null)).toEqual({ take: true, reason: "noEvidence" })
  })

  test.each([
    "metaEvent",
    "ourAction",
    "inferredLiveEveryone",
  ] as const)("the AI agent named by a %s: take", (source) => {
    expect(decide("ai_agent", { source })).toEqual({
      take: true,
      reason: "aiAgentOwner",
    })
  })

  test.each(
    threadControlRoles.options.filter(
      (role) => role !== "ai_agent" && role !== "escalation",
    ),
  )("a clear other owner (%s) within 24 h: do not take", (role) => {
    expect(decide(role)).toEqual({ take: false, reason: "otherOwner" })
  })

  test("our own pass to a non-AI role is a clear other owner too", () => {
    expect(decide("utility", { source: "ourAction" }).take).toBe(false)
  })

  test("a role ChatbotX holds is ours, not another owner: take", () => {
    expect(decide("escalation", { ownRoles: ["calls", "escalation"] })).toEqual(
      { take: true, reason: "ownRoleOwner" },
    )
  })

  test("another owner older than 24 h is no evidence: take", () => {
    expect(decide("marketing", { ageMs: 25 * HOUR })).toEqual({
      take: true,
      reason: "staleEvidence",
    })
  })

  test("exactly 24 h old still counts", () => {
    expect(decide("marketing", { ageMs: 24 * HOUR }).take).toBe(false)
  })

  test("evidence newer than the customer's message counts", () => {
    expect(
      evidence.resolveTakeBackDecision({
        evidence: { role: "utility", source: "metaEvent", observedAt: NOW },
        customerMessageAt: ago(HOUR),
        ownRoles: [],
      }).take,
    ).toBe(false)
  })
})

describe("buildThreadRecovery and resolveThreadRecovery", () => {
  test("stores the reason and the version taken as an ISO string, null for a never observed thread", () => {
    expect(evidence.buildThreadRecovery("agentOff", ago(HOUR))).toEqual({
      recoveryReason: "agentOff",
      takenThreadControlUpdatedAt: ago(HOUR).toISOString(),
    })
    expect(evidence.buildThreadRecovery("testOnlyNoReply", null)).toEqual({
      recoveryReason: "testOnlyNoReply",
      takenThreadControlUpdatedAt: null,
    })
  })

  test("a retry of the same take keeps what the first attempt stored", () => {
    const stored = {
      recoveryReason: "agentOff" as const,
      takenThreadControlUpdatedAt: ago(2 * HOUR).toISOString(),
    }
    expect(
      evidence.resolveThreadRecovery({
        contactInbox: {
          threadControlLastEvent: "taken",
          threadRecovery: stored,
          threadControlUpdatedAt: ago(HOUR),
        } as ContactInboxModel,
        recoveryReason: "agentOff",
      }),
    ).toBe(stored)
  })

  test("no reason means no recovery is stored", () => {
    expect(
      evidence.resolveThreadRecovery({
        contactInbox: {} as ContactInboxModel,
        recoveryReason: undefined,
      }),
    ).toBeNull()
  })
})

describe("canReplayAfterAutoTake", () => {
  const taken = {
    state: "owned",
    lastEvent: "taken",
    recovery: {
      recoveryReason: "agentOff",
      takenThreadControlUpdatedAt: "2026-12-01T10:00:00.000Z",
    },
  } as const

  test("owned and taken by us with a recovery reason replays, whatever the previous owner was", () => {
    expect(recovery.canReplayAfterAutoTake(taken)).toBe(true)
  })

  test.each([
    ["no thread", null],
    ["not owned any more (control_taken)", { ...taken, state: "standby" }],
    [
      "owned through a handover to us",
      { ...taken, lastEvent: "controlPassed" },
    ],
    ["a human's take (no recovery)", { ...taken, recovery: null }],
  ] as const)("%s never replays", (_name, state) => {
    expect(
      recovery.canReplayAfterAutoTake(
        state as Parameters<typeof recovery.canReplayAfterAutoTake>[0],
      ),
    ).toBe(false)
  })

  test("a job pinned to another thread version never replays", () => {
    expect(
      recovery.canReplayAfterAutoTake(taken, "2026-12-01T09:00:00.000Z"),
    ).toBe(false)
    expect(
      recovery.canReplayAfterAutoTake(taken, "2026-12-01T10:00:00.000Z"),
    ).toBe(true)
  })
})

describe("clearInferredOwnerLabels", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("clears in id-ordered batches until one comes back short, advancing the keyset cursor", async () => {
    const full = Array.from(
      { length: recovery.CLEAR_INFERRED_LABELS_BATCH_SIZE },
      (_, index) => String(100 + index),
    )
    mocks.clearInferredOwnerLabels
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce(["900", "7000000000000000001"])

    await expect(
      recovery.clearInferredOwnerLabels({
        workspaceId: "ws-1",
        inboxId: "in-1",
      }),
    ).resolves.toBe(recovery.CLEAR_INFERRED_LABELS_BATCH_SIZE + 2)

    expect(mocks.clearInferredOwnerLabels).toHaveBeenNthCalledWith(1, {
      workspaceId: "ws-1",
      inboxId: "in-1",
      afterId: undefined,
      limit: recovery.CLEAR_INFERRED_LABELS_BATCH_SIZE,
    })
    expect(mocks.clearInferredOwnerLabels).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        afterId: String(100 + recovery.CLEAR_INFERRED_LABELS_BATCH_SIZE - 1),
      }),
    )
  })

  test("an inbox with nothing inferred costs one statement", async () => {
    mocks.clearInferredOwnerLabels.mockResolvedValue([])
    await expect(
      recovery.clearInferredOwnerLabels({
        workspaceId: "ws-1",
        inboxId: "in-1",
      }),
    ).resolves.toBe(0)
    expect(mocks.clearInferredOwnerLabels).toHaveBeenCalledTimes(1)
  })

  test("stops at the batch limit with a warning instead of looping forever", async () => {
    const full = Array.from(
      { length: recovery.CLEAR_INFERRED_LABELS_BATCH_SIZE },
      (_, index) => String(index + 1),
    )
    mocks.clearInferredOwnerLabels.mockResolvedValue(full)
    await recovery.clearInferredOwnerLabels({
      workspaceId: "ws-1",
      inboxId: "in-1",
    })
    expect(mocks.clearInferredOwnerLabels).toHaveBeenCalledTimes(
      recovery.CLEAR_INFERRED_LABELS_MAX_BATCHES,
    )
    expect(mocks.loggerWarn).toHaveBeenCalledTimes(1)
  })
})

const contactInbox = (overrides: Partial<ContactInboxModel> = {}) =>
  ({
    id: "ci-1",
    contactId: "contact-1",
    inboxId: "inbox-1",
    channel: "whatsapp",
    threadControlState: null,
    threadOwnerRole: null,
    threadControlUpdatedAt: null,
    threadControlLastEvent: null,
    lastIncomingMessageAt: null,
    ...overrides,
  }) as ContactInboxModel

const appliedRow = (event: ThreadControlEvent) => ({
  id: "ci-1",
  threadControlState: "standby",
  threadOwnerRole: null,
  threadControlUpdatedAt: NOW,
  threadControlLastEvent: event,
})

describe("provenance and recovery through threadControlService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createOrUpdate.mockImplementation((input: { id: string }) =>
      Promise.resolve({ message: { ...input }, isNew: true }),
    )
    mocks.touchThreadControlSeen.mockResolvedValue(true)
  })

  test("an automatic take stores the recovery with the version it took and a neutral divider", async () => {
    const before = ago(HOUR)
    mocks.applyThreadControlTransition.mockResolvedValue(appliedRow("taken"))

    await threadControlService.recordEvent({
      workspaceId: "ws-1",
      inbox: { id: "inbox-1", threadControlSeenAt: NOW },
      contactInbox: contactInbox({
        threadControlState: "standby",
        threadControlUpdatedAt: before,
      }),
      conversationId: "conv-1",
      event: "taken",
      ownerRole: null,
      recoveryReason: "testOnlyNoReply",
      occurredAt: NOW,
    })

    expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        recovery: {
          recoveryReason: "testOnlyNoReply",
          takenThreadControlUpdatedAt: before.toISOString(),
        },
        ownerRoleProvenance: null,
      }),
    )
    expect(mocks.createOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Bot took over this chat",
        contentAttributes: expect.objectContaining({
          event: "taken",
          recoveryReason: "testOnlyNoReply",
        }),
      }),
    )
  })

  test("an ordinary take stores no recovery and keeps the stock divider", async () => {
    mocks.applyThreadControlTransition.mockResolvedValue(appliedRow("taken"))
    await threadControlService.recordEvent({
      workspaceId: "ws-1",
      inbox: { id: "inbox-1", threadControlSeenAt: NOW },
      contactInbox: contactInbox({ threadControlState: "standby" }),
      conversationId: "conv-1",
      event: "taken",
      ownerRole: null,
      occurredAt: NOW,
    })
    expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
      expect.objectContaining({ recovery: null }),
    )
    expect(mocks.createOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: "This app took over this conversation" }),
    )
  })

  test("an explicit null provenance wins over the event's default", async () => {
    mocks.applyThreadControlTransition.mockResolvedValue(
      appliedRow("controlTaken"),
    )
    await threadControlService.recordEvent({
      workspaceId: "ws-1",
      inbox: { id: "inbox-1", threadControlSeenAt: NOW },
      contactInbox: contactInbox(),
      conversationId: "conv-1",
      event: "controlTaken",
      ownerRole: "utility",
      ownerRoleProvenance: null,
      occurredAt: NOW,
    })
    expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
      expect.objectContaining({ ownerRoleProvenance: null }),
    )
  })

  describe("standby deliveries", () => {
    const deliver = (input: {
      ownerRole?: ThreadControlRole | null
      resolved?: ThreadControlRole | null
      stored?: Partial<ContactInboxModel>
    }) => {
      mocks.applyThreadControlTransition.mockResolvedValue(
        appliedRow("standbyReceived"),
      )
      return threadControlService.recordInboundDelivery({
        workspaceId: "ws-1",
        inbox: { id: "inbox-1", threadControlSeenAt: NOW },
        contactInbox: contactInbox(input.stored),
        conversationId: "conv-1",
        delivery: "standby",
        ownerRole: input.ownerRole ?? null,
        resolveUnnamedStandbyOwner: () =>
          Promise.resolve(input.resolved ?? null),
        occurredAt: NOW,
        now: NOW,
      })
    }

    test("a role the delivery names is observed (metaEvent), never inherited", async () => {
      await deliver({ ownerRole: "ai_agent" })
      expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          inheritStandbyOwner: false,
          ownerRoleProvenance: { source: "metaEvent", observedAt: NOW },
        }),
      )
    })

    test("a role the resolver answered is inferred while live for everyone", async () => {
      await deliver({ resolved: "ai_agent" })
      expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerRole: "ai_agent",
          ownerRoleProvenance: {
            source: "inferredLiveEveryone",
            observedAt: NOW,
          },
        }),
      )
    })

    test("a resolver that answers null (test-only, off, unreadable) leaves the thread unlabelled", async () => {
      await deliver({ resolved: null })
      expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerRole: null,
          ownerRoleProvenance: null,
        }),
      )
    })

    test("a standby thread that already has a role and names no new owner writes nothing", async () => {
      await deliver({
        stored: {
          threadControlState: "standby",
          threadOwnerRole: "ai_agent",
          threadOwnerRoleSource: "metaEvent",
          threadOwnerRoleObservedAt: ago(HOUR),
          threadControlUpdatedAt: ago(HOUR),
          threadControlLastEvent: "standbyReceived",
          lastIncomingMessageAt: ago(HOUR),
        },
        ownerRole: null,
      })
      // A standby thread with a known role and no named owner writes nothing new.
      expect(mocks.applyThreadControlTransition).not.toHaveBeenCalled()
    })

    test("an idle thread that was standby keeps its label but not its provenance when re-recorded (old evidence is no evidence of the new episode)", async () => {
      await deliver({
        stored: {
          threadControlState: "standby",
          threadOwnerRole: "customer_service",
          threadOwnerRoleSource: "ourAction",
          threadOwnerRoleObservedAt: ago(2 * HOUR),
          threadControlUpdatedAt: ago(30 * HOUR),
          threadControlLastEvent: "standbyReceived",
          lastIncomingMessageAt: ago(30 * HOUR),
        },
      })
      expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerRole: "customer_service",
          // Inherited from the CURRENT row by the UPDATE, never from this snapshot.
          inheritStandbyOwner: true,
          ownerRoleProvenance: null,
        }),
      )
    })

    test("an expired confirmed AI owner followed by an unnamed delivery whose lookup fails is not confirmed AI ownership of the new episode", async () => {
      await deliver({
        stored: {
          threadControlState: "standby",
          threadOwnerRole: "ai_agent",
          threadOwnerRoleSource: "metaEvent",
          threadOwnerRoleObservedAt: ago(30 * HOUR),
          threadControlUpdatedAt: ago(30 * HOUR),
          threadControlLastEvent: "standbyReceived",
          lastIncomingMessageAt: ago(30 * HOUR),
        },
      })
      expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
        expect.objectContaining({ ownerRoleProvenance: null }),
      )
    })
  })

  test("the standby-copy promotion stores no label with the owner delivery", async () => {
    mocks.promoteStandbyToOwnerDelivery.mockResolvedValue({
      ...appliedRow("inboundReceived"),
      threadControlState: "owned",
    })
    await threadControlService.recordEvent({
      workspaceId: "ws-1",
      inbox: { id: "inbox-1", threadControlSeenAt: NOW },
      contactInbox: contactInbox({ threadControlState: "standby" }),
      conversationId: "conv-1",
      event: "inboundReceived",
      ownerRole: null,
      occurredAt: NOW,
      supersedesStandbyAt: NOW,
    })
    expect(mocks.promoteStandbyToOwnerDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ ownerRoleProvenance: null }),
    )
  })

  test("requestAction passes an automatic take's reason through to the recorded event", async () => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(
      contactInbox({
        threadControlState: "standby",
        threadControlUpdatedAt: ago(HOUR),
      }),
    )
    mocks.applyThreadControlTransition.mockResolvedValue(appliedRow("taken"))
    await threadControlService.requestAction({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      conversationId: "conv-1",
      action: "take",
      recoveryReason: "agentOff",
      applyOnChannel: () => Promise.resolve({ ownerRole: null }),
    })
    expect(mocks.applyThreadControlTransition).toHaveBeenCalledWith(
      expect.objectContaining({
        recovery: expect.objectContaining({ recoveryReason: "agentOff" }),
      }),
    )
  })
})
