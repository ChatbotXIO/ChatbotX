import { beforeEach, describe, expect, test, vi } from "vitest"
import type { TakeCapabilityState } from "../src/meta-business-agent/adapters/types"
import { INBOX_ID, TARGET, WORKSPACE_ID } from "./helpers/meta-business-agent"

const mocks = vi.hoisted(() => ({
  findTarget: vi.fn(),
  runLocked: vi.fn(),
  readTakeCapability: vi.fn(),
  suspendAutoTake: vi.fn(),
  markRoutingSyncFailed: vi.fn(),
  recordEvent: vi.fn(),
  clearWatch: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("../src/meta-business-agent/runtime", () => ({
  findTarget: mocks.findTarget,
  runLocked: mocks.runLocked,
  META_BUSINESS_AGENT_LOCKS: {
    routingRefresh: (inboxId: string) => ({
      key: `routing-refresh:${inboxId}`,
    }),
  },
}))
vi.mock("../src/meta-business-agent/adapters", () => ({
  META_BUSINESS_AGENT_ADAPTERS: {
    whatsapp: {
      readTakeCapability: mocks.readTakeCapability,
      suspendAutoTake: mocks.suspendAutoTake,
      markRoutingSyncFailed: mocks.markRoutingSyncFailed,
    },
  },
}))
vi.mock("../src/thread-control/service", () => ({
  threadControlService: { recordEvent: mocks.recordEvent },
}))
vi.mock("../src/meta-business-agent/reply-watch", () => ({
  clearWatchOnOwnershipChange: mocks.clearWatch,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.loggerWarn, error: vi.fn(), info: vi.fn() },
}))

const autoTake = await import("../src/meta-business-agent/auto-take")
const recovery = await import("../src/meta-business-agent/recovery-signals")

const NOW = new Date("2026-12-01T12:00:00.000Z")
const HOUR = 3_600_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID }

const state = (
  overrides: Partial<TakeCapabilityState> = {},
): TakeCapabilityState => ({
  checkedAt: ago(HOUR),
  lastSyncFailedAt: null,
  canTake: true,
  heldRoles: ["calls", "escalation"],
  isStandbyGranted: true,
  suspendedAt: null,
  ...overrides,
})

const ports = () => ({
  refreshRoutingRoles: vi.fn().mockResolvedValue(undefined),
  queueRoutingRefresh: vi.fn().mockResolvedValue(undefined),
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findTarget.mockResolvedValue(TARGET)
  mocks.runLocked.mockImplementation((_lock, fn: () => Promise<unknown>) =>
    fn(),
  )
})

describe("isRoutingSnapshotFresh", () => {
  test.each([
    ["checked 1 h ago", state(), true],
    ["checked just under 6 h ago", state({ checkedAt: ago(5.9 * HOUR) }), true],
    ["checked 6 h ago", state({ checkedAt: ago(6 * HOUR) }), false],
    ["never checked", state({ checkedAt: null }), false],
    [
      "a failed check after the good one",
      state({ lastSyncFailedAt: ago(HOUR / 2) }),
      false,
    ],
    [
      "a failed check from before the good one",
      state({ lastSyncFailedAt: ago(2 * HOUR) }),
      true,
    ],
  ])("%s", (_name, snapshot, expected) => {
    expect(autoTake.isRoutingSnapshotFresh(snapshot, NOW)).toBe(expected)
  })
})

describe("needsRoutingRefresh", () => {
  test("a fresh answer needs none", () => {
    expect(autoTake.needsRoutingRefresh(state(), NOW)).toBe(false)
  })

  test("a stale answer does", () => {
    expect(
      autoTake.needsRoutingRefresh(state({ checkedAt: ago(7 * HOUR) }), NOW),
    ).toBe(true)
  })

  test("a refusal newer than the answer asks for a later answer", () => {
    expect(
      autoTake.needsRoutingRefresh(
        state({ suspendedAt: ago(HOUR / 2), canTake: false }),
        NOW,
      ),
    ).toBe(true)
  })

  test("a refusal that a newer answer already confirmed does not repeat the call", () => {
    expect(
      autoTake.needsRoutingRefresh(
        state({
          checkedAt: ago(HOUR / 2),
          suspendedAt: ago(HOUR),
          canTake: false,
        }),
        NOW,
      ),
    ).toBe(false)
  })
})

describe("evaluateAutoTakeGate", () => {
  test.each([
    ["a fresh answer with the role", state(), "allowed"],
    [
      "a fresh answer without the role",
      state({ canTake: false }),
      "noTakeRole",
    ],
    [
      "a suspension",
      state({ suspendedAt: ago(2 * HOUR), checkedAt: ago(HOUR) }),
      "suspended",
    ],
    [
      "a stale answer",
      state({ checkedAt: ago(9 * HOUR) }),
      "snapshotUnavailable",
    ],
    ["no number", null, "snapshotUnavailable"],
  ] as const)("%s is %s", (_name, snapshot, reason) => {
    const gate = autoTake.evaluateAutoTakeGate(snapshot, NOW)
    expect(gate).toEqual({ allowed: reason === "allowed", reason })
  })
})

/**
 * The routing gate, asked the way production asks it: through `resolveAutoTake`
 * with no owner evidence (so the owner-evidence rule always takes and only the
 * gate decides).
 */
const resolveGate = async (
  gateRequest: typeof request,
  gatePorts: ReturnType<typeof ports>,
  now: Date,
) => {
  const resolution = await autoTake.resolveAutoTake({
    request: gateRequest,
    ports: gatePorts,
    evidence: { role: null, source: null, observedAt: null },
    customerMessageAt: now,
    now,
  })
  return {
    allowed: resolution.take,
    reason: resolution.take ? "allowed" : resolution.reason,
  }
}

describe("the routing gate (through resolveAutoTake)", () => {
  test("a fresh answer is used as it is: no refresh, no Meta call", async () => {
    mocks.readTakeCapability.mockResolvedValue(state())
    const p = ports()
    await expect(resolveGate(request, p, NOW)).resolves.toMatchObject({
      allowed: true,
    })
    expect(p.refreshRoutingRoles).not.toHaveBeenCalled()
  })

  test("a stale answer is refreshed once and the new answer decides", async () => {
    // The decision's read, the re-read under the lock, the read after the refresh.
    mocks.readTakeCapability
      .mockResolvedValueOnce(state({ checkedAt: ago(8 * HOUR) }))
      .mockResolvedValueOnce(state({ checkedAt: ago(8 * HOUR) }))
      .mockResolvedValueOnce(state({ checkedAt: NOW }))
    const p = ports()
    await expect(resolveGate(request, p, NOW)).resolves.toMatchObject({
      allowed: true,
    })
    expect(p.refreshRoutingRoles).toHaveBeenCalledTimes(1)
    expect(p.refreshRoutingRoles).toHaveBeenCalledWith(request)
    expect(p.queueRoutingRefresh).not.toHaveBeenCalled()
    expect(mocks.runLocked).toHaveBeenCalledWith(
      { key: `routing-refresh:${INBOX_ID}` },
      expect.any(Function),
    )
  })

  describe("concurrent decisions on one stale snapshot", () => {
    /** A per-key mutex: the lock the Redis one gives, one holder at a time. */
    const serialiseLocks = () => {
      let tail: Promise<unknown> = Promise.resolve()
      mocks.runLocked.mockImplementation(
        (_lock, fn: () => Promise<unknown>) => {
          const run = tail.then(fn)
          tail = run.catch(() => undefined)
          return run
        },
      )
    }

    test("one refresh serves them all: the others reuse the stored answer", async () => {
      serialiseLocks()
      let stored = state({ checkedAt: ago(8 * HOUR) })
      mocks.readTakeCapability.mockImplementation(async () => stored)
      const p = ports()
      p.refreshRoutingRoles.mockImplementation(async () => {
        await Promise.resolve()
        stored = state({ checkedAt: NOW })
      })

      const verdicts = await Promise.all(
        Array.from({ length: 5 }, () => resolveGate(request, p, NOW)),
      )

      expect(p.refreshRoutingRoles).toHaveBeenCalledTimes(1)
      expect(verdicts).toEqual(
        Array.from({ length: 5 }, () => ({ allowed: true, reason: "allowed" })),
      )
    })

    test("when the holder's refresh failed, the waiters do not call Meta again", async () => {
      serialiseLocks()
      let stored = state({ checkedAt: ago(8 * HOUR) })
      mocks.readTakeCapability.mockImplementation(async () => stored)
      const p = ports()
      p.refreshRoutingRoles.mockImplementation(() => {
        // The stock sync records the failure itself, then throws.
        stored = state({ checkedAt: ago(8 * HOUR), lastSyncFailedAt: NOW })
        return Promise.reject(new Error("Meta down"))
      })

      const verdicts = await Promise.all(
        Array.from({ length: 4 }, () => resolveGate(request, p, NOW)),
      )

      expect(p.refreshRoutingRoles).toHaveBeenCalledTimes(1)
      expect(
        verdicts.every((verdict) => verdict.reason === "snapshotUnavailable"),
      ).toBe(true)
    })

    test("a refresh that outlasts the timeout is marked failed before the lock is released: waiters do not call Meta again", async () => {
      vi.useFakeTimers()
      try {
        serialiseLocks()
        let stored = state({ checkedAt: ago(8 * HOUR) })
        mocks.readTakeCapability.mockImplementation(async () => stored)
        mocks.markRoutingSyncFailed.mockImplementation(
          (ref: { failedAt: Date }) => {
            stored = state({
              checkedAt: ago(8 * HOUR),
              lastSyncFailedAt: ref.failedAt,
            })
            return Promise.resolve()
          },
        )
        const p = ports()
        p.refreshRoutingRoles.mockReturnValue(new Promise(() => undefined))

        const pending = Promise.all(
          Array.from({ length: 3 }, () => resolveGate(request, p, NOW)),
        )
        await vi.advanceTimersByTimeAsync(autoTake.ROUTING_REFRESH_TIMEOUT_MS)
        const verdicts = await pending

        expect(p.refreshRoutingRoles).toHaveBeenCalledTimes(1)
        expect(mocks.markRoutingSyncFailed).toHaveBeenCalledTimes(1)
        expect(mocks.markRoutingSyncFailed).toHaveBeenCalledWith(
          expect.objectContaining({ ...request, failedAt: expect.any(Date) }),
        )
        expect(
          verdicts.every((verdict) => verdict.reason === "snapshotUnavailable"),
        ).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    test("a lock that cannot be taken fails closed and queues the background refresh", async () => {
      mocks.readTakeCapability.mockResolvedValue(
        state({ checkedAt: ago(8 * HOUR) }),
      )
      mocks.runLocked.mockRejectedValue(new Error("busy"))
      const p = ports()

      await expect(resolveGate(request, p, NOW)).resolves.toEqual({
        allowed: false,
        reason: "snapshotUnavailable",
      })
      expect(p.refreshRoutingRoles).not.toHaveBeenCalled()
      expect(p.queueRoutingRefresh).toHaveBeenCalledWith(request)
    })
  })

  test("a refresh that shows the role lifts a suspension (the stored state is read again)", async () => {
    mocks.readTakeCapability
      .mockResolvedValueOnce(
        state({
          checkedAt: ago(HOUR),
          suspendedAt: ago(HOUR / 2),
          canTake: false,
        }),
      )
      .mockResolvedValueOnce(state({ checkedAt: NOW, suspendedAt: null }))
    await expect(resolveGate(request, ports(), NOW)).resolves.toEqual({
      allowed: true,
      reason: "allowed",
    })
  })

  test("a refresh that still shows no role keeps the suspension: no take", async () => {
    mocks.readTakeCapability
      .mockResolvedValueOnce(
        state({ suspendedAt: ago(HOUR / 2), canTake: false }),
      )
      .mockResolvedValueOnce(
        state({ checkedAt: NOW, suspendedAt: ago(HOUR / 2), canTake: false }),
      )
    await expect(resolveGate(request, ports(), NOW)).resolves.toEqual({
      allowed: false,
      reason: "suspended",
    })
  })

  test("a failing refresh fails closed, queues a background refresh and keeps going", async () => {
    mocks.readTakeCapability.mockResolvedValue(
      state({ checkedAt: ago(8 * HOUR) }),
    )
    const p = ports()
    p.refreshRoutingRoles.mockRejectedValue(new Error("Meta down"))
    await expect(resolveGate(request, p, NOW)).resolves.toEqual({
      allowed: false,
      reason: "snapshotUnavailable",
    })
    expect(p.queueRoutingRefresh).toHaveBeenCalledWith(request)
  })

  test("a refresh that outlasts 10 s is abandoned", async () => {
    vi.useFakeTimers()
    try {
      mocks.readTakeCapability.mockResolvedValue(
        state({ checkedAt: ago(8 * HOUR) }),
      )
      const p = ports()
      p.refreshRoutingRoles.mockReturnValue(new Promise(() => undefined))
      const pending = resolveGate(request, p, NOW)
      await vi.advanceTimersByTimeAsync(autoTake.ROUTING_REFRESH_TIMEOUT_MS)
      await expect(pending).resolves.toMatchObject({ allowed: false })
      expect(p.queueRoutingRefresh).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a failure to queue the background refresh is only logged", async () => {
    mocks.readTakeCapability.mockResolvedValue(
      state({ checkedAt: ago(8 * HOUR) }),
    )
    const p = ports()
    p.refreshRoutingRoles.mockRejectedValue(new Error("Meta down"))
    p.queueRoutingRefresh.mockRejectedValue(new Error("redis down"))
    await expect(resolveGate(request, p, NOW)).resolves.toMatchObject({
      allowed: false,
    })
  })

  test("an inbox with no connected number is unavailable", async () => {
    mocks.findTarget.mockResolvedValue(null)
    await expect(resolveGate(request, ports(), NOW)).resolves.toEqual({
      allowed: false,
      reason: "snapshotUnavailable",
    })
  })
})

describe("resolveAutoTake", () => {
  const evidence = (role: string | null, ageMs = HOUR) => ({
    role: role as never,
    source: role ? ("metaEvent" as const) : null,
    observedAt: role ? ago(ageMs) : null,
  })
  const resolve = (input: ReturnType<typeof evidence>, p = ports()) =>
    autoTake.resolveAutoTake({
      request,
      ports: p,
      evidence: input,
      customerMessageAt: NOW,
      now: NOW,
    })

  test("a clear other owner is never taken, and the gate is not even consulted", async () => {
    mocks.readTakeCapability.mockResolvedValue(state({ canTake: false }))
    const p = ports()
    await expect(resolve(evidence("customer_service"), p)).resolves.toEqual({
      take: false,
      reason: "otherOwner",
      isFlagged: false,
    })
    expect(p.refreshRoutingRoles).not.toHaveBeenCalled()
  })

  test("unclear whose chat it is: take it, with the role", async () => {
    mocks.readTakeCapability.mockResolvedValue(state({ checkedAt: NOW }))
    await expect(resolve(evidence(null))).resolves.toEqual({
      take: true,
      reason: "noEvidence",
      isFlagged: false,
    })
  })

  test("the AI agent named: take", async () => {
    mocks.readTakeCapability.mockResolvedValue(state({ checkedAt: NOW }))
    await expect(resolve(evidence("ai_agent"))).resolves.toMatchObject({
      take: true,
      reason: "aiAgentOwner",
    })
  })

  test("a role ChatbotX holds is ours: take", async () => {
    mocks.readTakeCapability.mockResolvedValue(state({ checkedAt: NOW }))
    await expect(resolve(evidence("escalation"))).resolves.toMatchObject({
      take: true,
      reason: "ownRoleOwner",
    })
  })

  test("the owner is judged against the REFRESHED roles, not the stale ones", async () => {
    // Stale snapshot still lists customer_service as ours: the old answer would say "ours, take".
    mocks.readTakeCapability
      .mockResolvedValueOnce(
        state({
          checkedAt: ago(9 * HOUR),
          heldRoles: ["customer_service", "escalation"],
        }),
      )
      .mockResolvedValueOnce(
        state({ checkedAt: NOW, heldRoles: ["calls", "escalation"] }),
      )
    await expect(resolve(evidence("customer_service"))).resolves.toEqual({
      take: false,
      reason: "otherOwner",
      isFlagged: false,
    })
  })

  test("the roles can also turn a stale 'other owner' into ours after the refresh", async () => {
    mocks.readTakeCapability
      .mockResolvedValueOnce(
        state({ checkedAt: ago(9 * HOUR), heldRoles: ["calls", "escalation"] }),
      )
      .mockResolvedValueOnce(
        state({
          checkedAt: NOW,
          heldRoles: ["customer_service", "escalation"],
        }),
      )
    await expect(resolve(evidence("customer_service"))).resolves.toMatchObject({
      take: true,
      reason: "ownRoleOwner",
    })
  })

  test("a take the evidence allows but the routing blocks is flagged, not silently dropped", async () => {
    mocks.readTakeCapability.mockResolvedValue(
      state({ checkedAt: NOW, canTake: false }),
    )
    await expect(resolve(evidence(null))).resolves.toEqual({
      take: false,
      reason: "noTakeRole",
      isFlagged: true,
    })
  })

  test("a stale snapshot that cannot be refreshed is flagged", async () => {
    mocks.readTakeCapability.mockResolvedValue(
      state({ checkedAt: ago(9 * HOUR) }),
    )
    const p = ports()
    p.refreshRoutingRoles.mockRejectedValue(new Error("down"))
    await expect(resolve(evidence("ai_agent"), p)).resolves.toEqual({
      take: false,
      reason: "snapshotUnavailable",
      isFlagged: true,
    })
  })
})

describe("repeated decisions while refreshes keep failing", () => {
  const failing = (failedAgoMs: number) =>
    state({ checkedAt: ago(8 * HOUR), lastSyncFailedAt: ago(failedAgoMs) })

  test("no inline Meta call within a minute of a failed refresh: fail closed (flag) and ask the queued, deduped refresh", async () => {
    mocks.readTakeCapability.mockResolvedValue(failing(10_000))
    const p = ports()

    for (let message = 0; message < 5; message += 1) {
      await expect(
        autoTake.resolveAutoTake({
          request,
          ports: p,
          evidence: { role: null, source: null, observedAt: null },
          customerMessageAt: NOW,
          now: NOW,
        }),
      ).resolves.toEqual({
        take: false,
        reason: "snapshotUnavailable",
        isFlagged: true,
      })
    }

    expect(p.refreshRoutingRoles).not.toHaveBeenCalled()
    // The queue port is deduped per minute, so five asks are one job.
    expect(p.queueRoutingRefresh).toHaveBeenCalledTimes(5)
  })

  test("a minute after the failure the next decision tries one inline refresh again", async () => {
    mocks.readTakeCapability.mockResolvedValue(failing(61_000))
    const p = ports()

    await autoTake.resolveAutoTake({
      request,
      ports: p,
      evidence: { role: null, source: null, observedAt: null },
      customerMessageAt: NOW,
      now: NOW,
    })

    expect(p.refreshRoutingRoles).toHaveBeenCalledTimes(1)
  })

  test("the gate alone follows the same rule", async () => {
    mocks.readTakeCapability.mockResolvedValue(failing(1000))
    const p = ports()

    await expect(resolveGate(request, p, NOW)).resolves.toEqual({
      allowed: false,
      reason: "snapshotUnavailable",
    })
    expect(p.refreshRoutingRoles).not.toHaveBeenCalled()
  })
})

describe("recovery signals", () => {
  const contactInbox = { id: "ci-1" } as never
  const input = (p = ports()) => ({
    workspaceId: WORKSPACE_ID,
    inboxId: INBOX_ID,
    contactInbox,
    conversationId: "conv-1",
    ports: p,
    now: NOW,
  })

  test("131070 on a service send: owner unknown, no retries, a refresh queued", async () => {
    const p = ports()
    await expect(
      recovery.handleRecoverySignal("serviceSendRejectedNotOwner", input(p)),
    ).resolves.toBeUndefined()
    expect(mocks.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "serviceRejected",
        ownerRole: null,
        ownerRoleProvenance: null,
        conversationId: "conv-1",
      }),
    )
    expect(p.queueRoutingRefresh).toHaveBeenCalledWith(request)
  })

  test("2494191 on a take: auto-take is suspended on the number and a refresh queued; nothing is recorded as an owner", async () => {
    const p = ports()
    await expect(
      recovery.handleRecoverySignal("takeRefusedNoRole", input(p)),
    ).resolves.toBeUndefined()
    expect(mocks.suspendAutoTake).toHaveBeenCalledWith({
      ...request,
      suspendedAt: NOW,
    })
    expect(p.queueRoutingRefresh).toHaveBeenCalledWith(request)
    expect(mocks.recordEvent).not.toHaveBeenCalled()
  })

  test("2494191 on an inbox with no number suspends nothing but still asks for a refresh", async () => {
    mocks.findTarget.mockResolvedValue(null)
    const p = ports()
    await recovery.handleRecoverySignal("takeRefusedNoRole", input(p))
    expect(mocks.suspendAutoTake).not.toHaveBeenCalled()
    expect(p.queueRoutingRefresh).toHaveBeenCalled()
  })

  test("control_passed to us clears the watch and leaves the normal owner flow alone", async () => {
    await expect(
      recovery.handleRecoverySignal("controlPassedToUs", input()),
    ).resolves.toBeUndefined()
    expect(mocks.clearWatch).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      contactInboxId: "ci-1",
    })
  })

  test("a failure to queue a refresh never fails the recovery", async () => {
    const p = ports()
    p.queueRoutingRefresh.mockRejectedValue(new Error("redis down"))
    await expect(
      recovery.handleRecoverySignal("serviceSendRejectedNotOwner", input(p)),
    ).resolves.toBeUndefined()
  })
})
