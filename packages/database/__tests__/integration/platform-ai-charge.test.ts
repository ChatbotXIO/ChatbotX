// @vitest-environment node

import { beforeEach, describe, expect, test } from "vitest"
import { db, eq, inArray, sql } from "../../src/client"
import { ROOT_TENANT_ID } from "../../src/partials"
import {
  platformAiChargeRepository as charges,
  type PlatformAiChargeStart,
  customerAiUsageRepository as reports,
} from "../../src/repositories/platform-ai-charge"
import { userQuotaRepository } from "../../src/repositories/user-quota"
import {
  platformAiChargeModel,
  platformAiModel,
  platformAiProviderModel,
  tenantModel,
  userModel,
  userQuotaModel,
  workspaceModel,
} from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const tokenPrice = {
  type: "token" as const,
  inputMicroUsdPer1M: 1_000_000,
  outputMicroUsdPer1M: 2_000_000,
}
const fixedPrice = { type: "perCall" as const, microUsdPerCall: 1000 }
const evidence = {
  usage: { inputTokens: 800, outputTokens: 100 },
  creditsCharged: "1.300",
  costMicroUsd: "1000",
  providerOutcome: "completed",
}

// Independent connections must see the same committed fixtures to race.
// Give each case a private reseller, tenant, credential and customer quota.
const seed = () =>
  db.transaction(async (tx) => {
    const suffix = crypto.randomUUID()
    const [reseller] = await tx
      .insert(userModel)
      .values({ email: `charge-reseller-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [tenant] = await tx
      .insert(tenantModel)
      .values({ ownerId: reseller.id, aiCreditMarkupBps: 3000 })
      .returning({ id: tenantModel.id })
    const [customer] = await tx
      .insert(userModel)
      .values({
        email: `charge-customer-${suffix}@example.test`,
        tenantId: tenant.id,
      })
      .returning({ id: userModel.id })
    await tx.insert(userQuotaModel).values({
      userId: customer.id,
      aiCreditLimit: 1000,
    })
    const [first, second, own] = await tx
      .insert(workspaceModel)
      .values(
        [customer.id, customer.id, reseller.id].map((ownerId, index) => ({
          tenantId: tenant.id,
          ownerId,
          name: `charge-${index}`,
          aiPlatformEnabled: true,
        })),
      )
      .returning({ id: workspaceModel.id })
    await tx.insert(platformAiProviderModel).values({
      userId: reseller.id,
      provider: "openai",
      isActive: true,
      secret: { v: 1, iv: "iv", text: "fixture", tag: "tag" },
    })
    const common = {
      userId: reseller.id,
      provider: "openai" as const,
      isEnabled: true,
    }
    await tx.insert(platformAiModel).values([
      {
        ...common,
        name: "Chat",
        modelKey: "chat",
        providerModelId: "gpt-real",
        pricing: tokenPrice,
        capabilities: ["chat"],
      },
      {
        ...common,
        name: "Image",
        modelKey: "image",
        providerModelId: "image-real",
        pricing: fixedPrice,
      },
    ])
    return {
      ownerId: customer.id,
      keyOwnerId: reseller.id,
      tenantId: tenant.id,
      workspaceId: first.id,
      secondId: second.id,
      ownId: own.id,
    }
  })

describe.skipIf(!realDatabaseUrl())("PlatformAiCharge", () => {
  let fixture: Awaited<ReturnType<typeof seed>>

  beforeEach(async () => {
    fixture = await seed()
    const { tenantId, ownerId, keyOwnerId } = fixture
    return async () => {
      await db.transaction(async (tx) => {
        await tx
          .delete(platformAiChargeModel)
          .where(eq(platformAiChargeModel.tenantId, tenantId))
        await tx
          .delete(workspaceModel)
          .where(eq(workspaceModel.tenantId, tenantId))
        await tx.delete(userModel).where(eq(userModel.id, ownerId))
        await tx.delete(tenantModel).where(eq(tenantModel.id, tenantId))
        await tx.delete(userModel).where(eq(userModel.id, keyOwnerId))
      })
    }
  })

  const call = (
    overrides: Partial<PlatformAiChargeStart> = {},
  ): PlatformAiChargeStart => ({
    callId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    tenantId: fixture.tenantId,
    ownerId: fixture.ownerId,
    workspaceId: fixture.workspaceId,
    keyOwnerId: fixture.keyOwnerId,
    feature: "chat",
    free: false,
    provider: "openai",
    model: "chat",
    providerModelId: "gpt-real",
    pricing: tokenPrice,
    markupBps: 3000,
    maxConcurrent: 1,
    leaseUntil: new Date(Date.now() + 120_000),
    ...overrides,
  })

  const balance = () => userQuotaRepository.getAiCredits(fixture.ownerId)

  test("all report features survive admission and settlement and filter independently", async () => {
    const features = [
      "chat",
      "embedding",
      "aiGenerateText",
      "aiGenerateTextAgent",
      "aiGenerateImage",
      "aiEditImage",
      "aiAnalyzeImage",
      "aiSpeechToText",
      "aiTextToSpeech",
      "aiExtractData",
    ]
    const filter = {
      tenantId: fixture.tenantId,
      ownerId: fixture.ownerId,
      from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    }
    // The same configured model deliberately isolates feature persistence
    // from model selection, which is covered in the AI adapter tests.
    for (const feature of features) {
      const input = call({ feature })
      expect(await charges.begin(input)).toBe("created")
      expect(await reports.detail(filter, input.callId)).toMatchObject({
        feature,
        status: "pending",
        creditsCharged: null,
      })
      expect(await charges.settle(input.callId, evidence)).toMatchObject({
        applied: true,
      })
      const scoped = { ...filter, feature }
      const overview = await reports.overview(scoped)
      expect(overview.total).toMatchObject({
        calls: 1,
        creditsCharged: "1.300",
      })
      expect(overview.features).toEqual([
        expect.objectContaining({ feature, calls: 1, creditsCharged: "1.300" }),
      ])
      expect(await reports.list(scoped, 50)).toEqual([
        expect.objectContaining({
          callId: input.callId,
          feature,
          status: "settled",
        }),
      ])
      expect(await reports.detail(scoped, input.callId)).toMatchObject({
        feature,
        creditsCharged: "1.300",
      })
    }
    expect((await reports.overview(filter)).total).toMatchObject({
      calls: features.length,
      creditsCharged: "13.000",
    })
    expect(await balance()).toMatchObject({ used: "13.000000" })
  })

  const counters = () =>
    db.query.userQuotaModel.findFirst({
      where: { userId: fixture.ownerId },
      columns: {
        monthlyAiCreditsLimit: true,
        monthlyAiCreditsUsed: true,
        aiCreditLimit: true,
        aiCreditUsed: true,
      },
    })

  test("existing lifetime credit is spendable with zero monthly defaults", async () => {
    expect(await counters()).toEqual({
      aiCreditLimit: 1000,
      aiCreditUsed: 0,
      monthlyAiCreditsLimit: 0,
      monthlyAiCreditsUsed: 0,
    })
    expect(await balance()).toEqual({
      limit: "1000.000000",
      used: "0.000000",
      remaining: "1000.000000",
      monthly: { limit: "0.000000", used: "0.000000", remaining: "0.000000" },
      lifetime: {
        limit: "1000.000000",
        used: "0.000000",
        remaining: "1000.000000",
      },
    })
  })

  test("monthly credit alone covers a fixed price down to the last decimal", async () => {
    const input = call({
      model: "image",
      providerModelId: "image-real",
      pricing: fixedPrice,
      fixedCredits: "1.300",
    })
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: 0, monthlyAiCreditsLimit: sql`1.299999` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await charges.begin(input)).toBe("creditsExhausted")
    await db
      .update(userQuotaModel)
      .set({ monthlyAiCreditsLimit: sql`1.300000` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await charges.begin(input)).toBe("created")
    await charges.settle(input.callId, evidence)
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 1.3,
      aiCreditUsed: 0,
    })
    expect(await charges.begin(call())).toBe("creditsExhausted")
  })

  test("a split charge consumes the remaining allowance once before touching top-ups", async () => {
    await db
      .update(userQuotaModel)
      .set({
        aiCreditLimit: 10,
        monthlyAiCreditsLimit: 5,
        monthlyAiCreditsUsed: 3,
      })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const input = call()
    expect(await charges.begin(input)).toBe("created")
    const paid = { ...evidence, creditsCharged: "3.500" }
    const results = await Promise.all([
      charges.settle(input.callId, paid),
      charges.settle(input.callId, paid),
    ])
    expect(results.filter((result) => result.applied)).toHaveLength(1)
    expect(await counters()).toEqual({
      aiCreditLimit: 10,
      aiCreditUsed: 1.5,
      monthlyAiCreditsLimit: 5,
      monthlyAiCreditsUsed: 5,
    })
    expect(await balance()).toEqual({
      limit: "15.000000",
      used: "6.500000",
      remaining: "8.500000",
      monthly: { limit: "5.000000", used: "5.000000", remaining: "0.000000" },
      lifetime: { limit: "10.000000", used: "1.500000", remaining: "8.500000" },
    })
    expect(
      await charges.summarizeForTenant({ tenantId: fixture.tenantId }),
    ).toMatchObject({ calls: 1, creditsCharged: "3.500" })
  })

  test("concurrent workspaces cannot spend the same monthly credit twice", async () => {
    await db
      .update(userQuotaModel)
      .set({ monthlyAiCreditsLimit: sql`2.000001` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const a = call({ maxConcurrent: 2 })
    const b = call({ maxConcurrent: 2, workspaceId: fixture.secondId })
    expect(await charges.begin(a)).toBe("created")
    expect(await charges.begin(b)).toBe("created")
    await Promise.all([
      charges.settle(a.callId, evidence),
      charges.settle(b.callId, evidence),
    ])
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 2.000_001,
      aiCreditUsed: 0.599_999,
    })
    expect((await balance())?.remaining).toBe("999.400001")
  })

  test("settles against the published period once even when evidence predates reset", async () => {
    await db
      .update(userQuotaModel)
      .set({
        monthlyAiCreditsLimit: 10,
        monthlyAiCreditsUsed: 10,
        aiCreditUsed: 7,
      })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const input = call()
    expect(await charges.begin(input)).toBe("created")
    await charges.saveEvidence(input.callId, evidence)
    const reset = () =>
      db
        .update(userQuotaModel)
        .set({ monthlyAiCreditsUsed: 0, periodStart: sql`clock_timestamp()` })
        .where(eq(userQuotaModel.userId, fixture.ownerId))
    await reset()
    await charges.settle(input.callId, evidence)
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 1.3,
      aiCreditUsed: 7,
    })
    await reset()
    expect((await charges.settle(input.callId, evidence)).applied).toBe(false)
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 0,
      aiCreditUsed: 7,
    })
  })

  test("a new monthly allowance preserves the unused lifetime balance and historical total", async () => {
    await db
      .update(userQuotaModel)
      .set({ monthlyAiCreditsLimit: 10_000, aiCreditLimit: 5000 })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const input = call()
    expect(await charges.begin(input)).toBe("created")
    await charges.settle(input.callId, {
      ...evidence,
      creditsCharged: "12000.000",
    })
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 10_000,
      aiCreditUsed: 2000,
    })
    await db
      .update(userQuotaModel)
      .set({ monthlyAiCreditsUsed: 0, periodStart: sql`clock_timestamp()` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await balance()).toEqual({
      limit: "15000.000000",
      used: "2000.000000",
      remaining: "13000.000000",
      monthly: {
        limit: "10000.000000",
        used: "0.000000",
        remaining: "10000.000000",
      },
      lifetime: {
        limit: "5000.000000",
        used: "2000.000000",
        remaining: "3000.000000",
      },
    })
    expect(
      await charges.summarizeForTenant({ tenantId: fixture.tenantId }),
    ).toMatchObject({
      calls: 1,
      creditsCharged: "12000.000",
    })
  })

  test("a monthly limit lowered below what was used leaves lifetime credit spendable", async () => {
    await db
      .update(userQuotaModel)
      .set({
        monthlyAiCreditsLimit: 1000,
        monthlyAiCreditsUsed: 8000,
        aiCreditLimit: 5000,
      })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await balance()).toEqual({
      limit: "6000.000000",
      used: "1000.000000",
      remaining: "5000.000000",
      monthly: {
        limit: "1000.000000",
        used: "1000.000000",
        remaining: "0.000000",
      },
      lifetime: {
        limit: "5000.000000",
        used: "0.000000",
        remaining: "5000.000000",
      },
    })

    const input = call()
    expect(await charges.begin(input)).toBe("created")
    await charges.settle(input.callId, evidence)
    // Nothing is left of the monthly part, so the whole charge is lifetime.
    expect(await counters()).toMatchObject({
      monthlyAiCreditsUsed: 8000,
      aiCreditUsed: 1.3,
    })
    expect((await balance())?.remaining).toBe("4998.700000")
  })

  test("one dispatch and one debit win concurrent delivery and repeated settlement", async () => {
    const input = call()
    const starts = await Promise.all([
      charges.begin(input),
      charges.begin(input),
    ])
    expect(starts.sort()).toEqual(["created", "duplicate"])
    const results = await Promise.all(
      Array.from({ length: 10 }, () => charges.settle(input.callId, evidence)),
    )
    expect(results.filter((result) => result.applied)).toHaveLength(1)
    expect(await balance()).toMatchObject({
      used: "1.300000",
      remaining: "998.700000",
    })
    expect(await charges.begin(input)).toBe("duplicate")
    expect(await charges.fail(input.callId, "lateError")).toBe(false)
    const next = call()
    expect(await charges.begin(next)).toBe("created")
    await charges.settle(next.callId, evidence)
    expect(await balance()).toMatchObject({ remaining: "997.400000" })
    expect(
      await charges.summarizeForTenant({ tenantId: fixture.tenantId }),
    ).toMatchObject({
      calls: 2,
      creditsCharged: "2.600",
      costMicroUsd: "2000",
    })
  })

  test("serializes paid admission across workspaces and preserves debt after a top-up", async () => {
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: 1 })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const inputs = Array.from({ length: 100 }, (_, index) =>
      call({ workspaceId: index % 2 ? fixture.secondId : fixture.workspaceId }),
    )
    const statuses = await Promise.all(
      inputs.map((input) => charges.begin(input)),
    )
    expect(statuses.filter((status) => status === "busy")).toHaveLength(99)
    const winner = inputs[statuses.indexOf("created")]
    await charges.settle(winner.callId, evidence)
    expect(await balance()).toMatchObject({ remaining: "-0.300000" })
    expect(await charges.begin(call())).toBe("creditsExhausted")
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: 101 })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await balance()).toMatchObject({
      used: "1.300000",
      remaining: "99.700000",
    })
  })

  test("checks fixed price against all six decimals before inserting pending", async () => {
    const input = call({
      model: "image",
      providerModelId: "image-real",
      pricing: fixedPrice,
      fixedCredits: "1.300",
    })
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: sql`1.299999` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await charges.begin(input)).toBe("creditsExhausted")
    expect(await charges.findByCallId(input.callId)).toBeUndefined()
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: sql`1.300000` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    expect(await charges.begin(input)).toBe("created")
  })

  test("rejects stale and forged grants, records reseller's own cost with no quota", async () => {
    expect(await charges.begin(call({ free: true }))).toBe(
      "configurationChanged",
    )
    expect(await charges.begin(call({ markupBps: 4000 }))).toBe(
      "configurationChanged",
    )
    expect(await charges.begin(call({ workspaceId: fixture.ownId }))).toBe(
      "configurationChanged",
    )
    const free = call({
      free: true,
      ownerId: fixture.keyOwnerId,
      workspaceId: fixture.ownId,
    })
    expect(await charges.begin(free)).toBe("created")
    await charges.settle(free.callId, { ...evidence, creditsCharged: "0.000" })
    expect(
      await charges.findForTenant(fixture.tenantId, free.callId),
    ).toMatchObject({
      status: "settled",
      free: true,
      creditsCharged: "0.000",
      costMicroUsd: "1000",
      quotaId: null,
    })
    expect(
      await charges.findForTenant(ROOT_TENANT_ID, free.callId),
    ).toBeUndefined()
    const foreign = { tenantId: ROOT_TENANT_ID, callId: free.callId }
    expect(
      (await charges.listForTenant({ ...foreign, limit: 25 })).rows,
    ).toEqual([])
    expect((await charges.summarizeForTenant(foreign)).calls).toBe(0)
    expect(
      (
        await charges.summarizeForTenant({
          tenantId: fixture.tenantId,
          keyOwnerId: null,
        })
      ).calls,
    ).toBe(0)
  })

  test("rolls back settlement if quota is replaced and fences late evidence after failure", async () => {
    const { callId, ownerId } = await start()
    await db.delete(userQuotaModel).where(eq(userQuotaModel.userId, ownerId))
    await db
      .insert(userQuotaModel)
      .values({ userId: ownerId, aiCreditLimit: 1000 })
    await expect(charges.settle(callId, evidence)).rejects.toThrow()
    expect(await charges.findByCallId(callId)).toMatchObject({
      status: "pending",
      creditsCharged: null,
    })
    expect(await charges.fail(callId, "missingQuota")).toBe(true)
    expect(await charges.saveEvidence(callId, evidence)).toBe(false)
    expect((await charges.settle(callId, evidence)).applied).toBe(false)
    expect(await balance()).toMatchObject({ used: "0.000000" })
    expect(await charges.findByCallId(callId)).toMatchObject({
      status: "failed",
      creditsCharged: "0.000",
    })
  })

  test("rolls back both sides when incrementing used exceeds numeric(23,6)", async () => {
    const { ownerId, callId } = await start()
    await db
      .update(userQuotaModel)
      .set({
        aiCreditLimit: sql`99999999999999999.999999`,
        aiCreditUsed: sql`99999999999999999.999998`,
      })
      .where(eq(userQuotaModel.userId, ownerId))
    await expect(
      charges.settle(callId, { ...evidence, creditsCharged: "0.001" }),
    ).rejects.toThrow()
    expect(await balance()).toMatchObject({ used: "99999999999999999.999998" })
    expect(await charges.findByCallId(callId)).toMatchObject({
      status: "pending",
      creditsCharged: null,
    })
  })

  test("lost heartbeat does not expire an active provider call before the request deadline", async () => {
    const now = new Date()
    const { callId } = await start({
      leaseUntil: new Date(now.getTime() - 1000),
    })
    expect(await charges.listExpiredPending(now, 100)).not.toContainEqual(
      expect.objectContaining({ callId }),
    )
    expect(await charges.failExpired(callId, now, "expired")).toBe(false)
    const later = new Date(now.getTime() + 12 * 60_000)
    expect(await charges.listExpiredPending(later, 100)).toContainEqual(
      expect.objectContaining({ callId }),
    )
    expect(
      await charges.failExpired(callId, later, "evidenceUnavailable"),
    ).toBe(true)
    expect((await charges.settle(callId, evidence)).applied).toBe(false)
    expect(await balance()).toMatchObject({ remaining: "1000.000000" })
  })

  test("recovery cannot discard evidence or expire a renewed charge", async () => {
    const now = new Date()
    const { callId } = await start({
      leaseUntil: new Date(now.getTime() - 1000),
    })
    expect(await charges.renew(callId, new Date(now.getTime() + 60_000))).toBe(
      true,
    )
    expect(await charges.failExpired(callId, now, "expired")).toBe(false)
    expect(await charges.saveEvidence(callId, evidence)).toBe(true)
    expect(
      await charges.failExpired(
        callId,
        new Date(now.getTime() + 120_000),
        "expired",
      ),
    ).toBe(false)
    expect(await charges.begin(call())).toBe("busy")
    expect(
      (await charges.settle(callId, { ...evidence, creditsCharged: "2.000" }))
        .applied,
    ).toBe(false)
    expect((await charges.settle(callId, evidence)).applied).toBe(true)
    expect(await balance()).toMatchObject({ remaining: "998.700000" })
  })

  test("a reseller taking over a paid workspace only gets free calls after the transfer", async () => {
    const { workspaceId, tenantId, ownerId, keyOwnerId } = fixture
    const pending = call()
    expect(await charges.begin(pending)).toBe("created")
    await db
      .update(workspaceModel)
      .set({ ownerId: keyOwnerId })
      .where(eq(workspaceModel.id, workspaceId))
    await charges.settle(pending.callId, evidence)
    expect(await balance()).toMatchObject({ used: "1.300000" })
    expect(await charges.begin(call())).toBe("configurationChanged")
    const own = call({ ownerId: keyOwnerId, free: true })
    expect(await charges.begin(own)).toBe("created")
    await charges.settle(own.callId, { ...evidence, creditsCharged: "0.000" })
    const filter = { tenantId, keyOwnerId, workspaceId }
    expect(
      await charges.summarizeForTenant({ ...filter, ownerId }),
    ).toMatchObject({ calls: 1, creditsCharged: "1.300" })
    expect(
      await charges.summarizeForTenant({ ...filter, ownerId: keyOwnerId }),
    ).toMatchObject({ calls: 1, creditsCharged: "0.000" })
    expect(
      await charges.listForTenant({
        ...filter,
        keyOwnerId: ownerId,
        limit: 25,
      }),
    ).toMatchObject({ rows: [] })
    expect(await charges.findForTenant(tenantId, pending.callId)).toMatchObject(
      { ownerId, free: false },
    )
    expect(await balance()).toMatchObject({ used: "1.300000" })
  })

  test("retains payer, price and replay protection after workspace deletion", async () => {
    const { workspaceId, callId, tenantId, ownerId } = await start()
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await charges.settle(callId, evidence)
    expect(await charges.findForTenant(tenantId, callId)).toMatchObject({
      workspaceId,
      ownerId,
      pricing: tokenPrice,
      status: "settled",
      creditsCharged: "1.300",
    })
    expect(await charges.begin(call({ callId }))).toBe("duplicate")
    expect(await balance()).toMatchObject({ remaining: "998.700000" })
  })

  test("keeps exact large sums and paginates equal timestamps without repeats", async () => {
    const first = await start()
    await charges.settle(first.callId, {
      ...evidence,
      creditsCharged: "8796093022208.001",
      costMicroUsd: "9007199254740992",
    })
    await db
      .update(userQuotaModel)
      .set({ aiCreditLimit: sql`20000000000000` })
      .where(eq(userQuotaModel.userId, fixture.ownerId))
    const second = await start()
    await charges.settle(second.callId, {
      ...evidence,
      creditsCharged: "8796093022208.002",
      costMicroUsd: "1",
    })
    const ids = [first.callId, second.callId]
    await db
      .update(platformAiChargeModel)
      .set({ createdAt: new Date() })
      .where(inArray(platformAiChargeModel.callId, ids))
    const filter = { tenantId: fixture.tenantId, limit: 1 }
    const page = await charges.listForTenant(filter)
    expect(page.nextCursor).toBeDefined()
    const next = await charges.listForTenant({
      ...filter,
      cursor: page.nextCursor,
    })
    expect([...page.rows, ...next.rows].map((row) => row.callId)).toEqual(
      ids.sort().reverse(),
    )
    expect(next.nextCursor).toBeUndefined()
    expect(await charges.summarizeForTenant(filter)).toMatchObject({
      calls: 2,
      creditsCharged: "17592186044416.003",
      costMicroUsd: "9007199254740993",
    })
  })

  async function start(overrides?: Partial<PlatformAiChargeStart>) {
    const input = call(overrides)
    expect(await charges.begin(input)).toBe("created")
    return input
  }
})
