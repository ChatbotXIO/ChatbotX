import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({ cloud: true }))
vi.mock("@chatbotx.io/utils", () => ({ createId: () => "req-1" }))
vi.mock("../src/keys", () => ({ isCloud: () => state.cloud }))
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock("../src/logger", () => ({ logger: log }))
const quota = {
  resolveSurchargeTargets: vi.fn(async ({ userId }: { userId: string }) => [
    { userId, level: "user" },
  ]),
  admitSurcharge: vi.fn(
    async () =>
      ({
        ok: true,
        consumed: true,
        quotaPeriods: [{ userId: "owner-1", monthlyPeriodStart: null }],
      }) as unknown,
  ),
  releaseSurcharge: vi.fn(async () => undefined),
}
vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: quota,
}))
const workspaceUsage = {
  increment: vi.fn(async () => true),
  decrement: vi.fn(async () => undefined),
}
vi.mock("../src/workspace-usage/service", () => ({
  workspaceUsageService: workspaceUsage,
}))
const breakdown = {
  record: vi.fn(async () => undefined),
  flush: vi.fn(async () => 3),
}
vi.mock("../src/ai-platform-credential/usage-breakdown", () => ({
  platformAiUsageBreakdown: breakdown,
}))
const gate = vi.fn(async () => ({ ok: true, deductionMessages: 5 }) as unknown)
vi.mock("../src/ai-platform-credential/service", () => ({
  aiPlatformCredentialService: { readModelGate: gate },
}))

const { platformAiUsageService, chargeModeFor } = await import(
  "../src/ai-platform-credential/usage-service"
)

const baseGrant = {
  credentialKind: "agent",
  admissionKind: "llm",
  workspaceId: "ws-1",
  ownerId: "owner-1",
  credentialScope: "platform",
  credentialId: "cred-1",
  credentialOwnerId: "owner-1",
  isTenantWorkspace: false,
  provider: "openai",
  apiKey: "sk",
} as const
const call = { model: "gpt-5", capability: "chat" } as const

beforeEach(() => {
  vi.clearAllMocks()
  state.cloud = true
  quota.admitSurcharge.mockResolvedValue({
    ok: true,
    consumed: true,
    quotaPeriods: [{ userId: "owner-1", monthlyPeriodStart: null }],
  })
  gate.mockResolvedValue({ ok: true, deductionMessages: 5 })
})

describe("charge mode", () => {
  test("is decided by the grant only", () => {
    expect(chargeModeFor(baseGrant)).toBe("platform")
    expect(
      chargeModeFor({
        ...baseGrant,
        credentialScope: "owner",
        credentialOwnerId: "reseller-1",
      }),
    ).toBe("subAccountOnly")
    expect(
      chargeModeFor({
        ...baseGrant,
        credentialScope: "owner",
        credentialOwnerId: "owner-1",
      }),
    ).toBe("none")
  })
})

describe("platformAiUsageService.admit", () => {
  test("a model with no policy is refused before any charge", async () => {
    gate.mockResolvedValue({ ok: false, reason: "modelNotEnabled" })
    await expect(
      platformAiUsageService.admit(baseGrant, call),
    ).rejects.toMatchObject({ reason: "modelNotEnabled", retryable: false })
    expect(quota.admitSurcharge).not.toHaveBeenCalled()
  })

  test("the key owner's own workspace and a free embedding row charge nothing", async () => {
    await platformAiUsageService.admit(
      { ...baseGrant, credentialScope: "owner", credentialOwnerId: "owner-1" },
      call,
    )
    gate.mockResolvedValue({ ok: true, deductionMessages: 0 })
    await platformAiUsageService.admit(baseGrant, {
      model: "text-embedding-ada-002",
      capability: "embedding",
    })
    expect(quota.admitSurcharge).not.toHaveBeenCalled()
  })

  test("a reseller's sub-account is charged on its own row only, with the reseller's deduction", async () => {
    await platformAiUsageService.admit(
      {
        ...baseGrant,
        credentialScope: "owner",
        credentialOwnerId: "reseller-1",
        credentialId: "cred-reseller",
      },
      call,
    )
    expect(quota.resolveSurchargeTargets).toHaveBeenCalledWith({
      userId: "owner-1",
      level: "userOnly",
    })
    expect(quota.admitSurcharge).toHaveBeenCalledWith(
      expect.objectContaining({
        count: 5,
        headroom: 1,
        whenUnlimited: "consume",
      }),
    )
  })

  test("platform: charged once, workspace display bumped, no per-request row", async () => {
    const handle = await platformAiUsageService.admit(baseGrant, call)
    expect(quota.admitSurcharge).toHaveBeenCalledWith(
      expect.objectContaining({ count: 5, whenUnlimited: "refuse" }),
    )
    expect(workspaceUsage.increment).toHaveBeenCalledWith(
      "ws-1",
      "botMessages",
      5,
    )
    expect(handle.requestId).toBe("req-1")
    await handle.settle("succeeded")
    expect(breakdown.record).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "owner-1",
        credentialId: "cred-1",
        chargeMode: "platform",
        provider: "openai",
        model: "gpt-5",
        capability: "chat",
      }),
      { chargedRequests: 1, unknownRequests: 0, deductionTotal: 5 },
    )
    expect(quota.releaseSurcharge).not.toHaveBeenCalled()
  })

  test("not enough quota: quotaExceeded, nothing recorded", async () => {
    quota.admitSurcharge.mockResolvedValue({ ok: false, level: "user" })
    await expect(
      platformAiUsageService.admit(baseGrant, call),
    ).rejects.toMatchObject({ reason: "quotaExceeded" })
    expect(workspaceUsage.increment).not.toHaveBeenCalled()
    expect(breakdown.record).not.toHaveBeenCalled()
  })

  test("a charge error propagates and stays retryable (no reason)", async () => {
    quota.admitSurcharge.mockRejectedValue(new Error("db down"))
    const error = await platformAiUsageService
      .admit(baseGrant, call)
      .catch((caught: unknown) => caught)
    expect(error).toMatchObject({ message: "db down" })
    expect(error).not.toHaveProperty("reason")
  })

  test("self-hosted with no finite limit runs uncharged (skip)", async () => {
    state.cloud = false
    quota.admitSurcharge.mockResolvedValue({ ok: true, consumed: false })
    const handle = await platformAiUsageService.admit(baseGrant, call)
    expect(quota.admitSurcharge).toHaveBeenCalledWith(
      expect.objectContaining({ whenUnlimited: "skip" }),
    )
    await handle.settle("succeeded")
    expect(breakdown.record).not.toHaveBeenCalled()
    expect(workspaceUsage.increment).not.toHaveBeenCalled()
  })
})

describe("settle and release", () => {
  test("release refunds exactly what was charged, then the display counter", async () => {
    quota.admitSurcharge.mockResolvedValue({
      ok: true,
      consumed: true,
      quotaPeriods: [
        { userId: "owner-1", monthlyPeriodStart: "2026-12-01T00:00:00.000Z" },
        { userId: "sub-1", monthlyPeriodStart: null },
      ],
    })
    const handle = await platformAiUsageService.admit(baseGrant, call)
    await handle.release()
    expect(quota.releaseSurcharge).toHaveBeenCalledWith({
      quotaPeriods: [
        { userId: "owner-1", monthlyPeriodStart: "2026-12-01T00:00:00.000Z" },
        { userId: "sub-1", monthlyPeriodStart: null },
      ],
      count: 5,
    })
    expect(workspaceUsage.decrement).toHaveBeenCalledWith(
      "ws-1",
      "botMessages",
      5,
    )
    expect(breakdown.record).toHaveBeenCalledWith(expect.anything(), {
      releasedRequests: 1,
    })
  })

  test("an unknown outcome is charged and counted as unknown", async () => {
    const handle = await platformAiUsageService.admit(baseGrant, call)
    await handle.settle("unknown")
    expect(breakdown.record).toHaveBeenCalledWith(expect.anything(), {
      chargedRequests: 1,
      unknownRequests: 1,
      deductionTotal: 5,
    })
  })

  test("the first end wins: release after settle, or twice, is a no-op", async () => {
    const handle = await platformAiUsageService.admit(baseGrant, call)
    await handle.settle("succeeded")
    await handle.release()
    await handle.settle("unknown")
    expect(quota.releaseSurcharge).not.toHaveBeenCalled()
    expect(breakdown.record).toHaveBeenCalledTimes(1)

    const second = await platformAiUsageService.admit(baseGrant, call)
    await second.release()
    await second.release()
    expect(quota.releaseSurcharge).toHaveBeenCalledTimes(1)
  })

  test("a failing refund never rejects", async () => {
    quota.releaseSurcharge.mockRejectedValue(new Error("db down"))
    const handle = await platformAiUsageService.admit(baseGrant, call)
    await expect(handle.release()).resolves.toBeUndefined()
    expect(log.error).toHaveBeenCalled()
  })
})

describe("flushBreakdown", () => {
  test("delegates to the breakdown flush", async () => {
    await expect(platformAiUsageService.flushBreakdown()).resolves.toBe(3)
  })
})
