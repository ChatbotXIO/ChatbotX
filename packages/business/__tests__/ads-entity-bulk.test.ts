import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  changeFake,
  recordFieldsInInventory,
  resetAdsChangeFake,
} from "./helpers/ads-change-fake"
import {
  account,
  mocks,
  resetAdsReportMocks,
  sourcesOf,
} from "./helpers/ads-report-harness"

// ---------------------------------------------------------------------------
// ads.previewBulkChange / ads.bulkUpdateEntities for Meta (Stage 3 PR 15):
// up to 50 objects through the whole write pipeline (one claim, one history
// row per object, one send per object under its slot, read-back, recovery),
// against the shared report fakes.
// ---------------------------------------------------------------------------

const meta = vi.hoisted(() => ({
  update: vi.fn(),
  audit: vi.fn(),
  rails: { current: null as null | Record<string, unknown> },
  saveRails: vi.fn(),
}))

// The 24-hour ledger of a raise is covered on a real database in integration/ads-activation-guard-db.test.ts.
vi.mock("../src/ads-entity-management/activation", () => ({
  checkRaise: async () => null,
  countRaise: async () => ({
    kind: "counted",
    guard: { kind: "proceed", counted: [] },
  }),
  settleActivation: async () => undefined,
  releaseActivation: async () => undefined,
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

import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import {
  previewAdsBulkChange,
  recoverAdsChangeRequests,
  updateAdsBulkEntities,
} from "../src/ads-entity-management"
import { bulkInputPartsOf } from "../src/ads-entity-management/entity-bulk-preview"
import type {
  BulkOperation,
  BulkRow,
  PreviewBulkChangeOutput,
} from "../src/ads-entity-management/entity-bulk-schema"
import {
  BULK_UPDATE_PROCEDURE,
  previewBulkChangeInputSchema,
} from "../src/ads-entity-management/entity-bulk-schema"
import { issuePreviewToken } from "../src/ads-entity-management/preview-token"

const WORKSPACE = "1"
const ACTOR = { via: "token", credentialId: "api-token:1" } as const

type Raw = {
  name: string
  daily?: number
  lifetime?: number
  remaining?: number
  startTime?: string
  endTime?: string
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
    spendCapMinor: null,
    campaignId: "100",
    startTime: raw.startTime ?? null,
    endTime: raw.endTime ?? null,
    bidStrategy: null,
    bidAmountMinor: null,
  })),
  truncated: false,
})

const applyUpdate = (input: {
  objectId: string
  update: Record<string, string>
}) => {
  const raw = campaigns.get(input.objectId) ?? adSets.get(input.objectId)
  if (raw) {
    const { name, daily_budget, lifetime_budget, end_time } = input.update
    if (name !== undefined) {
      raw.name = name
    }
    if (daily_budget !== undefined) {
      raw.daily = Number(daily_budget)
    }
    if (lifetime_budget !== undefined) {
      raw.lifetime = Number(lifetime_budget)
    }
    if (end_time !== undefined) {
      raw.endTime = new Date(end_time).toISOString()
    }
  }
  return Promise.resolve()
}

const idsFrom = (first: number, count: number) =>
  Array.from({ length: count }, (_, index) => String(first + index))

const AD_SETS_50 = idsFrom(300, 50)

const previewOf = (
  ids: string[],
  operation: BulkOperation,
  level: "campaign" | "adSet" | "ad" = "adSet",
) =>
  previewAdsBulkChange(
    { workspaceId: WORKSPACE, network: "meta", level, ids, operation },
    ACTOR,
  )

type ApplyExtra = {
  confirmSpend?: boolean
  level?: "campaign" | "adSet" | "ad"
}
const applyRows = (
  rows: BulkRow[],
  previewToken: string | null,
  extra: ApplyExtra = {},
  options: Parameters<typeof updateAdsBulkEntities>[2] = {},
) =>
  updateAdsBulkEntities(
    {
      workspaceId: WORKSPACE,
      network: "meta",
      level: extra.level ?? "adSet",
      rows,
      previewToken: previewToken ?? "none",
      confirmSpend: extra.confirmSpend,
    },
    ACTOR,
    options,
  )

const rowsOf = (seen: PreviewBulkChangeOutput) =>
  Object.fromEntries(seen.rows.map((row) => [row.id, row]))

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  recordFieldsInInventory.mockClear()
  meta.audit.mockReset().mockResolvedValue(true)
  meta.rails.current = null
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  campaigns.clear()
  adSets.clear()
  campaigns.set("100", { name: "Spring sale" })
  for (const id of AD_SETS_50) {
    adSets.set(id, { name: `Set ${id}`, daily: 5000 })
  }
  mocks.campaigns.mockImplementation(() => Promise.resolve(listOf(campaigns)))
  mocks.adSets.mockImplementation(() => Promise.resolve(listOf(adSets)))
  mocks.inventory.mockResolvedValue({ data: [], truncated: false })
  meta.update.mockReset().mockImplementation(applyUpdate)
})

describe("preview", () => {
  test("a budget percentage is worked out per row from what each holds now, rounded half up to the currency's unit", async () => {
    adSets.set("300", { name: "Set 300", daily: 5000 })
    adSets.set("301", { name: "Set 301", daily: 3333 })
    adSets.set("302", {
      name: "Set 302",
      lifetime: 100_000,
      remaining: 100_000,
    })

    const seen = await previewOf(["300", "301", "302"], {
      kind: "changeBudgetPercent",
      percent: "-20",
    })

    const rows = rowsOf(seen)
    expect(rows["300"]).toMatchObject({
      current: "50.00",
      target: "40.00",
      period: "daily",
      refused: null,
    })
    expect(rows["301"]).toMatchObject({ current: "33.33", target: "26.66" })
    expect(rows["302"]).toMatchObject({
      current: "1000.00",
      target: "800.00",
      period: "lifetime",
    })
    expect(
      seen.applicable.map(({ id, change, expected }) => [id, change, expected]),
    ).toEqual([
      ["300", { kind: "budget", amount: "40.00" }, "50.00"],
      ["301", { kind: "budget", amount: "26.66" }, "33.33"],
      ["302", { kind: "budget", amount: "800.00" }, "1000.00"],
    ])
    expect(seen.previewToken).toEqual(expect.any(String))
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("rename with the name token, find and replace, and a name that cannot be", async () => {
    adSets.set("300", { name: "Hanoi" })
    adSets.set("301", { name: "Saigon Spring" })
    adSets.set("302", { name: "x".repeat(399) })

    const template = rowsOf(
      await previewOf(["300", "301", "302"], {
        kind: "rename",
        template: "Q1 - {name}",
      }),
    )
    const replace = rowsOf(
      await previewOf(["300", "301"], {
        kind: "findReplace",
        find: "Spring",
        replace: "Summer",
      }),
    )

    expect(template["300"]).toMatchObject({
      current: "Hanoi",
      target: "Q1 - Hanoi",
    })
    expect(template["302"]).toMatchObject({
      refused: "invalidTarget",
      warnings: [],
    })
    expect(replace["301"]).toMatchObject({ target: "Saigon Summer" })
    // Nothing to replace: already at its target, not offered, no refusal.
    expect(replace["300"]).toMatchObject({
      current: "Hanoi",
      target: "Hanoi",
      refused: null,
    })
  })

  test("names are literal text: dollar sequences in a name or a replacement are never read as patterns", async () => {
    adSets.set("300", { name: "Save $$ today" })
    adSets.set("301", { name: "Spring sale" })

    const template = rowsOf(
      await previewOf(["300"], { kind: "rename", template: "Q1 - {name}" }),
    )
    const replace = rowsOf(
      await previewOf(["301"], {
        kind: "findReplace",
        find: "Spring",
        replace: "$& $1",
      }),
    )

    adSets.set("302", { name: "  Evergreen  " })
    const untouched = rowsOf(
      await previewOf(["302"], {
        kind: "findReplace",
        find: "Spring",
        replace: "Summer",
      }),
    )
    // A name the replacement does not match is never rewritten (not even trimmed) and is not offered.
    expect(untouched["302"]).toMatchObject({
      current: "  Evergreen  ",
      target: "  Evergreen  ",
      refused: null,
    })

    expect(template["300"]?.target).toBe("Q1 - Save $$ today")
    expect(replace["301"]?.target).toBe("$& $1 sale")
  })

  test("a schedule shift moves each ad set's edge from its own time; no end time has nothing to move from", async () => {
    const end = Date.now() + 10 * 86_400_000
    adSets.set("300", {
      name: "A",
      daily: 5000,
      endTime: new Date(end).toISOString(),
    })
    adSets.set("301", { name: "B", daily: 5000 })

    const seen = await previewOf(["300", "301"], {
      kind: "shiftSchedule",
      edge: "end",
      days: 2,
      hours: 3,
    })

    const rows = rowsOf(seen)
    expect(rows["300"]?.target).toBe(
      `${new Date(end + (2 * 24 + 3) * 3_600_000).toISOString().slice(0, 19)}Z`,
    )
    expect(rows["301"]).toMatchObject({ refused: "invalidTarget" })
    expect(seen.applicable.map((row) => row.id)).toEqual(["300"])
  })

  test("an ad set whose budget sits on its campaign is refused, so a shared campaign budget is edited once, through the campaign", async () => {
    campaigns.set("100", { name: "Spring sale", daily: 20_000 })
    adSets.set("300", { name: "No budget of its own" })

    const adSetLevel = await previewOf(["300"], {
      kind: "setBudget",
      amount: "300",
    })
    const campaignLevel = await previewOf(
      ["100"],
      { kind: "setBudget", amount: "300" },
      "campaign",
    )

    expect(adSetLevel.rows[0]).toMatchObject({ refused: "budgetOnCampaign" })
    expect(adSetLevel).toMatchObject({ applicable: [], previewToken: null })
    expect(campaignLevel.applicable).toHaveLength(1)
  })

  test("another network refuses every row; a missing object is a row refusal, the others go on", async () => {
    const google = await previewAdsBulkChange(
      {
        workspaceId: WORKSPACE,
        network: "google",
        level: "adSet",
        ids: ["1"],
        operation: { kind: "rename", template: "x" },
      },
      ACTOR,
    )
    const seen = await previewOf(["300", "999"], {
      kind: "rename",
      template: "{name}!",
    })

    expect(google.rows[0]).toMatchObject({ refused: "notSupported" })
    expect(rowsOf(seen)["999"]).toMatchObject({ refused: "notFound" })
    expect(seen.applicable.map((row) => row.id)).toEqual(["300"])
  })
})

describe("input", () => {
  test("ids are unique and at most 50, a shift moves by something, a percentage stays between -90 and 1000", () => {
    const base = { network: "meta", level: "adSet" } as const
    const check = (ids: string[], operation: unknown) =>
      previewBulkChangeInputSchema.safeParse({ ...base, ids, operation })
        .success

    expect(check(["1", "1"], { kind: "rename", template: "{name}" })).toBe(
      false,
    )
    expect(check(idsFrom(1, 51), { kind: "rename", template: "{name}" })).toBe(
      false,
    )
    expect(check(idsFrom(1, 50), { kind: "rename", template: "{name}" })).toBe(
      true,
    )
    expect(
      check(["1"], { kind: "shiftSchedule", edge: "end", days: 0, hours: 0 }),
    ).toBe(false)
    expect(
      check(["1"], { kind: "shiftSchedule", edge: "end", hours: -2 }),
    ).toBe(true)
    expect(
      check(["1"], { kind: "changeBudgetPercent", percent: "-90.01" }),
    ).toBe(false)
    expect(check(["1"], { kind: "changeBudgetPercent", percent: "1000" })).toBe(
      true,
    )
    expect(
      check(["1"], { kind: "changeBudgetPercent", percent: "10.555" }),
    ).toBe(false)
  })
})

describe("apply", () => {
  test("50 rows with mixed vendor errors: each row has its own outcome, nothing rolls back, one request holds 50 history rows", async () => {
    const seen = await previewOf(AD_SETS_50, {
      kind: "setBudget",
      amount: "60",
    })
    expect(seen.applicable).toHaveLength(50)
    // 5 rows go stale after the preview (someone changed them), 5 are refused by Meta, 5 time out.
    for (const id of idsFrom(300, 5)) {
      adSets.set(id, { name: `Set ${id}`, daily: 5500 })
    }
    const refusedIds = new Set(idsFrom(305, 5))
    const lostIds = new Set(idsFrom(310, 5))
    meta.update.mockImplementation(
      (input: { objectId: string; update: Record<string, string> }) => {
        if (refusedIds.has(input.objectId)) {
          return Promise.reject(
            new FacebookAdsException("Invalid parameter", 400, 100),
          )
        }
        if (lostIds.has(input.objectId)) {
          return Promise.reject(new Error("socket hang up"))
        }
        return applyUpdate(input)
      },
    )

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results).toHaveLength(50)
    expect(results.map((result) => result.id)).toEqual(AD_SETS_50)
    const byId = Object.fromEntries(
      results.map((result) => [result.id, result]),
    )
    for (const id of idsFrom(300, 5)) {
      expect(byId[id]).toMatchObject({ outcome: "rejected", code: "stale" })
    }
    for (const id of refusedIds) {
      expect(byId[id]).toMatchObject({
        outcome: "rejected",
        code: "providerRejected",
      })
    }
    for (const id of lostIds) {
      expect(byId[id]).toMatchObject({ outcome: "unverified" })
    }
    expect(
      results.filter((result) => result.outcome === "updated"),
    ).toHaveLength(35)
    // Stale rows were never sent; the 45 others were sent once each.
    expect(meta.update).toHaveBeenCalledTimes(45)
    const [request] = changeFake.requests
    expect(changeFake.requests).toHaveLength(1)
    expect(request?.state).toBe("done")
    expect(request?.rows.size).toBe(50)
    expect(request?.rows.get(0)).toMatchObject({
      state: "rejected",
      code: "stale",
    })
    expect(request?.rows.get(49)).toMatchObject({ state: "applied" })
    expect(request?.result).toMatchObject({ results: expect.any(Array) })
    expect(meta.audit).toHaveBeenCalledTimes(50)
    // The 35 updated rows keep their new budget: a refused row did not undo them.
    expect(adSets.get("320")?.daily).toBe(6000)
  })

  test("two rows that write the same value are refused and never sent twice; equal changes send the first only", async () => {
    const rows: BulkRow[] = [
      {
        id: "300",
        change: { kind: "budget", amount: "60" },
        expected: "50.00",
      },
      {
        id: "300",
        change: { kind: "budget", amount: "70" },
        expected: "50.00",
      },
      {
        id: "301",
        change: { kind: "budget", amount: "60" },
        expected: "50.00",
      },
      {
        id: "301",
        change: { kind: "budget", amount: "60" },
        expected: "50.00",
      },
      { id: "302", change: { kind: "rename", name: "A" }, expected: "Set 302" },
      {
        id: "302",
        change: { kind: "budget", amount: "60" },
        expected: "50.00",
      },
    ]
    const token = await issuePreviewToken({
      workspaceId: WORKSPACE,
      actor: ACTOR,
      procedure: BULK_UPDATE_PROCEDURE,
      inputParts: bulkInputPartsOf("meta", "adSet", rows),
    })

    const { results } = await applyRows(rows, token)

    expect(results.map((result) => result.code ?? result.outcome)).toEqual([
      "conflictingTargets",
      "conflictingTargets",
      "updated",
      "conflictingTargets",
      "updated",
      // Another field of an object sent a moment ago: Meta's own one change per object every 30 seconds.
      "tooSoon",
    ])
    expect(meta.update).toHaveBeenCalledTimes(2)
    expect(adSets.get("300")?.daily).toBe(5000)
  })

  test("the guard rails are read again for every row: a maximum lowered while the batch runs stops the rows after it", async () => {
    const seen = await previewOf(["300", "301", "302"], {
      kind: "setBudget",
      amount: "60",
    })
    meta.update.mockImplementation(
      (input: { objectId: string; update: Record<string, string> }) => {
        meta.rails.current = {
          spendWarningRatio: null,
          spendMaximums: { USD: "55" },
        }
        return applyUpdate(input)
      },
    )

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results.map((result) => result.code ?? result.outcome)).toEqual([
      "updated",
      "aboveMaximum",
      "aboveMaximum",
    ])
    expect(meta.update).toHaveBeenCalledTimes(1)
  })

  test("when the stored rows cannot be read after the sends, the answer is what this call saw, never 'not sent'", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "setBudget",
      amount: "60",
    })
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    adsChangeFake.finishRequestFromRows.mockRejectedValueOnce(new Error("down"))
    adsChangeFake.listChangesOfRequest.mockRejectedValueOnce(new Error("down"))

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results.map((result) => result.outcome)).toEqual([
      "updated",
      "updated",
    ])
    expect(meta.update).toHaveBeenCalledTimes(2)
  })

  test("a row that fails after its send keeps its stored outcome and the others still run", async () => {
    const seen = await previewOf(["300", "301", "302"], {
      kind: "setBudget",
      amount: "60",
    })
    meta.audit
      .mockRejectedValueOnce(new Error("queue down"))
      .mockResolvedValue(true)
    recordFieldsInInventory.mockRejectedValueOnce(new Error("db down"))

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results.map((result) => result.outcome)).toEqual([
      "updated",
      "updated",
      "updated",
    ])
    expect(meta.update).toHaveBeenCalledTimes(3)
    expect(changeFake.requests[0]?.state).toBe("done")
  })

  test("every bulk needs the preview token, a rename too; a used or foreign token refuses every row and sends nothing", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "rename",
      template: "{name}!",
    })
    const missing = await applyRows(seen.applicable, null)
    const first = await applyRows(seen.applicable, seen.previewToken)
    const reused = await applyRows(seen.applicable, seen.previewToken)
    const other = await previewOf(["300", "301"], {
      kind: "rename",
      template: "{name}?",
    })
    const foreign = await applyRows(seen.applicable, other.previewToken)

    expect(
      missing.results.every((result) => result.code === "previewRequired"),
    ).toBe(true)
    expect(first.results.every((result) => result.outcome === "updated")).toBe(
      true,
    )
    expect(
      reused.results.every((result) => result.code === "previewRequired"),
    ).toBe(true)
    expect(
      foreign.results.every((result) => result.code === "previewRequired"),
    ).toBe(true)
    expect(meta.update).toHaveBeenCalledTimes(2)
  })

  test("a budget row is judged like a single change: the enforced maximum refuses the row it would pass and a warning needs the confirmation, per row", async () => {
    adSets.set("300", { name: "A", daily: 5000 })
    adSets.set("301", { name: "B", daily: 5000 })
    const seen = await previewOf(["300", "301"], {
      kind: "setBudget",
      amount: "120",
    })
    // The maximum is judged again on the live read; the ratio warning is per row.
    expect(rowsOf(seen)["300"]?.warnings).toEqual(["overRatio"])
    const needsConfirmation = await applyRows(
      seen.applicable,
      seen.previewToken,
    )
    const again = await previewOf(["300", "301"], {
      kind: "setBudget",
      amount: "120",
    })
    meta.rails.current = {
      spendWarningRatio: null,
      spendMaximums: { USD: "100" },
    }
    const overMaximum = await applyRows(again.applicable, again.previewToken, {
      confirmSpend: true,
    })

    expect(needsConfirmation.results.map((result) => result.code)).toEqual([
      "confirmSpendRequired",
      "confirmSpendRequired",
    ])
    expect(overMaximum.results.map((result) => result.code)).toEqual([
      "aboveMaximum",
      "aboveMaximum",
    ])
    expect(meta.update).not.toHaveBeenCalled()

    meta.rails.current = null
    const third = await previewOf(["300", "301"], {
      kind: "setBudget",
      amount: "120",
    })
    const confirmed = await applyRows(third.applicable, third.previewToken, {
      confirmSpend: true,
    })
    expect(confirmed.results.map((result) => result.outcome)).toEqual([
      "updated",
      "updated",
    ])
  })

  test("a preview that settled a daily budget cannot be spent on a lifetime budget that took its place", async () => {
    const seen = await previewOf(["300"], { kind: "setBudget", amount: "60" })
    adSets.set("300", { name: "Set 300", lifetime: 5000, remaining: 5000 })

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results[0]).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
  })
})

describe("idempotency and recovery", () => {
  test("the same key with the same rows answers with the stored result and sends nothing again", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "rename",
      template: "{name}!",
    })
    const first = await applyRows(
      seen.applicable,
      seen.previewToken,
      {},
      { idempotencyKey: "k1" },
    )
    // The token is spent, yet a retry of the same call is a replay, not a refusal.
    const second = await applyRows(
      seen.applicable,
      seen.previewToken,
      {},
      { idempotencyKey: "k1" },
    )

    expect(second).toEqual(first)
    expect(meta.update).toHaveBeenCalledTimes(2)
    expect(changeFake.requests).toHaveLength(1)
  })

  test("the same key with other rows is refused as reused", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "rename",
      template: "{name}!",
    })
    await applyRows(
      seen.applicable,
      seen.previewToken,
      {},
      { idempotencyKey: "k2" },
    )
    const [onlyFirst] = seen.applicable

    await expect(
      applyRows(
        onlyFirst ? [onlyFirst] : [],
        "token",
        {},
        { idempotencyKey: "k2" },
      ),
    ).rejects.toMatchObject({ code: "idempotencyKeyReused" })
  })

  test("a retry while the first call still runs is told so; the objects are changed once", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "rename",
      template: "{name}!",
    })
    const calls = await Promise.allSettled([
      applyRows(
        seen.applicable,
        seen.previewToken,
        {},
        { idempotencyKey: "k3" },
      ),
      applyRows(
        seen.applicable,
        seen.previewToken,
        {},
        { idempotencyKey: "k3" },
      ),
    ])

    expect(calls.filter((call) => call.status === "fulfilled")).toHaveLength(1)
    const [rejected] = calls.filter((call) => call.status === "rejected")
    expect(rejected).toMatchObject({
      reason: { code: "idempotencyKeyConflict" },
    })
    expect(meta.update).toHaveBeenCalledTimes(2)
  })

  test("a call lost after a send is closed by reading the objects back, and never sends again", async () => {
    const seen = await previewOf(["300", "301", "302"], {
      kind: "setBudget",
      amount: "60",
    })
    const { adsChangeFake } = await import("./helpers/ads-change-fake")
    const store = adsChangeFake.settleChanges.getMockImplementation()
    // Row 1's outcome row is never stored (the process died after its send); nothing closes the request.
    adsChangeFake.settleChanges.mockImplementation(
      (input: { rows: { rowIndex: number; code: string | null }[] }) => {
        const [row] = input.rows
        if (row?.rowIndex === 1 && row.code !== "sendAttempted") {
          throw new Error("down")
        }
        return (store as (input: unknown) => Promise<boolean>)(input)
      },
    )
    adsChangeFake.finishRequestFromRows.mockImplementationOnce(() =>
      Promise.resolve(null),
    )

    const answer = await applyRows(seen.applicable, seen.previewToken)

    expect(changeFake.requests[0]?.state).toBe("sending")
    expect(answer.results[1]).toMatchObject({ outcome: "unverified" })
    adsChangeFake.settleChanges.mockImplementation(store as never)
    await recoverAdsChangeRequests()

    expect(meta.update).toHaveBeenCalledTimes(3)
    expect(changeFake.requests[0]?.state).toBe("done")
    expect(changeFake.requests[0]?.rows.get(1)).toMatchObject({
      state: "applied",
      code: "recovered",
      observed: "60.00",
    })
    expect(changeFake.requests[0]?.result).toMatchObject({
      results: [
        { outcome: "updated" },
        { outcome: "unverified", after: "60.00" },
        { outcome: "updated" },
      ],
    })
  })

  test("a call the recovery job took over can no longer send the rows it had not reached", async () => {
    const seen = await previewOf(["300", "301"], {
      kind: "setBudget",
      amount: "60",
    })
    changeFake.afterClaim = (request) => {
      request.attempts = 1
    }

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results.map((result) => result.code)).toEqual([
      "providerUnavailable",
      "providerUnavailable",
    ])
    expect(meta.update).not.toHaveBeenCalled()
    changeFake.afterClaim = null
  })

  test("a send that times out leaves the row unknown, not failed, and is never retried", async () => {
    const seen = await previewOf(["300"], { kind: "setBudget", amount: "60" })
    meta.update.mockImplementation(
      (input: { objectId: string; update: Record<string, string> }) =>
        // Meta applied it, the answer was lost.
        applyUpdate(input).then(() => Promise.reject(new Error("timeout"))),
    )

    const { results } = await applyRows(seen.applicable, seen.previewToken)

    expect(results[0]).toMatchObject({ outcome: "unverified", after: "60.00" })
    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(changeFake.requests[0]?.rows.get(0)).toMatchObject({
      state: "applied",
      code: "unattributed",
    })
  })
})

describe("admission", () => {
  test("a call past the workspace's limit refuses every row and claims nothing", async () => {
    const { WRITE_CALLS_PER_MINUTE } = await import(
      "../src/ads-entity-management/write-admission"
    )
    for (let call = 0; call < WRITE_CALLS_PER_MINUTE; call += 1) {
      await previewOf(["300"], { kind: "rename", template: "{name}" })
    }

    const seen = await previewOf(["300"], {
      kind: "rename",
      template: "{name}!",
    })
    const { results } = await applyRows(
      [
        {
          id: "300",
          change: { kind: "rename", name: "x" },
          expected: "Set 300",
        },
      ],
      "token",
    )

    expect(seen.rows[0]).toMatchObject({ refused: "throttled" })
    expect(results[0]).toMatchObject({ code: "throttled" })
    expect(changeFake.requests).toHaveLength(0)
    expect(meta.update).not.toHaveBeenCalled()
  })
})
