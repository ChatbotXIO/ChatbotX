import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  TARGET,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"

const mocks = vi.hoisted(() => ({
  arm: vi.fn(),
  clear: vi.fn(),
  settle: vi.fn(),
  recordReply: vi.fn(),
  clearExpiredAutoTaken: vi.fn(),
  countByOutcome: vi.fn(),
  listByOutcome: vi.fn(),
  listStalePending: vi.fn(),
  findModelByIdForWorkspace: vi.fn(),
  readAudienceNow: vi.fn(),
  requireTarget: vi.fn(),
  readReplyMonitoring: vi.fn(),
  readStandbyDeliveryMonitoring: vi.fn(),
  loadTestEligibility: vi.fn(),
  loadTestEligibilityOrThrow: vi.fn(),
  resolveAutoTake: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    findModelByIdForWorkspace: mocks.findModelByIdForWorkspace,
  },
  contactInboxAiReplyWatchRepository: {
    arm: mocks.arm,
    clear: mocks.clear,
    settle: mocks.settle,
    recordReply: mocks.recordReply,
    clearExpiredAutoTaken: mocks.clearExpiredAutoTaken,
    countByOutcome: mocks.countByOutcome,
    listByOutcome: mocks.listByOutcome,
    listStalePending: mocks.listStalePending,
  },
}))
vi.mock("../src/meta-business-agent/service", () => ({
  metaBusinessAgentService: { readAudienceNow: mocks.readAudienceNow },
}))
vi.mock("../src/meta-business-agent/runtime", () => ({
  requireTarget: mocks.requireTarget,
}))
vi.mock("../src/meta-business-agent/reply-monitoring", () => ({
  readReplyMonitoring: mocks.readReplyMonitoring,
  readStandbyDeliveryMonitoring: mocks.readStandbyDeliveryMonitoring,
}))
vi.mock("../src/meta-business-agent/test-eligibility", () => ({
  loadTestEligibility: mocks.loadTestEligibility,
  loadTestEligibilityOrThrow: mocks.loadTestEligibilityOrThrow,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/meta-business-agent/auto-take", () => ({
  resolveAutoTake: mocks.resolveAutoTake,
}))

const watch = await import("../src/meta-business-agent/reply-watch")
const flow = await import("../src/meta-business-agent/reply-watch-flow")
const noReply = await import("../src/meta-business-agent/no-reply-seen")

const NOW = new Date("2026-12-01T12:00:00.000Z")
const MIN = 60_000
const DAY = 86_400_000
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs)

const row = (overrides: Partial<ContactInboxModel> = {}): ContactInboxModel =>
  ({
    id: "ci-1",
    contactId: "c-1",
    inboxId: INBOX_ID,
    sourceId: "84901234567",
    sourceUserId: null,
    sourceUsername: null,
    aiReplyWatchOutcome: null,
    aiReplyWatchSince: null,
    aiReplyWatchGeneration: null,
    aiReplyWatchMessageId: null,
    threadControlState: "standby",
    threadControlUpdatedAt: at(-10 * MIN),
    threadOwnerRole: null,
    threadOwnerRoleSource: null,
    threadOwnerRoleObservedAt: null,
    lastIncomingMessageAt: NOW,
    ...overrides,
  }) as ContactInboxModel

const request = {
  workspaceId: WORKSPACE_ID,
  inboxId: INBOX_ID,
  gateway: createFakeGateway(),
}
const ports = {
  refreshRoutingRoles: vi.fn(),
  queueRoutingRefresh: vi.fn(),
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readAudienceNow.mockResolvedValue("testNumbersOnly")
  mocks.readReplyMonitoring.mockResolvedValue("available")
  mocks.readStandbyDeliveryMonitoring.mockResolvedValue("available")
  mocks.loadTestEligibility.mockResolvedValue("excluded")
  mocks.loadTestEligibilityOrThrow.mockResolvedValue("excluded")
})

describe("evaluateLocalArming", () => {
  const SINCE = new Date("2026-12-01T10:00:00.000Z")
  const later = (ms: number) => new Date(SINCE.getTime() + ms)

  test("a pending watch is decided on the row alone", () => {
    expect(
      watch.evaluateLocalArming({
        outcome: "pending",
        since: SINCE,
        messageAt: later(1),
      }),
    ).toBe("alreadyWatching")
  })

  test("a message at or before the last answer was answered already; a later one is not decided locally", () => {
    expect(
      watch.evaluateLocalArming({
        outcome: null,
        since: SINCE,
        messageAt: SINCE,
      }),
    ).toBe("answeredAlready")
    expect(
      watch.evaluateLocalArming({
        outcome: null,
        since: SINCE,
        messageAt: later(1),
      }),
    ).toBeNull()
  })

  test("a message inside a settled watch's window is the same burst", () => {
    expect(
      watch.evaluateLocalArming({
        outcome: "autoTaken",
        since: SINCE,
        messageAt: later(1),
      }),
    ).toBe("sameBurst")
  })
})

describe("isQualifyingReply", () => {
  test.each([
    ["a service echo with a timestamp", "service", NOW, true],
    ["a template echo", "template", NOW, false],
    ["a service echo with no timestamp", "service", null, false],
    [
      "a service echo with an invalid timestamp",
      "service",
      new Date("nope"),
      false,
    ],
  ] as const)("%s: %s", (_name, echoKind, providerTimestamp, expected) => {
    expect(watch.isQualifyingReply({ echoKind, providerTimestamp })).toBe(
      expected,
    )
  })
})

describe("evaluateReplyWatchArming", () => {
  const facts = (
    overrides: Partial<
      Parameters<typeof watch.evaluateReplyWatchArming>[0]
    > = {},
  ) => ({
    audience: "testNumbersOnly" as const,
    eligibility: "excluded" as const,
    monitoring: "available" as const,
    outcome: null,
    since: null,
    messageAt: NOW,
    ...overrides,
  })

  test("an excluded customer on a test-only number with monitoring arms", () => {
    expect(watch.evaluateReplyWatchArming(facts())).toBe("arm")
  })

  test("a pending watch is never re-armed", () => {
    expect(watch.evaluateReplyWatchArming(facts({ outcome: "pending" }))).toBe(
      "alreadyWatching",
    )
  })

  test.each([
    ["everyone", { audience: "everyone" as const }],
    ["not live", { audience: null }],
  ])("a number answering %s never arms", (_name, override) => {
    expect(watch.evaluateReplyWatchArming(facts(override))).toBe("notTestOnly")
  })

  test("without reply monitoring it never arms", () => {
    expect(
      watch.evaluateReplyWatchArming(facts({ monitoring: "unavailable" })),
    ).toBe("monitoringUnavailable")
  })

  test.each([
    "eligible",
    "unknown",
  ] as const)("a %s customer never arms", (eligibility) => {
    expect(watch.evaluateReplyWatchArming(facts({ eligibility }))).toBe(
      "notExcluded",
    )
  })

  test.each([
    "autoTaken",
    "flagged",
  ] as const)("a new burst after an earlier %s outcome re-arms", (outcome) => {
    expect(
      watch.evaluateReplyWatchArming(
        facts({ outcome, since: at(-6 * MIN), messageAt: NOW }),
      ),
    ).toBe("arm")
  })

  test("a message at or before the reply that cleared the watch (a duplicate delivery) is answered already", () => {
    expect(
      watch.evaluateReplyWatchArming(
        facts({ outcome: null, since: at(MIN), messageAt: NOW }),
      ),
    ).toBe("answeredAlready")
    expect(
      watch.evaluateReplyWatchArming(
        facts({ outcome: null, since: NOW, messageAt: NOW }),
      ),
    ).toBe("answeredAlready")
  })

  test("a message after the reply that cleared the watch arms, with no 5 minute window", () => {
    expect(
      watch.evaluateReplyWatchArming(
        facts({ outcome: null, since: at(-MIN), messageAt: NOW }),
      ),
    ).toBe("arm")
  })

  test("a message still inside the window of the last watch is the same burst", () => {
    expect(
      watch.evaluateReplyWatchArming(
        facts({ outcome: "flagged", since: at(-4 * MIN), messageAt: NOW }),
      ),
    ).toBe("sameBurst")
  })
})

describe("armReplyWatch", () => {
  const base = {
    workspaceId: WORKSPACE_ID,
    messageId: "m-1",
    messageAt: NOW,
    audience: "testNumbersOnly" as const,
    eligibility: "excluded" as const,
    monitoring: "available" as const,
  }

  test("arms with a CAS on the generation that was read and reports the new generation", async () => {
    mocks.arm.mockResolvedValue({ aiReplyWatchGeneration: 4 })
    await expect(
      watch.armReplyWatch({
        ...base,
        contactInbox: row({
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchSince: at(-DAY),
          aiReplyWatchGeneration: 3,
        }),
      }),
    ).resolves.toEqual({
      verdict: "arm",
      generation: 4,
      previousReplyAt: at(-DAY),
    })
    expect(mocks.arm).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 3,
      since: NOW,
      messageId: "m-1",
    })
  })

  test("a row that never had a watch arms from generation null", async () => {
    mocks.arm.mockResolvedValue({ aiReplyWatchGeneration: 1 })
    await watch.armReplyWatch({ ...base, contactInbox: row() })
    expect(mocks.arm).toHaveBeenCalledWith(
      expect.objectContaining({ expectedGeneration: null }),
    )
  })

  test("a concurrent arm wins: the loser reports lostRace and enqueues nothing", async () => {
    mocks.arm.mockResolvedValue(null)
    await expect(
      watch.armReplyWatch({ ...base, contactInbox: row() }),
    ).resolves.toEqual({
      verdict: "lostRace",
      generation: null,
      previousReplyAt: null,
    })
  })

  test("a verdict other than arm never touches the row", async () => {
    await expect(
      watch.armReplyWatch({
        ...base,
        eligibility: "unknown",
        contactInbox: row(),
      }),
    ).resolves.toEqual({
      verdict: "notExcluded",
      generation: null,
      previousReplyAt: null,
    })
    expect(mocks.arm).not.toHaveBeenCalled()
  })
})

describe("clearing and settling", () => {
  test("a qualifying reply is one atomic repository write, with no read of the outcome first", async () => {
    mocks.recordReply.mockResolvedValue({ id: "ci-1" })
    await watch.clearWatchOnReply({
      workspaceId: WORKSPACE_ID,
      contactInboxId: "ci-1",
      reply: { echoKind: "service", providerTimestamp: NOW },
    })
    expect(mocks.recordReply).toHaveBeenCalledExactlyOnceWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      repliedAt: NOW,
    })
    expect(mocks.clear).not.toHaveBeenCalled()
  })

  test.each([
    ["a template", { echoKind: "template", providerTimestamp: NOW }],
    [
      "an echo with no timestamp",
      { echoKind: "service", providerTimestamp: null },
    ],
  ] as const)("%s never reaches the database", async (_name, reply) => {
    await watch.clearWatchOnReply({
      workspaceId: WORKSPACE_ID,
      contactInboxId: "ci-1",
      reply,
    })
    expect(mocks.recordReply).not.toHaveBeenCalled()
  })

  test("a handover to us or a human take clears pending and flagged regardless of time", async () => {
    mocks.clear.mockResolvedValue({ id: "ci-1" })
    await expect(
      watch.clearWatchOnOwnershipChange({
        workspaceId: WORKSPACE_ID,
        contactInboxId: "ci-1",
      }),
    ).resolves.toBe(true)
    expect(mocks.clear).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      fromOutcomes: ["pending", "flagged"],
    })
  })

  test("the job's own clear is pinned to its generation and to pending", async () => {
    mocks.clear.mockResolvedValue(null)
    await expect(
      watch.clearWatchForGeneration({
        workspaceId: WORKSPACE_ID,
        contactInboxId: "ci-1",
        generation: 2,
      }),
    ).resolves.toBe(false)
    expect(mocks.clear).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      fromOutcomes: ["pending"],
      expectedGeneration: 2,
    })
  })

  test.each([
    ["autoTaken", watch.settleWatchAutoTaken],
    ["flagged", watch.settleWatchFlagged],
  ] as const)("settling %s is a CAS on the job's generation; a stale generation changes nothing", async (outcome, settle) => {
    mocks.settle
      .mockResolvedValueOnce({ id: "ci-1" })
      .mockResolvedValueOnce(null)
    const input = {
      workspaceId: WORKSPACE_ID,
      contactInboxId: "ci-1",
      generation: 5,
    }
    await expect(settle(input)).resolves.toBe(true)
    await expect(settle(input)).resolves.toBe(false)
    expect(mocks.settle).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 5,
      outcome,
    })
  })

  test("retention clears autoTaken watches that started more than 7 days ago, in bounded batches", async () => {
    mocks.clearExpiredAutoTaken.mockResolvedValue(3)
    await expect(
      watch.clearExpiredAutoTakenWatches({ now: NOW, limit: 500 }),
    ).resolves.toBe(3)
    expect(mocks.clearExpiredAutoTaken).toHaveBeenCalledWith({
      startedBefore: at(-7 * DAY),
      limit: 500,
    })
  })
})

const PORTS = { queueRoutingRefresh: vi.fn() }

describe("armReplyWatchForStandbyMessage", () => {
  const arm = (
    contactInbox: ContactInboxModel,
    audience: "testNumbersOnly" | "everyone" | "unknown" = "testNumbersOnly",
  ) =>
    flow.armReplyWatchForStandbyMessage(request, {
      contactInbox,
      audience,
      messageId: "m-1",
      messageAt: NOW,
      ports: PORTS,
      now: NOW,
    })

  beforeEach(() => {
    mocks.arm.mockResolvedValue({ aiReplyWatchGeneration: 1 })
    mocks.requireTarget.mockResolvedValue(TARGET)
  })

  test("arms and returns the generation for the job id", async () => {
    await expect(arm(row())).resolves.toEqual({
      verdict: "arm",
      generation: 1,
      previousReplyAt: null,
    })
  })

  test("a pending watch costs no read at all", async () => {
    await expect(arm(row({ aiReplyWatchOutcome: "pending" }))).resolves.toEqual(
      {
        verdict: "alreadyWatching",
        generation: null,
        previousReplyAt: null,
      },
    )
    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
    expect(mocks.loadTestEligibility).not.toHaveBeenCalled()
  })

  test("a message inside a settled watch's window costs no read either", async () => {
    await expect(
      arm(
        row({
          aiReplyWatchOutcome: "flagged",
          aiReplyWatchSince: at(-MIN),
          aiReplyWatchGeneration: 2,
        }),
      ),
    ).resolves.toMatchObject({ verdict: "sameBurst" })
    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
  })

  test("a number that is not test-only never reads the test list", async () => {
    await expect(arm(row(), "everyone")).resolves.toMatchObject({
      verdict: "notTestOnly",
    })
    expect(mocks.requireTarget).not.toHaveBeenCalled()
    expect(mocks.loadTestEligibility).not.toHaveBeenCalled()
    expect(mocks.readStandbyDeliveryMonitoring).not.toHaveBeenCalled()
  })

  test("an unreadable audience never arms", async () => {
    await expect(arm(row(), "unknown")).resolves.toMatchObject({
      verdict: "notTestOnly",
    })
  })

  test("the audience is the caller's: never read again, and the number is looked up once for both reads", async () => {
    await arm(row())

    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
    expect(mocks.requireTarget).toHaveBeenCalledTimes(1)
    expect(mocks.readStandbyDeliveryMonitoring).toHaveBeenCalledWith(
      request,
      PORTS,
      NOW,
      TARGET,
    )
    expect(mocks.loadTestEligibility).toHaveBeenCalledWith(
      request,
      expect.objectContaining({ id: "ci-1" }),
      TARGET,
    )
  })

  test("arms through the standby delivery's own proof, never the stored snapshot read", async () => {
    await arm(row())
    expect(mocks.readStandbyDeliveryMonitoring).toHaveBeenCalledWith(
      request,
      PORTS,
      NOW,
      TARGET,
    )
    expect(mocks.readReplyMonitoring).not.toHaveBeenCalled()
  })

  test("without monitoring the test list is not read", async () => {
    mocks.readStandbyDeliveryMonitoring.mockResolvedValue("unavailable")
    await expect(arm(row())).resolves.toMatchObject({
      verdict: "monitoringUnavailable",
    })
    expect(mocks.loadTestEligibility).not.toHaveBeenCalled()
  })

  test.each([
    "eligible",
    "unknown",
  ] as const)("a %s customer does not arm", async (eligibility) => {
    mocks.loadTestEligibility.mockResolvedValue(eligibility)
    await expect(arm(row())).resolves.toMatchObject({ verdict: "notExcluded" })
    expect(mocks.arm).not.toHaveBeenCalled()
  })
})

describe("runReplyWatchJob", () => {
  const pendingRow = (overrides: Partial<ContactInboxModel> = {}) =>
    row({
      aiReplyWatchOutcome: "pending",
      aiReplyWatchGeneration: 2,
      aiReplyWatchSince: at(-5 * MIN),
      aiReplyWatchMessageId: "m-1",
      ...overrides,
    })
  const run = (generation = 2) =>
    flow.runReplyWatchJob(request, ports, {
      contactInboxId: "ci-1",
      generation,
      now: NOW,
    })

  beforeEach(() => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(pendingRow())
    mocks.clear.mockResolvedValue({ id: "ci-1" })
    mocks.settle.mockResolvedValue({ id: "ci-1" })
    mocks.resolveAutoTake.mockResolvedValue({
      take: true,
      reason: "noEvidence",
      isFlagged: false,
    })
  })

  test.each([
    ["a missing row", null],
    ["a stale generation", pendingRow({ aiReplyWatchGeneration: 3 })],
    [
      "a watch already settled for another generation",
      pendingRow({
        aiReplyWatchOutcome: "autoTaken",
        aiReplyWatchGeneration: 1,
      }),
    ],
    ["a watch already cleared", pendingRow({ aiReplyWatchOutcome: null })],
  ])("%s is stale: nothing is read or written", async (_name, found) => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(found)
    await expect(run()).resolves.toMatchObject({ action: "stale" })
    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a watch of this generation already settled autoTaken (the attempt died before queuing the replay) returns a replay action and writes nothing", async () => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(
      pendingRow({ aiReplyWatchOutcome: "autoTaken" }),
    )
    await expect(run()).resolves.toMatchObject({
      action: "replay",
    })
    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test.each([
    [
      "the thread is already ours",
      { threadControlState: "owned" as const },
      "threadOwned",
    ],
  ])("%s: the watch is cleared", async (_name, override, reason) => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(pendingRow(override))
    await expect(run()).resolves.toMatchObject({ action: "cleared", reason })
    expect(mocks.clear).toHaveBeenCalledWith(
      expect.objectContaining({
        fromOutcomes: ["pending"],
        expectedGeneration: 2,
      }),
    )
  })

  test.each([
    "everyone",
    "off",
  ] as const)("the number now answers %s: cleared", async (audience) => {
    mocks.readAudienceNow.mockResolvedValue(audience)
    await expect(run()).resolves.toMatchObject({
      action: "cleared",
      reason: "notTestOnly",
    })
  })

  test("an audience that cannot be read retries the job instead of clearing it", async () => {
    mocks.readAudienceNow.mockResolvedValue("unknown")
    await expect(run()).rejects.toThrow("retrying")
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a test list that cannot be read retries the job: it is not 'no longer eligible'", async () => {
    mocks.loadTestEligibilityOrThrow.mockRejectedValue(new Error("Meta down"))
    await expect(run()).rejects.toThrow("Meta down")
    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test.each([
    ["the audience", () => mocks.readAudienceNow.mockResolvedValue("unknown")],
    [
      "the test list",
      () =>
        mocks.loadTestEligibilityOrThrow.mockRejectedValue(
          new Error("Meta down"),
        ),
    ],
  ])("on the last attempt an unreadable %s settles the watch flagged, so it never stays pending", async (_name, fail) => {
    fail()
    await expect(
      flow.runReplyWatchJob(request, ports, {
        contactInboxId: "ci-1",
        generation: 2,
        isFinalAttempt: true,
        now: NOW,
      }),
    ).resolves.toMatchObject({ action: "flagged", reason: "readFailed" })
    expect(mocks.settle).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 2,
      outcome: "flagged",
    })
  })

  test("the job judges monitoring against when the watch was armed", async () => {
    await run()
    expect(mocks.readReplyMonitoring).toHaveBeenCalledWith(
      request,
      NOW,
      at(-5 * MIN),
    )
  })

  test("monitoring lost: cleared", async () => {
    mocks.readReplyMonitoring.mockResolvedValue("unavailable")
    await expect(run()).resolves.toMatchObject({
      action: "cleared",
      reason: "monitoringUnavailable",
    })
  })

  test.each([
    "eligible",
    "unknown",
  ] as const)("a customer now %s (a tester was added, or the list changed): cleared", async (eligibility) => {
    mocks.loadTestEligibilityOrThrow.mockResolvedValue(eligibility)
    await expect(run()).resolves.toMatchObject({
      action: "cleared",
      reason: "notExcluded",
    })
    expect(mocks.resolveAutoTake).not.toHaveBeenCalled()
  })

  test("no qualifying reply and a take is allowed: take, with the message to replay and the version taken", async () => {
    await expect(run()).resolves.toEqual({
      action: "take",
      reason: "noEvidence",
      threadControlUpdatedAt: at(-10 * MIN),
    })
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("the owner-evidence rule gets the row's last evidence and the customer's latest message", async () => {
    mocks.findModelByIdForWorkspace.mockResolvedValue(
      pendingRow({
        threadOwnerRole: "ai_agent",
        threadOwnerRoleSource: "ourAction",
        threadOwnerRoleObservedAt: at(-MIN),
      }),
    )
    await run()
    expect(mocks.resolveAutoTake).toHaveBeenCalledWith({
      request,
      ports,
      evidence: { role: "ai_agent", source: "ourAction", observedAt: at(-MIN) },
      customerMessageAt: NOW,
      now: NOW,
    })
  })

  test.each([
    [
      "a clear other owner",
      { take: false, reason: "otherOwner", isFlagged: false },
    ],
    [
      "no escalation or a stale snapshot",
      { take: false, reason: "noTakeRole", isFlagged: true },
    ],
  ])("%s: the watch is flagged, not taken", async (_name, resolution) => {
    mocks.resolveAutoTake.mockResolvedValue(resolution)
    await expect(run()).resolves.toEqual({
      action: "flagged",
      reason: resolution.reason,
      threadControlUpdatedAt: null,
    })
    expect(mocks.settle).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 2,
      outcome: "flagged",
    })
  })
})

describe("settleWatchAutoTaken between a take and its replay", () => {
  const scope = {
    workspaceId: WORKSPACE_ID,
    contactInboxId: "ci-1",
    generation: 2,
  }

  test("the watch still pending at this generation: settled autoTaken, replay allowed", async () => {
    mocks.settle.mockResolvedValue({ id: "ci-1" })
    await expect(watch.settleWatchAutoTaken(scope)).resolves.toBe(true)
    expect(mocks.settle).toHaveBeenCalledWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 2,
      outcome: "autoTaken",
    })
  })

  test("a delayed qualifying echo cleared the watch between the job's read and the take: no replay", async () => {
    // The job read pending/gen 2 and decided to take.
    mocks.findModelByIdForWorkspace.mockResolvedValue(
      row({
        aiReplyWatchOutcome: "pending",
        aiReplyWatchGeneration: 2,
        aiReplyWatchSince: at(-5 * MIN),
        aiReplyWatchMessageId: "m-1",
      }),
    )
    mocks.resolveAutoTake.mockResolvedValue({
      take: true,
      reason: "noEvidence",
      isFlagged: false,
    })
    const job = await flow.runReplyWatchJob(request, ports, {
      contactInboxId: "ci-1",
      generation: 2,
      now: NOW,
    })
    expect(job.action).toBe("take")
    // ...the echo lands: clear (gen 3), so the settle CAS of generation 2 loses.
    mocks.clear.mockResolvedValue({ id: "ci-1" })
    await watch.clearWatchOnReply({
      workspaceId: WORKSPACE_ID,
      contactInboxId: "ci-1",
      reply: { echoKind: "service", providerTimestamp: NOW },
    })
    mocks.settle.mockResolvedValue(null)
    await expect(watch.settleWatchAutoTaken(scope)).resolves.toBe(false)
  })

  test("two workers racing the same take: only one settle wins, so only one replays", async () => {
    mocks.settle
      .mockResolvedValueOnce({ id: "ci-1" })
      .mockResolvedValueOnce(null)
    const results = await Promise.all([
      watch.settleWatchAutoTaken(scope),
      watch.settleWatchAutoTaken(scope),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })
})

describe("getNoReplySeen", () => {
  test("counts per outcome with a 7 day autoTaken window, and the monitoring state", async () => {
    mocks.countByOutcome.mockResolvedValue({
      pending: 2,
      autoTaken: 5,
      flagged: 1,
    })
    mocks.readReplyMonitoring.mockResolvedValue("unavailable")
    await expect(
      noReply.getNoReplySeen(
        { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID },
        NOW,
      ),
    ).resolves.toEqual({
      pending: 2,
      autoTaken7d: 5,
      flagged: 1,
      monitoring: "unavailable",
    })
    expect(mocks.countByOutcome).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      autoTakenSince: at(-7 * DAY),
    })
  })
})

describe("listNoReplyChats", () => {
  const rows = (count: number, outcome = "flagged" as const) =>
    Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      inboxId: INBOX_ID,
      contactId: `c-${index + 1}`,
      aiReplyWatchSince: NOW,
      aiReplyWatchMessageId: null,
      aiReplyWatchGeneration: 1,
      aiReplyWatchOutcome: outcome,
    }))
  const list = (input: Parameters<typeof noReply.listNoReplyChats>[1] = {}) =>
    noReply.listNoReplyChats(
      { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID },
      { now: NOW, ...input },
    )

  test("reads one more row than the page to know whether there is a next page", async () => {
    mocks.listByOutcome.mockResolvedValue(rows(3))
    const page = await list({ limit: 2 })
    expect(page.items.map((item) => item.contactInboxId)).toEqual(["1", "2"])
    expect(page.nextCursor).toBe("2")
    expect(mocks.listByOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3, autoTakenSince: at(-7 * DAY) }),
    )
  })

  test("the last page has no cursor", async () => {
    mocks.listByOutcome.mockResolvedValue(rows(2))
    await expect(list({ limit: 2 })).resolves.toMatchObject({
      nextCursor: null,
    })
  })

  test("pages with the cursor and filters by one outcome", async () => {
    mocks.listByOutcome.mockResolvedValue([])
    await list({ cursor: "42", outcome: "pending" })
    expect(mocks.listByOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ afterId: "42", outcomes: ["pending"] }),
    )
  })

  test("without a filter it lists all three outcomes", async () => {
    mocks.listByOutcome.mockResolvedValue([])
    await list()
    expect(mocks.listByOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        outcomes: ["pending", "autoTaken", "flagged"],
      }),
    )
  })

  test.each([
    [0, 1],
    [-5, 1],
    [10_000, 100],
  ])("a limit of %s is bounded to %s", async (limit, bounded) => {
    mocks.listByOutcome.mockResolvedValue([])
    await list({ limit })
    expect(mocks.listByOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ limit: bounded + 1 }),
    )
  })

  test("a cursor that is not an id is a validation error and reads nothing", async () => {
    await expect(list({ cursor: "1; drop table" })).rejects.toMatchObject({
      code: "validation",
    })
    expect(mocks.listByOutcome).not.toHaveBeenCalled()
  })
})

describe("flagThreadForPerson (an automatic take that evidence allows is blocked by ChatbotX's own routing state)", () => {
  const flagInput = (overrides: Partial<ContactInboxModel> = {}) => ({
    workspaceId: WORKSPACE_ID,
    contactInboxId: "ci-1",
    contactInbox: row(overrides),
    messageId: "msg-1",
    messageAt: NOW,
  })

  test("arms from no watch and settles it flagged for the generation it armed, so the panel counts it", async () => {
    mocks.arm.mockResolvedValue(row({ aiReplyWatchGeneration: 1 }))
    mocks.settle.mockResolvedValue(row())

    await expect(watch.flagThreadForPerson(flagInput())).resolves.toBe(true)

    expect(mocks.arm).toHaveBeenCalledExactlyOnceWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: null,
      since: NOW,
      messageId: "msg-1",
    })
    expect(mocks.settle).toHaveBeenCalledExactlyOnceWith({
      id: "ci-1",
      workspaceId: WORKSPACE_ID,
      expectedGeneration: 1,
      outcome: "flagged",
    })
  })

  test("a thread that finished an earlier burst (autoTaken) is flagged for the new one", async () => {
    mocks.arm.mockResolvedValue(row({ aiReplyWatchGeneration: 5 }))
    mocks.settle.mockResolvedValue(row())

    await watch.flagThreadForPerson(
      flagInput({
        aiReplyWatchOutcome: "autoTaken",
        aiReplyWatchGeneration: 4,
      }),
    )

    expect(mocks.arm).toHaveBeenCalledWith(
      expect.objectContaining({ expectedGeneration: 4 }),
    )
  })

  test.each([
    ["a pending watch is left to its own job", "pending"],
    [
      "an already flagged thread says so already (no churn per message)",
      "flagged",
    ],
  ] as const)("%s", async (_label, outcome) => {
    await expect(
      watch.flagThreadForPerson(flagInput({ aiReplyWatchOutcome: outcome })),
    ).resolves.toBe(false)

    expect(mocks.arm).not.toHaveBeenCalled()
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a lost arm race flags nothing", async () => {
    mocks.arm.mockResolvedValue(null)

    await expect(watch.flagThreadForPerson(flagInput())).resolves.toBe(false)

    expect(mocks.settle).not.toHaveBeenCalled()
  })

  test("a settle that lost (cleared meanwhile) reports it did not flag", async () => {
    mocks.arm.mockResolvedValue(row({ aiReplyWatchGeneration: 1 }))
    mocks.settle.mockResolvedValue(null)

    await expect(watch.flagThreadForPerson(flagInput())).resolves.toBe(false)
  })
})

describe("listStaleReplyWatches (the recovery sweep's page)", () => {
  test("maps the stale pending rows, reading by keyset", async () => {
    mocks.listStalePending.mockResolvedValue([
      {
        id: "ci-1",
        inboxId: INBOX_ID,
        contactId: "c-1",
        aiReplyWatchGeneration: 3,
      },
      {
        id: "ci-2",
        inboxId: INBOX_ID,
        contactId: "c-2",
        aiReplyWatchGeneration: null,
      },
    ])
    const input = { armedBefore: at(-6 * MIN), afterId: "ci-0", limit: 500 }

    await expect(watch.listStaleReplyWatches(input)).resolves.toEqual([
      {
        contactInboxId: "ci-1",
        inboxId: INBOX_ID,
        contactId: "c-1",
        generation: 3,
      },
      {
        contactInboxId: "ci-2",
        inboxId: INBOX_ID,
        contactId: "c-2",
        generation: 0,
      },
    ])
    expect(mocks.listStalePending).toHaveBeenCalledExactlyOnceWith(input)
  })
})
