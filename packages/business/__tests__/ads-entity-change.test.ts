import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  changeFake,
  recordFieldsInInventory,
  resetAdsChangeFake,
} from "./helpers/ads-change-fake"
import {
  account,
  adRow,
  mocks,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.updateEntity / ads.previewChange for Meta (Stage 3 PR 8-10): rename,
// budget and spend cap through the whole write pipeline (claim, intent row,
// one send under the object's slot, read-back, history, recovery), against the
// shared report fakes.
// ---------------------------------------------------------------------------

const meta = vi.hoisted(() => ({
  update: vi.fn(),
  audit: vi.fn(),
  rails: { current: null as null | Record<string, unknown> },
  saveRails: vi.fn(),
  countRaise: vi.fn(async (..._args: unknown[]) => ({
    kind: "counted",
    guard: { kind: "proceed", counted: [] },
  })),
  releaseActivation: vi.fn(async (..._args: unknown[]) => undefined),
}))

// The 24-hour ledger of a raise is covered on a real database in integration/ads-activation-guard-db.test.ts.
vi.mock("../src/ads-entity-management/activation", () => ({
  checkRaise: async () => null,
  countRaise: (...args: unknown[]) => meta.countRaise(...args),
  settleActivation: async () => undefined,
  releaseActivation: (...args: unknown[]) => meta.releaseActivation(...args),
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-analytics/tiktok-network-adapter", () => ({
  tiktokReportingAdapter: {
    network: "tiktok",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock("../src/ads-analytics/google-network-adapter", () => ({
  googleReportingAdapter: {
    network: "google",
    capabilities: { columns: {}, actions: {} },
    readLevel: vi.fn(),
  },
}))
vi.mock(
  "@chatbotx.io/database/repositories/ads-change",
  async () => (await import("./helpers/ads-change-fake")).adsChangeModule,
)
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: {
    findSettings: vi.fn(() => Promise.resolve(meta.rails.current)),
    upsertSettings: vi.fn(),
    changeSpendGuardRails: meta.saveRails,
  },
}))
vi.mock("../src/ads-entity-management/inventory-record", async () => {
  const fake = await import("./helpers/ads-change-fake")
  return {
    recordStatusInInventory: fake.recordInInventory,
    recordFieldsInInventory: fake.recordFieldsInInventory,
  }
})
vi.mock(
  "../src/ads-sync/service",
  async () => (await import("./helpers/ads-change-fake")).adsSyncServiceModule,
)
vi.mock("../src/audit/service", () => ({
  auditService: { record: meta.audit },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))
vi.mock("../src/swr-cache", async () => ({
  ...(await import("./helpers/ads-report-harness")).swrModule,
}))
vi.mock("@chatbotx.io/utils/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils/crypto")>()),
  ...(await import("./helpers/ads-report-harness")).sha256Module,
}))
vi.mock("../src/ads-conversion", async () => ({
  ...(await import("./helpers/ads-report-harness")).conversationCountsModule,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const { mocks: fakes } = await import("./helpers/ads-report-harness")
  return {
    ...(await importOriginal<
      typeof import("@chatbotx.io/database/repositories")
    >()),
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
  }
})
vi.mock("../src/ads-analytics/reporting-sources", async () => ({
  ...(await import("./helpers/ads-report-harness")).reportingSourcesModule,
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  ...(await import("./helpers/ads-report-harness")).metaReaders,
  updateObjectFields: meta.update,
}))

import {
  previewAdsEntityChange,
  recoverAdsChangeRequests,
  setSpendGuardRails,
  updateAdsEntity,
} from "../src/ads-entity-management"
import type {
  EntityChange,
  PreviewChangeOutput,
} from "../src/ads-entity-management/entity-change-schema"

const WORKSPACE = "1"
const ACTOR = { via: "token", credentialId: "api-token:1" } as const

type Raw = {
  name: string
  daily?: number
  lifetime?: number
  remaining?: number
  spendCap?: number
  startTime?: string
  endTime?: string
  bidMinor?: number
  bidStrategy?: string
}
/** Meta's objects as they stand now, in minor units; `update` mutates them like Meta would. */
const campaigns = new Map<string, Raw>()
const adSets = new Map<string, Raw>()

const budgetOf = (raw: Raw) => {
  if (raw.daily !== undefined) {
    return { period: "daily", amountMinor: raw.daily, remainingMinor: null }
  }
  return raw.lifetime === undefined
    ? null
    : {
        period: "lifetime",
        amountMinor: raw.lifetime,
        remainingMinor: raw.remaining ?? null,
      }
}

const listOf = (objects: Map<string, Raw>) => ({
  data: [...objects].map(([id, raw]) => ({
    id,
    name: raw.name,
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
    issues: [],
    budget: budgetOf(raw),
    spendCapMinor: raw.spendCap ?? null,
    campaignId: "100",
    startTime: raw.startTime ?? null,
    endTime: raw.endTime ?? null,
    bidStrategy: raw.bidStrategy ?? null,
    bidAmountMinor: raw.bidMinor ?? null,
  })),
  truncated: false,
})

const applyUpdate = (input: {
  objectId: string
  update: Record<string, string>
}) => {
  const raw = campaigns.get(input.objectId) ?? adSets.get(input.objectId)
  if (raw) {
    const {
      name,
      daily_budget,
      lifetime_budget,
      spend_cap,
      start_time,
      end_time,
      bid_amount,
    } = input.update
    if (start_time !== undefined) {
      raw.startTime = new Date(start_time).toISOString()
    }
    if (end_time !== undefined) {
      raw.endTime = new Date(end_time).toISOString()
    }
    if (bid_amount !== undefined) {
      raw.bidMinor = Number(bid_amount)
    }
    if (name !== undefined) {
      raw.name = name
    }
    if (daily_budget !== undefined) {
      raw.daily = Number(daily_budget)
    }
    if (lifetime_budget !== undefined) {
      raw.lifetime = Number(lifetime_budget)
    }
    if (spend_cap !== undefined) {
      raw.spendCap = Number(spend_cap) > 1e14 ? undefined : Number(spend_cap)
    }
  }
  return Promise.resolve()
}

const change = (value: EntityChange): EntityChange => value

type Target = { level: "campaign" | "adSet" | "ad"; id: string }
const preview = (target: Target, value: EntityChange) =>
  previewAdsEntityChange(
    { workspaceId: WORKSPACE, network: "meta", ...target, change: value },
    ACTOR,
  )
const apply = (
  target: Target,
  value: EntityChange,
  extra: Partial<Parameters<typeof updateAdsEntity>[0]> = {},
  options: Parameters<typeof updateAdsEntity>[2] = {},
) =>
  updateAdsEntity(
    {
      workspaceId: WORKSPACE,
      network: "meta",
      ...target,
      change: value,
      ...extra,
    } as Parameters<typeof updateAdsEntity>[0],
    ACTOR,
    options,
  )
/** The two steps an agent takes: preview, then apply with the token and what it saw. */
async function previewAndApply(
  target: Target,
  value: EntityChange,
  extra: { confirmSpend?: boolean } = {},
  options: Parameters<typeof updateAdsEntity>[2] = {},
) {
  const seen = await preview(target, value)
  const result = await apply(
    target,
    value,
    {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
      ...extra,
    },
    options,
  )
  return { seen, ...result }
}

const AD_SET = { level: "adSet", id: "200" } as const
const CAMPAIGN = { level: "campaign", id: "100" } as const

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  recordFieldsInInventory.mockClear()
  meta.audit.mockReset().mockResolvedValue(true)
  meta.rails.current = null
  meta.countRaise.mockClear()
  meta.releaseActivation.mockClear()
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  campaigns.clear()
  adSets.clear()
  campaigns.set("100", { name: "Spring sale" })
  adSets.set("200", { name: "Hanoi", daily: 5000 })
  mocks.campaigns.mockImplementation(() => Promise.resolve(listOf(campaigns)))
  mocks.adSets.mockImplementation(() => Promise.resolve(listOf(adSets)))
  mocks.inventory.mockResolvedValue({ data: [], truncated: false })
  meta.update.mockReset().mockImplementation(applyUpdate)
})

describe("rename", () => {
  test("sends the name once, reads it back, records history, audit and the inventory; no preview needed", async () => {
    const { result } = await apply(
      AD_SET,
      change({ kind: "rename", name: "Hanoi 2" }),
    )

    expect(result).toMatchObject({
      outcome: "updated",
      field: "name",
      before: "Hanoi",
      after: "Hanoi 2",
      adAccountId: "act_1",
    })
    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      objectId: "200",
      update: { name: "Hanoi 2" },
    })
    const [request] = changeFake.requests
    expect(request?.state).toBe("done")
    expect(request?.rows.get(0)).toMatchObject({
      field: "name",
      expected: "Hanoi",
      target: "Hanoi 2",
      observed: "Hanoi 2",
      state: "applied",
    })
    expect(meta.audit).toHaveBeenCalledTimes(1)
    expect(recordFieldsInInventory).toHaveBeenCalledTimes(1)
  })

  test("the same name sends nothing and says unchanged", async () => {
    const { result } = await apply(
      AD_SET,
      change({ kind: "rename", name: "Hanoi" }),
    )

    expect(result).toMatchObject({ outcome: "unchanged", after: "Hanoi" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a stale expected name is refused and nothing is sent", async () => {
    const { result } = await apply(
      AD_SET,
      change({ kind: "rename", name: "Hanoi 2" }),
      { expected: "Old name" },
    )

    expect(result).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("the ad lookup asks only for the ad's own fields: no Page identity, no parents", async () => {
    mocks.inventory.mockResolvedValue({
      data: [adRow("11", { name: "Old ad" })],
      truncated: false,
    })
    mocks.lookup.mockResolvedValue([{ id: "11", name: "Old ad" }])

    await apply(
      { level: "ad", id: "11" },
      change({ kind: "rename", name: "New ad" }),
    )

    expect(mocks.lookup).toHaveBeenCalled()
    for (const [lookup] of mocks.lookup.mock.calls) {
      expect(lookup).not.toHaveProperty("withPageIdentity")
      expect(lookup).not.toHaveProperty("withParents")
    }
  })

  test("a foreign id and another network are refused without a send", async () => {
    const foreign = await apply(
      { level: "adSet", id: "999" },
      change({ kind: "rename", name: "x" }),
    )
    const google = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "google",
        ...AD_SET,
        change: { kind: "rename", name: "x" },
      },
      ACTOR,
    )

    expect(foreign.result).toMatchObject({ code: "notFound" })
    expect(google.result).toMatchObject({ code: "notSupported" })
    expect(meta.update).not.toHaveBeenCalled()
  })
})

describe("budget", () => {
  test("without a preview token nothing is claimed or sent", async () => {
    const { result } = await apply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      { expected: "50.00" },
    )

    expect(result).toMatchObject({
      outcome: "rejected",
      code: "previewRequired",
    })
    expect(meta.update).not.toHaveBeenCalled()
    expect(changeFake.requests).toHaveLength(0)
  })

  test("preview then apply: minor units in the account currency, read back, a daily budget stays daily", async () => {
    const { seen, result } = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
    )

    expect(seen).toMatchObject({
      current: "50.00",
      target: "60.00",
      currency: "USD",
      period: "daily",
      warnings: [],
      refused: null,
    })
    expect(result).toMatchObject({
      outcome: "updated",
      field: "budget",
      period: "daily",
      before: "50.00",
      after: "60.00",
    })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      update: { daily_budget: "6000" },
    })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      field: "dailyBudget",
    })
  })

  test("a raise is counted once: the count of the first decision is taken back before the decision under the slot counts it again", async () => {
    const first = {
      kind: "proceed",
      counted: [{ resourceKey: "first", contributors: [AD_SET.id] }],
    }
    const second = {
      kind: "proceed",
      counted: [{ resourceKey: "second", contributors: [AD_SET.id] }],
    }
    meta.countRaise
      .mockResolvedValueOnce({ kind: "counted", guard: first })
      .mockResolvedValueOnce({ kind: "counted", guard: second })

    const { result } = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
    )

    expect(result).toMatchObject({ outcome: "updated" })
    expect(meta.countRaise).toHaveBeenCalledTimes(2)
    expect(meta.releaseActivation).toHaveBeenCalledTimes(1)
    expect(meta.releaseActivation.mock.calls[0]?.[0]).toMatchObject({
      guard: first,
    })
    expect(meta.releaseActivation.mock.invocationCallOrder[0]).toBeLessThan(
      meta.countRaise.mock.invocationCallOrder[1] ?? 0,
    )
  })

  test("a whole-unit currency takes whole numbers and sends them as they are; decimals are refused, never rounded", async () => {
    mocks.sources.current = sourcesOf({ accounts: [account("act_1", "VND")] })
    adSets.set("200", { name: "Hanoi", daily: 200_000 })

    const refused = await preview(
      AD_SET,
      change({ kind: "budget", amount: "250000.5" }),
    )
    const ok = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "250000" }),
    )

    expect(refused).toMatchObject({
      refused: "invalidAmount",
      previewToken: null,
    })
    expect(ok.result).toMatchObject({ outcome: "updated", after: "250000" })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      update: { daily_budget: "250000" },
    })
  })

  test("a token works once: a second apply with it is refused", async () => {
    const value = change({ kind: "budget", amount: "60" })
    const seen = await preview(AD_SET, value)
    const first = await apply(AD_SET, value, {
      expected: "50.00",
      previewToken: seen.previewToken ?? "",
    })
    const second = await apply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      {
        expected: "50.00",
        previewToken: seen.previewToken ?? "",
      },
    )

    expect(first.result.outcome).toBe("updated")
    expect(second.result).toMatchObject({ code: "previewRequired" })
  })

  test("a token for another amount does not work", async () => {
    const seen = await preview(AD_SET, change({ kind: "budget", amount: "60" }))

    const { result } = await apply(
      AD_SET,
      change({ kind: "budget", amount: "70" }),
      {
        expected: "50.00",
        previewToken: seen.previewToken ?? "",
      },
    )

    expect(result).toMatchObject({ code: "previewRequired" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a retry with the same key answers from the ledger: the token is not spent again and nothing is re-sent", async () => {
    const options = { idempotencyKey: "key-1" }
    const first = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      {},
      options,
    )
    const retry = await apply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      { expected: "50.00", previewToken: first.seen.previewToken ?? "" },
      options,
    )

    expect(retry.result).toEqual(first.result)
    expect(meta.update).toHaveBeenCalledTimes(1)
  })

  test("the object changed after the preview: stale, nothing sent", async () => {
    const seen = await preview(AD_SET, change({ kind: "budget", amount: "60" }))
    adSets.set("200", { name: "Hanoi", daily: 9000 })

    const { result } = await apply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      {
        expected: seen.current ?? undefined,
        previewToken: seen.previewToken ?? undefined,
      },
    )

    expect(result).toMatchObject({ code: "stale", before: "90.00" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("the object changes between the first read and the send (our slot held): stale, nothing sent", async () => {
    const seen = await preview(AD_SET, change({ kind: "budget", amount: "60" }))
    let reads = 0
    mocks.adSets.mockImplementation(() => {
      reads += 1
      // read 1 resolves, read 2 is the re-check inside the slot
      if (reads === 2) {
        adSets.set("200", { name: "Hanoi", daily: 9000 })
      }
      return Promise.resolve(listOf(adSets))
    })

    const { result } = await apply(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
      {
        expected: seen.current ?? undefined,
        previewToken: seen.previewToken ?? undefined,
      },
    )

    expect(result).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a budget set on the other level is refused with where it is", async () => {
    adSets.set("200", { name: "Hanoi" })
    campaigns.set("100", { name: "Spring sale", daily: 10_000 })

    const adSet = await preview(
      AD_SET,
      change({ kind: "budget", amount: "60" }),
    )
    campaigns.set("100", { name: "Spring sale" })
    const campaign = await preview(
      CAMPAIGN,
      change({ kind: "budget", amount: "60" }),
    )
    const ad = await preview(
      { level: "ad", id: "11" },
      change({ kind: "budget", amount: "60" }),
    )

    expect(adSet.refused).toBe("budgetOnCampaign")
    expect(campaign.refused).toBe("budgetOnAdSets")
    expect(ad.refused).not.toBeNull()
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a campaign budget is changed on the campaign", async () => {
    campaigns.set("100", { name: "Spring sale", daily: 10_000 })

    const { result } = await previewAndApply(
      CAMPAIGN,
      change({ kind: "budget", amount: "120" }),
    )

    expect(result).toMatchObject({ outcome: "updated", after: "120.00" })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      objectId: "100",
      update: { daily_budget: "12000" },
    })
  })
})

describe("spend guard rails", () => {
  test("above the warning ratio the preview warns and the apply needs the confirmation", async () => {
    const value = change({ kind: "budget", amount: "150" })
    const seen = await preview(AD_SET, value)
    const without = await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })
    const again = await previewAndApply(AD_SET, value, { confirmSpend: true })

    expect(seen.warnings).toEqual(["overRatio"])
    expect(without.result).toMatchObject({ code: "confirmSpendRequired" })
    expect(again.result).toMatchObject({ outcome: "updated", after: "150.00" })
  })

  test("repeated small increases: 24 hours ago the budget was 100, now 190, a raise to 210 is under 2x now but over 2x of a day ago", async () => {
    adSets.set("200", { name: "Hanoi", daily: 19_000 })
    changeFake.firstSent = { expected: "100.00" }

    const seen = await preview(
      AD_SET,
      change({ kind: "budget", amount: "210" }),
    )

    expect(seen.warnings).toEqual(["overRatioOfDayAgo"])
  })

  test("the ratio is the workspace's own", async () => {
    meta.rails.current = { spendWarningRatio: "1.5", spendMaximums: null }

    const seen = await preview(AD_SET, change({ kind: "budget", amount: "80" }))

    expect(seen.warnings).toEqual(["overRatio"])
  })

  test("an enforced maximum refuses and no confirmation passes it; other currencies are untouched", async () => {
    meta.rails.current = {
      spendWarningRatio: null,
      spendMaximums: { USD: "100" },
    }
    const value = change({ kind: "budget", amount: "150" })

    const seen = await preview(AD_SET, value)
    const { result } = await apply(AD_SET, value, {
      expected: "50.00",
      previewToken: "any",
      confirmSpend: true,
    })
    const within = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "100" }),
    )

    expect(seen).toMatchObject({ refused: "aboveMaximum", previewToken: null })
    expect(result.code).toBe("previewRequired")
    expect(within.result).toMatchObject({ outcome: "updated" })
  })

  test("the maximum is judged again on the live read: a token cannot carry a verdict", async () => {
    const value = change({ kind: "budget", amount: "150" })
    const seen = await preview(AD_SET, value)
    meta.rails.current = {
      spendWarningRatio: null,
      spendMaximums: { USD: "100" },
    }

    const { result } = await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
      confirmSpend: true,
    })

    expect(result).toMatchObject({ code: "aboveMaximum" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a lifetime budget is compared per remaining day, on what is still to be spent", async () => {
    const inTenDays = new Date(Date.now() + 10 * 86_400_000).toISOString()
    // 1000.00 lifetime, 300.00 spent, 10 days left
    adSets.set("200", {
      name: "Hanoi",
      lifetime: 100_000,
      remaining: 70_000,
      endTime: inTenDays,
    })
    meta.rails.current = {
      spendWarningRatio: "10",
      spendMaximums: { USD: "100" },
    }

    const over = await preview(
      AD_SET,
      change({ kind: "budget", amount: "1400" }),
    )
    const under = await preview(
      AD_SET,
      change({ kind: "budget", amount: "1300" }),
    )

    // (1400 - 300) / 10 = 110 per day > 100; (1300 - 300) / 10 = 100
    expect(over.refused).toBe("aboveMaximum")
    expect(under.refused).toBeNull()
  })

  test("a lifetime budget with no known end cannot be checked against a maximum", async () => {
    adSets.set("200", { name: "Hanoi", lifetime: 100_000, remaining: 70_000 })
    meta.rails.current = {
      spendWarningRatio: "10",
      spendMaximums: { USD: "100" },
    }

    const seen = await preview(
      AD_SET,
      change({ kind: "budget", amount: "1100" }),
    )

    expect(seen.refused).toBe("maximumUnverifiable")
  })

  test("a lifetime budget lowered below 110% of what is spent is refused with the floor", async () => {
    adSets.set("200", { name: "Hanoi", lifetime: 100_000, remaining: 70_000 })

    const low = await preview(AD_SET, change({ kind: "budget", amount: "320" }))
    const ok = await previewAndApply(
      AD_SET,
      change({ kind: "budget", amount: "330" }),
    )

    expect(low).toMatchObject({
      refused: "belowSpendFloor",
      minimumBudget: "330.00",
    })
    expect(ok.result).toMatchObject({ outcome: "updated", after: "330.00" })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      update: { lifetime_budget: "33000" },
    })
  })
})

describe("spend cap", () => {
  test("set on a campaign, read back; another level is not supported", async () => {
    const { result } = await previewAndApply(
      CAMPAIGN,
      change({ kind: "spendCap", amount: "500" }),
    )
    const adSet = await preview(
      AD_SET,
      change({ kind: "spendCap", amount: "500" }),
    )

    expect(result).toMatchObject({
      outcome: "updated",
      field: "spendCap",
      before: "none",
      after: "500.00",
    })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      update: { spend_cap: "50000" },
    })
    expect(adSet.refused).toBe("notSupported")
  })

  test("removing a cap is its own action, warns, sends Meta's removal value and reads none", async () => {
    campaigns.set("100", { name: "Spring sale", spendCap: 50_000 })
    const value = change({ kind: "removeSpendCap" })

    const seen = await preview(CAMPAIGN, value)
    const unconfirmed = await apply(CAMPAIGN, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })
    const done = await previewAndApply(CAMPAIGN, value, { confirmSpend: true })

    expect(seen).toMatchObject({ current: "500.00", warnings: ["capRemoved"] })
    expect(unconfirmed.result.code).toBe("confirmSpendRequired")
    expect(done.result).toMatchObject({
      outcome: "updated",
      before: "500.00",
      after: "none",
    })
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      update: { spend_cap: "922337203685478" },
    })
  })

  test("removing a cap that is not there is unchanged", async () => {
    const { result } = await previewAndApply(
      CAMPAIGN,
      change({ kind: "removeSpendCap" }),
    )

    expect(result).toMatchObject({ outcome: "unchanged" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("raising a cap above the warning ratio needs the confirmation", async () => {
    campaigns.set("100", { name: "Spring sale", spendCap: 50_000 })

    const seen = await preview(
      CAMPAIGN,
      change({ kind: "spendCap", amount: "1500" }),
    )

    expect(seen.warnings).toEqual(["overRatio"])
  })
})

describe("lost answers", () => {
  test("a send whose answer is lost is recovered by reading back, never by sending again", async () => {
    const value = change({ kind: "budget", amount: "60" })
    const seen = await preview(AD_SET, value)
    // The settled row of the call is not stored (the process died after the send).
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )

    await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })
    expect(changeFake.requests[0]?.state).toBe("sending")
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "sendAttempted",
    })

    await recoverAdsChangeRequests()

    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "60.00",
    })
    // Recovered, never claimed as ours.
    expect(changeFake.requests[0]?.result).toMatchObject({
      result: { outcome: "unverified", after: "60.00" },
    })
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })

  test("a daily 60 is never mistaken for a lifetime 60 when reading back", async () => {
    const value = change({ kind: "budget", amount: "60" })
    const seen = await preview(AD_SET, value)
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    let stored = 0
    adsChangeFake.settleChanges.mockImplementation((input) => {
      stored += 1
      if (stored === 2) {
        throw new Error("down")
      }
      return (store as (input: unknown) => Promise<boolean>)(input)
    })
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )
    await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })
    // The ad set was meanwhile turned into a lifetime budget of the same number.
    adSets.set("200", { name: "Hanoi", lifetime: 6000, remaining: 6000 })

    await recoverAdsChangeRequests()

    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "unknown",
      code: "writeUnconfirmed",
    })
    adsChangeFake.settleChanges.mockImplementation(store as never)
  })
})

describe("admission", () => {
  test("a call past the workspace's limit sends and claims nothing", async () => {
    const { WRITE_CALLS_PER_MINUTE } = await import(
      "../src/ads-entity-management/write-admission"
    )
    for (let call = 0; call < WRITE_CALLS_PER_MINUTE; call += 1) {
      await apply(AD_SET, change({ kind: "rename", name: "Hanoi" }))
    }

    const { result } = await apply(
      AD_SET,
      change({ kind: "rename", name: "Hanoi 2" }),
    )

    expect(result).toMatchObject({ code: "throttled" })
    expect(result.retryAfterSeconds).toBeGreaterThan(0)
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a preview of an unsupported network and the type of its answer", async () => {
    const seen: PreviewChangeOutput = await previewAdsEntityChange(
      {
        workspaceId: WORKSPACE,
        network: "tiktok",
        ...AD_SET,
        change: { kind: "rename", name: "x" },
      },
      ACTOR,
    )

    expect(seen).toMatchObject({ refused: "notSupported", previewToken: null })
  })
})

describe("hardening", () => {
  test("a preview of a lifetime budget cannot be spent on a daily budget that took its place", async () => {
    adSets.set("200", { name: "Hanoi", lifetime: 5000, remaining: 5000 })
    const value = change({ kind: "budget", amount: "60" })
    const seen = await preview(AD_SET, value)
    // Meta: the same number, now a daily budget.
    adSets.set("200", { name: "Hanoi", daily: 5000 })

    const { result } = await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })

    expect(seen.period).toBe("lifetime")
    expect(result).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("names are text: 001 renamed to 1 is sent, and a numerically equal expected name is stale", async () => {
    adSets.set("200", { name: "001", daily: 5000 })

    const stale = await apply(AD_SET, change({ kind: "rename", name: "2" }), {
      expected: "1",
    })
    const renamed = await apply(AD_SET, change({ kind: "rename", name: "1" }))

    expect(stale.result).toMatchObject({ code: "stale" })
    expect(renamed.result).toMatchObject({ outcome: "updated", after: "1" })
  })

  test("saving the rails refuses a maximum the currency cannot carry and merges the rest", async () => {
    await expect(
      setSpendGuardRails(WORKSPACE, { maximums: { USD: "100.001" } }),
    ).rejects.toThrow()
    await expect(
      setSpendGuardRails(WORKSPACE, { maximums: { VND: "100000.5" } }),
    ).rejects.toThrow()
    await expect(
      setSpendGuardRails(WORKSPACE, { maximums: { USD: "0" } }),
    ).rejects.toThrow()
    expect(meta.saveRails).not.toHaveBeenCalled()

    await setSpendGuardRails(WORKSPACE, {
      warningRatio: "3",
      maximums: { VND: "2000000", USD: null },
    })
    expect(meta.saveRails).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      warningRatio: "3",
      maximums: { VND: "2000000", USD: null },
    })
  })
})

const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) =>
  `${new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 19)}Z`

describe("schedule", () => {
  test("moves the end of an ad set: one send in Meta's ISO spelling, read back, history and inventory", async () => {
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      startTime: inDays(-3),
      endTime: inDays(10),
    })
    const at = inDays(20)

    const { seen, result } = await previewAndApply(
      AD_SET,
      change({ kind: "schedule", edge: "end", at }),
    )

    expect(seen).toMatchObject({ field: "endTime", target: at })
    expect(result).toMatchObject({
      outcome: "updated",
      field: "endTime",
      before: inDays(10),
      after: at,
    })
    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(meta.update.mock.calls[0]?.[0]).toMatchObject({
      objectId: "200",
      update: { end_time: at.replace("Z", "+0000") },
    })
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      field: "endTime",
      target: at,
      observed: at,
      state: "applied",
    })
    expect(recordFieldsInInventory).toHaveBeenCalledTimes(1)
  })

  test("moves the start of an ad set that has not started yet", async () => {
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      startTime: inDays(2),
      endTime: inDays(30),
    })
    const at = inDays(5)

    const { result } = await previewAndApply(
      AD_SET,
      change({ kind: "schedule", edge: "start", at }),
    )

    expect(result).toMatchObject({ outcome: "updated", field: "startTime" })
    expect(meta.update.mock.calls[0]?.[0].update).toEqual({
      start_time: at.replace("Z", "+0000"),
    })
  })

  test("the start of an ad set that already started is refused before anything is sent", async () => {
    adSets.set("200", { name: "Hanoi", daily: 5000, startTime: inDays(-1) })

    const seen = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "start", at: inDays(3) }),
    )

    expect(seen).toMatchObject({
      refused: "alreadyStarted",
      previewToken: null,
    })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a time in the past and an end before the start are refused", async () => {
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      startTime: inDays(2),
      endTime: inDays(30),
    })

    const past = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "end", at: inDays(-1) }),
    )
    const order = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "end", at: inDays(1) }),
    )
    const startAfterEnd = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "start", at: inDays(40) }),
    )

    expect(past.refused).toBe("scheduleInPast")
    expect(order.refused).toBe("scheduleOrder")
    expect(startAfterEnd.refused).toBe("scheduleOrder")
  })

  test("the same instant in another spelling is unchanged and sends nothing", async () => {
    const end = inDays(10)
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      startTime: inDays(-3),
      endTime: end,
    })

    const { result } = await previewAndApply(
      AD_SET,
      change({ kind: "schedule", edge: "end", at: end.replace("Z", "+00:00") }),
    )

    expect(result).toMatchObject({ outcome: "unchanged" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a lifetime budget over a shorter run is judged against the enforced maximum again", async () => {
    adSets.set("200", {
      name: "Hanoi",
      lifetime: 100_000,
      remaining: 100_000,
      startTime: inDays(-1),
      endTime: inDays(10),
    })
    meta.rails.current = {
      workspaceId: WORKSPACE,
      spendWarningRatio: null,
      spendMaximums: { USD: "150" },
    }

    const longer = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "end", at: inDays(20) }),
    )
    const shorter = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "end", at: inDays(2) }),
    )

    expect(longer.refused).toBeNull()
    expect(shorter.refused).toBe("aboveMaximum")
  })

  describe("an ad set under a campaign budget", () => {
    const withMaximum = () => {
      meta.rails.current = {
        workspaceId: WORKSPACE,
        spendWarningRatio: null,
        spendMaximums: { USD: "150" },
      }
    }
    const adSetRun = {
      name: "Hanoi",
      startTime: inDays(-1),
      endTime: inDays(10),
    }

    test("a shorter run under a campaign lifetime budget is judged against the maximum", async () => {
      campaigns.set("100", {
        name: "Spring sale",
        lifetime: 100_000,
        remaining: 100_000,
      })
      adSets.set("200", adSetRun)
      withMaximum()

      const longer = await preview(
        AD_SET,
        change({ kind: "schedule", edge: "end", at: inDays(20) }),
      )
      const shorter = await preview(
        AD_SET,
        change({ kind: "schedule", edge: "end", at: inDays(2) }),
      )

      expect(longer.refused).toBeNull()
      expect(shorter.refused).toBe("aboveMaximum")
    })

    test("a campaign daily budget does not depend on the run", async () => {
      campaigns.set("100", { name: "Spring sale", daily: 5000 })
      adSets.set("200", adSetRun)
      withMaximum()

      const shorter = await preview(
        AD_SET,
        change({ kind: "schedule", edge: "end", at: inDays(2) }),
      )

      expect(shorter.refused).toBeNull()
    })

    test("a campaign that cannot be found is unverifiable while a maximum is set, and not otherwise", async () => {
      campaigns.delete("100")
      adSets.set("200", adSetRun)
      const value = change({ kind: "schedule", edge: "end", at: inDays(2) })

      const without = await preview(AD_SET, value)
      withMaximum()
      const withIt = await preview(AD_SET, value)

      expect(without.refused).toBeNull()
      expect(withIt.refused).toBe("maximumUnverifiable")
    })
  })

  test("a lifetime budget with no known end cannot have its start moved while a maximum is set", async () => {
    adSets.set("200", {
      name: "Hanoi",
      lifetime: 1_000_000,
      remaining: 1_000_000,
      startTime: inDays(2),
    })
    meta.rails.current = {
      workspaceId: WORKSPACE,
      spendWarningRatio: null,
      spendMaximums: { USD: "100" },
    }

    const seen = await preview(
      AD_SET,
      change({ kind: "schedule", edge: "start", at: inDays(5) }),
    )

    expect(seen.refused).toBe("maximumUnverifiable")
  })

  test("a schedule change needs a preview token and only fits an ad set", async () => {
    adSets.set("200", { name: "Hanoi", daily: 5000, startTime: inDays(-3) })
    const value = change({
      kind: "schedule",
      edge: "end",
      at: inDays(9),
    })

    const noToken = await apply(AD_SET, value, { expected: "none" })
    const onCampaign = await preview(CAMPAIGN, value)

    expect(noToken.result).toMatchObject({ code: "previewRequired" })
    expect(onCampaign.refused).toBe("notSupported")
    expect(meta.update).not.toHaveBeenCalled()
  })
})

describe("bid", () => {
  beforeEach(() => {
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      bidMinor: 200,
      bidStrategy: "LOWEST_COST_WITH_BID_CAP",
    })
  })

  test("changes the bid cap of an ad set: one send in minor units, read back", async () => {
    const { seen, result } = await previewAndApply(
      AD_SET,
      change({ kind: "bid", amount: "2.50" }),
    )

    expect(seen).toMatchObject({
      field: "bidAmount",
      current: "2.00",
      target: "2.50",
    })
    expect(result).toMatchObject({
      outcome: "updated",
      field: "bidAmount",
      before: "2.00",
      after: "2.50",
    })
    expect(meta.update.mock.calls[0]?.[0].update).toEqual({
      bid_amount: "250",
    })
  })

  test("a raise far above the bid now needs the person's confirmation", async () => {
    const value = change({ kind: "bid", amount: "9.00" })

    const seen = await preview(AD_SET, value)
    const unconfirmed = await apply(AD_SET, value, {
      expected: seen.current ?? undefined,
      previewToken: seen.previewToken ?? undefined,
    })
    const again = await previewAndApply(AD_SET, value, { confirmSpend: true })

    expect(seen.warnings).toEqual(["overRatio"])
    expect(unconfirmed.result).toMatchObject({ code: "confirmSpendRequired" })
    expect(again.result).toMatchObject({ outcome: "updated", after: "9.00" })
  })

  test("only a bid cap or cost cap that exists can change", async () => {
    adSets.set("200", { name: "Hanoi", daily: 5000 })
    const none = await preview(AD_SET, change({ kind: "bid", amount: "2" }))
    adSets.set("200", {
      name: "Hanoi",
      daily: 5000,
      bidMinor: 200,
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    })
    const uncapped = await preview(AD_SET, change({ kind: "bid", amount: "2" }))
    const onCampaign = await preview(
      CAMPAIGN,
      change({ kind: "bid", amount: "2" }),
    )

    expect(none.refused).toBe("bidNotApplicable")
    expect(uncapped.refused).toBe("bidNotApplicable")
    expect(onCampaign.refused).toBe("notSupported")
  })

  test("with campaign budget optimization the campaign's strategy decides", async () => {
    adSets.set("200", { name: "Hanoi", bidMinor: 200 })
    campaigns.set("100", { name: "Spring sale", daily: 9000 })
    const withoutCap = await preview(
      AD_SET,
      change({ kind: "bid", amount: "2.20" }),
    )
    mocks.campaigns.mockImplementation(() =>
      Promise.resolve({
        ...listOf(campaigns),
        data: listOf(campaigns).data.map((row) => ({
          ...row,
          bidStrategy: "COST_CAP",
        })),
      }),
    )
    const capped = await preview(
      AD_SET,
      change({ kind: "bid", amount: "2.20" }),
    )

    expect(withoutCap.refused).toBe("bidNotApplicable")
    expect(capped.refused).toBeNull()
  })

  test("more decimals than the currency carries is refused, never rounded", async () => {
    const seen = await preview(AD_SET, change({ kind: "bid", amount: "2.505" }))

    expect(seen.refused).toBe("invalidAmount")
    expect(meta.update).not.toHaveBeenCalled()
  })
})
