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
import {
  adsStagedChangeFake,
  adsStagedChangeModule,
  resetStagedFake,
  stagedFake,
} from "./helpers/ads-staged-change-fake"

// ---------------------------------------------------------------------------
// Draft changes a second person confirms (Stage 3 PR 21): the approval policy's
// gate in every write function, staging, approving, rejecting, expiring, on the
// production path (claim, intent row, one send, read-back, history) against the
// shared report fakes and an in-memory staged-change repository. The SQL
// transitions themselves are tested on a database in
// packages/database/__tests__/integration/ads-staged-change-repository.test.ts.
// ---------------------------------------------------------------------------

const meta = vi.hoisted(() => ({
  update: vi.fn(),
  remove: vi.fn(),
  children: vi.fn(),
  audit: vi.fn(),
  rails: { current: null as null | Record<string, unknown> },
  saveRails: vi.fn(),
  upsertSettings: vi.fn(),
  countRaise: vi.fn(async (..._args: unknown[]) => ({
    kind: "counted",
    guard: { kind: "proceed", counted: [] },
  })),
  releaseActivation: vi.fn(async (..._args: unknown[]) => undefined),
  labels: vi.fn(),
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
vi.mock(
  "@chatbotx.io/database/repositories/ads-staged-change",
  () => adsStagedChangeModule,
)
vi.mock("@chatbotx.io/database/repositories/ads-settings", () => ({
  adsSettingsRepository: {
    findSettings: vi.fn(() => Promise.resolve(meta.rails.current)),
    upsertSettings: meta.upsertSettings,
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
  const original =
    await importOriginal<typeof import("@chatbotx.io/database/repositories")>()
  return {
    ...original,
    conversionEventRepository: { findIntegrationsByInboxIds: fakes.inboxes },
    workspaceRepository: { listTimezones: fakes.workspaceTimezones },
    advertisingTreeRepository: {
      ...(
        original as {
          advertisingTreeRepository: Record<string, unknown>
        }
      ).advertisingTreeRepository,
      countChildrenOfObject: meta.children,
    },
    advertisingInventoryRepository: {
      ...(
        original as {
          advertisingInventoryRepository: Record<string, unknown>
        }
      ).advertisingInventoryRepository,
      findObjectLabels: meta.labels,
    },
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
  deleteObject: meta.remove,
}))

import { ADS_STAGED_CHANGE_TTL_DAYS } from "@chatbotx.io/database/partials"
import {
  decideAdsStagedChange,
  deleteAdsEntity,
  getApprovalPolicy,
  listAdsStagedChanges,
  previewAdsBulkChange,
  previewAdsEntityChange,
  previewDeleteAdsEntity,
  runStagedChangeHousekeeping,
  setApprovalPolicy,
  stageAdsChange,
  updateAdsBulkEntities,
  updateAdsEntity,
  updateAdsEntityStatus,
} from "../src/ads-entity-management"
import type { StageChangeInput } from "../src/ads-entity-management/approval-schema"

const WORKSPACE = "1"
const PROPOSER = {
  via: "token",
  credentialId: "account-token:1",
  personId: "1",
} as const
// Approvers name their person (an MCP client or an account token); a plain workspace token cannot approve.
const APPROVER = {
  via: "token",
  credentialId: "account-token:2",
  personId: "2",
} as const
const OTHER_APPROVER = {
  via: "token",
  credentialId: "account-token:3",
  personId: "3",
} as const
const MEMBER = { via: "builder", userId: "77" } as const
const ADMIN = { canAdmin: true, canWriteAds: true }
const NOT_ADMIN = { canAdmin: false, canWriteAds: true }
const READ_ONLY = { canAdmin: false, canWriteAds: false }

type Raw = {
  name: string
  daily?: number
  startTime?: string
  endTime?: string
}
const campaigns = new Map<string, Raw>()
const adSets = new Map<string, Raw>()

const listOf = (objects: Map<string, Raw>) => ({
  data: [...objects].map(([id, raw]) => ({
    id,
    name: raw.name,
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
    issues: [],
    budget:
      raw.daily === undefined
        ? null
        : { period: "daily", amountMinor: raw.daily, remainingMinor: null },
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
    if (input.update.name !== undefined) {
      raw.name = input.update.name
    }
    if (input.update.daily_budget !== undefined) {
      raw.daily = Number(input.update.daily_budget)
    }
  }
  return Promise.resolve()
}

const AD_SET = { level: "adSet", id: "200" } as const
const CAMPAIGN = { level: "campaign", id: "100" } as const

const setPolicy = (...requiredFor: ("money" | "delete")[]) => {
  meta.rails.current = { approvalRequiredFor: requiredFor }
}

type BudgetTarget = { level: "campaign" | "adSet" | "ad"; id: string }

/** The proposer's two steps: preview the budget change, then the input a direct call (or a staging) takes. */
async function budgetInput(
  target: BudgetTarget,
  amount: string,
  actor: typeof PROPOSER | typeof MEMBER = PROPOSER,
) {
  const change = { kind: "budget", amount } as const
  const seen = await previewAdsEntityChange(
    { workspaceId: WORKSPACE, network: "meta", ...target, change },
    actor,
  )
  return {
    network: "meta",
    ...target,
    change,
    expected: seen.current ?? undefined,
    previewToken: seen.previewToken ?? undefined,
  } as const
}

const directBudget = (input: Awaited<ReturnType<typeof budgetInput>>) =>
  updateAdsEntity({ workspaceId: WORKSPACE, ...input }, PROPOSER)

const stageUpdate = (
  input: Awaited<ReturnType<typeof budgetInput>>,
  actor: Parameters<typeof stageAdsChange>[1] = PROPOSER,
  caller = NOT_ADMIN,
) =>
  stageAdsChange(
    {
      workspaceId: WORKSPACE,
      operation: "updateEntity",
      input,
    } as StageChangeInput & { workspaceId: string },
    actor,
    caller,
  )

const decide = (
  id: string,
  decision: "approve" | "reject",
  actor: Parameters<typeof decideAdsStagedChange>[1] = APPROVER,
  caller: { canAdmin: boolean } = NOT_ADMIN,
  extra: { confirmSpend?: boolean } = {},
) =>
  decideAdsStagedChange(
    { workspaceId: WORKSPACE, id, decision, ...extra },
    actor,
    caller,
  )

/** A budget raise staged by the proposer: its id. */
async function stagedRaise(amount = "60") {
  setPolicy("money")
  const staged = await stageUpdate(await budgetInput(AD_SET, amount))
  expect(staged).toMatchObject({ state: "pending", refused: null })
  return staged.id as string
}

beforeEach(() => {
  resetAdsReportMocks()
  resetAdsChangeFake()
  resetStagedFake()
  recordFieldsInInventory.mockClear()
  meta.labels.mockReset().mockResolvedValue(new Map())
  meta.audit.mockReset().mockResolvedValue(true)
  meta.rails.current = null
  meta.upsertSettings.mockReset()
  mocks.sources.current = sourcesOf({ accounts: [account("act_1")] })
  campaigns.clear()
  adSets.clear()
  campaigns.set("100", { name: "Spring sale" })
  adSets.set("200", { name: "Hanoi", daily: 5000 })
  mocks.campaigns.mockImplementation(() => Promise.resolve(listOf(campaigns)))
  mocks.adSets.mockImplementation(() => Promise.resolve(listOf(adSets)))
  mocks.inventory.mockResolvedValue({ data: [], truncated: false })
  meta.update.mockReset().mockImplementation(applyUpdate)
  meta.children.mockReset().mockResolvedValue({ adSets: 2, ads: 3 })
  meta.remove.mockReset().mockImplementation((input: { objectId: string }) => {
    campaigns.delete(input.objectId)
    return Promise.resolve({ isSuccess: true })
  })
})

describe("the policy is off", () => {
  test("every direct call works as before and nothing is staged", async () => {
    const result = await directBudget(await budgetInput(AD_SET, "60"))

    expect(result.result).toMatchObject({ outcome: "updated", after: "60.00" })
    expect(stagedFake.rows).toHaveLength(0)
  })

  test("staging a change the policy does not cover is refused: call it directly", async () => {
    const staged = await stageUpdate(await budgetInput(AD_SET, "60"))

    expect(staged).toMatchObject({ id: null, refused: "approvalNotRequired" })
    expect(stagedFake.rows).toHaveLength(0)
  })
})

describe("direct calls under the money policy", () => {
  beforeEach(() => setPolicy("money"))

  test("a budget raise is refused before anything is claimed or sent, and keeps its preview token for staging", async () => {
    const input = await budgetInput(AD_SET, "60")

    const direct = await directBudget(input)
    const staged = await stageUpdate(input)

    expect(direct.result).toMatchObject({
      outcome: "rejected",
      code: "approvalRequired",
    })
    expect(meta.update).not.toHaveBeenCalled()
    expect(changeFake.requests).toHaveLength(0)
    expect(staged).toMatchObject({ state: "pending", refused: null })
  })

  test("a schedule change and removing a spend cap are money too", async () => {
    const schedule = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...AD_SET,
        change: { kind: "schedule", edge: "end", at: "2099-01-01T00:00:00Z" },
        expected: "none",
        previewToken: "unused",
      },
      PROPOSER,
    )
    const cap = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...CAMPAIGN,
        change: { kind: "removeSpendCap" },
        expected: "500.00",
        previewToken: "unused",
      },
      PROPOSER,
    )

    expect(schedule.result).toMatchObject({ code: "approvalRequired" })
    expect(cap.result).toMatchObject({ code: "approvalRequired" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a rename and a provable lowering are not covered", async () => {
    adSets.set("201", { name: "Da Nang", daily: 8000 })
    const rename = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        level: "adSet",
        id: "201",
        change: { kind: "rename", name: "Da Nang 2" },
      },
      PROPOSER,
    )
    const lowering = await directBudget(await budgetInput(AD_SET, "40"))

    expect(rename.result).toMatchObject({ outcome: "updated" })
    expect(lowering.result).toMatchObject({
      outcome: "updated",
      after: "40.00",
    })
  })

  test("a lowering whose `expected` is false cannot get a raise through: stale, nothing sent", async () => {
    const seen = await previewAdsEntityChange(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...AD_SET,
        change: { kind: "budget", amount: "90" },
      },
      PROPOSER,
    )

    const result = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...AD_SET,
        change: { kind: "budget", amount: "90" },
        // The live budget is 50.00; claiming 100.00 makes 90 look like a lowering.
        expected: "100.00",
        previewToken: seen.previewToken ?? undefined,
      },
      PROPOSER,
    )

    expect(result.result).toMatchObject({ outcome: "rejected", code: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("turning ads on is refused; turning them off is not covered", async () => {
    const result = await updateAdsEntityStatus(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        level: "campaign",
        ids: ["100", "101"],
        status: "active",
      },
      PROPOSER,
    )

    expect(result.results).toEqual([
      expect.objectContaining({ id: "100", code: "approvalRequired" }),
      expect.objectContaining({ id: "101", code: "approvalRequired" }),
    ])
    expect(changeFake.requests).toHaveLength(0)
  })

  test("a bulk call with a raising row is refused whole; one with only a lowering is not", async () => {
    adSets.set("201", { name: "Da Nang", daily: 8000 })
    const rowsOf = async (operation: { kind: "setBudget"; amount: string }) => {
      const previewed = await previewAdsBulkChange(
        {
          workspaceId: WORKSPACE,
          network: "meta",
          level: "adSet",
          ids: ["200", "201"],
          operation,
        },
        PROPOSER,
      )
      return {
        network: "meta",
        level: "adSet",
        rows: previewed.applicable,
        previewToken: previewed.previewToken ?? "",
      } as const
    }

    const raise = await updateAdsBulkEntities(
      {
        workspaceId: WORKSPACE,
        ...(await rowsOf({ kind: "setBudget", amount: "70" })),
      },
      PROPOSER,
    )
    const lower = await updateAdsBulkEntities(
      {
        workspaceId: WORKSPACE,
        ...(await rowsOf({ kind: "setBudget", amount: "40" })),
      },
      PROPOSER,
    )

    // 70 raises the 50.00 row (so the whole call is refused); 40 lowers both.
    expect(raise.results.map(({ code }) => code)).toEqual([
      "approvalRequired",
      "approvalRequired",
    ])
    expect(lower.results.map(({ outcome }) => outcome)).toEqual([
      "updated",
      "updated",
    ])
    expect(meta.update).toHaveBeenCalledTimes(2)
  })

  test("a delete is not covered by the money category", async () => {
    const seen = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "meta", ...CAMPAIGN },
      PROPOSER,
    )

    const { result } = await deleteAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...CAMPAIGN,
        previewToken: seen.previewToken ?? undefined,
      },
      PROPOSER,
    )

    expect(result).toMatchObject({ outcome: "deleted" })
  })

  test("a key that already has an answer replays it even though the policy now covers the call", async () => {
    setPolicy()
    const input = await budgetInput(AD_SET, "60")
    const first = await updateAdsEntity(
      { workspaceId: WORKSPACE, ...input },
      PROPOSER,
      { idempotencyKey: "k1" },
    )
    setPolicy("money")

    const replay = await updateAdsEntity(
      { workspaceId: WORKSPACE, ...input },
      PROPOSER,
      { idempotencyKey: "k1" },
    )

    expect(replay).toEqual(first)
    expect(meta.update).toHaveBeenCalledTimes(1)
  })

  test("an unreadable policy refuses (fails closed)", async () => {
    const { adsSettingsRepository } = await import(
      "@chatbotx.io/database/repositories/ads-settings"
    )
    vi.mocked(adsSettingsRepository.findSettings).mockRejectedValueOnce(
      new Error("db down"),
    )

    const { result } = await updateAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...AD_SET,
        change: { kind: "removeSpendCap" },
        expected: "none",
        previewToken: "x",
      },
      PROPOSER,
    )

    expect(result).toMatchObject({ code: "providerUnavailable" })
    expect(meta.update).not.toHaveBeenCalled()
  })
})

describe("direct calls under the delete policy", () => {
  beforeEach(() => setPolicy("delete"))

  test("a delete is refused with nothing sent; a budget raise is not covered", async () => {
    const seen = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "meta", ...CAMPAIGN },
      PROPOSER,
    )

    const del = await deleteAdsEntity(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        ...CAMPAIGN,
        previewToken: seen.previewToken ?? undefined,
      },
      PROPOSER,
    )
    const raise = await directBudget(await budgetInput(AD_SET, "60"))

    expect(del.result).toMatchObject({
      outcome: "rejected",
      code: "approvalRequired",
    })
    expect(meta.remove).not.toHaveBeenCalled()
    expect(raise.result).toMatchObject({ outcome: "updated" })
  })
})

describe("staging", () => {
  test("the same change twice is one waiting change; the token is spent once", async () => {
    setPolicy("money")
    const input = await budgetInput(AD_SET, "60")

    const first = await stageUpdate(input)
    const second = await stageUpdate(input)

    expect(second).toMatchObject({ id: first.id, isAlreadyWaiting: true })
    expect(stagedFake.rows).toHaveLength(1)
  })

  test("a missing or used preview token stages nothing", async () => {
    setPolicy("money")
    const input = await budgetInput(AD_SET, "60")

    const none = await stageUpdate({ ...input, previewToken: undefined })

    expect(none).toMatchObject({ id: null, refused: "previewRequired" })
    expect(stagedFake.rows).toHaveLength(0)
  })

  test("a delete is staged only by an admin", async () => {
    setPolicy("delete")
    const seen = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "meta", ...CAMPAIGN },
      PROPOSER,
    )
    const stageDelete = (caller: typeof ADMIN) =>
      stageAdsChange(
        {
          workspaceId: WORKSPACE,
          operation: "deleteEntity",
          input: {
            network: "meta",
            ...CAMPAIGN,
            previewToken: seen.previewToken ?? undefined,
          },
        },
        PROPOSER,
        caller,
      )

    const plain = await stageDelete(NOT_ADMIN)
    const admin = await stageDelete(ADMIN)

    expect(plain).toMatchObject({ refused: "permissionMissing" })
    expect(admin).toMatchObject({ state: "pending", refused: null })
  })

  test("the staged record keeps the input without the single-use token, expires in 7 days", async () => {
    const id = await stagedRaise()

    const [row] = stagedFake.rows
    expect(row?.payload).toEqual({
      network: "meta",
      level: "adSet",
      id: "200",
      change: { kind: "budget", amount: "60" },
      expected: "50.00",
    })
    expect(row?.proposerId).toBe("account-token:1")
    const days = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000
    expect(Math.round(days)).toBe(ADS_STAGED_CHANGE_TTL_DAYS)
    expect(id).toBe(row?.id)
  })
})

describe("approving", () => {
  test("a different token approves: the write runs through the normal pipeline once and the staged change is applied", async () => {
    const id = await stagedRaise()

    const decided = await decide(id, "approve")

    expect(decided).toMatchObject({ state: "applied", refused: null })
    expect(decided.result).toMatchObject({
      result: { outcome: "updated", before: "50.00", after: "60.00" },
    })
    expect(meta.update).toHaveBeenCalledTimes(1)
    const [request] = changeFake.requests
    expect(request).toMatchObject({
      actorId: "account-token:2",
      idempotencyKey: `staged:${id}:0`,
    })
    expect(stagedFake.rows[0]).toMatchObject({
      state: "applied",
      deciderId: "account-token:2",
      resultRequestId: request?.id,
    })
  })

  test("the proposer cannot approve its own change; nothing is taken or sent", async () => {
    const id = await stagedRaise()

    const own = await decide(id, "approve", PROPOSER)

    expect(own).toMatchObject({ refused: "selfApproval" })
    expect(stagedFake.rows[0]?.state).toBe("pending")
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("the same person behind a member and an account token counts as the proposer", async () => {
    setPolicy("money")
    const staged = await stageUpdate(
      await budgetInput(AD_SET, "60", MEMBER),
      MEMBER,
    )

    const viaToken = await decide(
      staged.id as string,
      "approve",
      { via: "token", credentialId: "account-token:9", personId: "77" },
      NOT_ADMIN,
    )

    expect(viaToken).toMatchObject({ refused: "selfApproval" })
  })

  test("a workspace token with no person behind it cannot stage: its holder could otherwise approve the change as a member", async () => {
    setPolicy("money")
    const workspaceToken = {
      via: "token",
      credentialId: "api-token:6",
    } as const

    const staged = await stageUpdate(
      await budgetInput(AD_SET, "60"),
      workspaceToken,
    )

    expect(staged).toMatchObject({ refused: "permissionMissing" })
    expect(stagedFake.rows).toHaveLength(0)
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("a change stored with no proposer person (staged before the rule) can be rejected but never approved", async () => {
    const id = await stagedRaise()
    const stored = stagedFake.rows[0]
    if (!stored) {
      throw new Error("staged row missing")
    }
    stored.proposerPersonId = null

    const approved = await decide(id, "approve", APPROVER)
    expect(approved).toMatchObject({ refused: "permissionMissing" })
    expect(meta.update).not.toHaveBeenCalled()

    const rejected = await decide(id, "reject", APPROVER)
    expect(rejected).toMatchObject({ state: "rejected" })
  })

  test("a workspace token with no person behind it cannot approve (anyone holding it could be the proposer); it may reject", async () => {
    setPolicy("money")
    const staged = await stageUpdate(await budgetInput(AD_SET, "60"))
    const workspaceToken = {
      via: "token",
      credentialId: "api-token:5",
    } as const

    const approved = await decide(
      staged.id as string,
      "approve",
      workspaceToken,
    )
    expect(approved).toMatchObject({ refused: "permissionMissing" })
    expect(meta.update).not.toHaveBeenCalled()

    const rejected = await decide(staged.id as string, "reject", workspaceToken)
    expect(rejected).toMatchObject({ state: "rejected" })
  })

  test("a member who staged it can still withdraw it (reject)", async () => {
    setPolicy("money")
    const staged = await stageUpdate(
      await budgetInput(AD_SET, "60", MEMBER),
      MEMBER,
    )

    const withdrawn = await decide(staged.id as string, "reject", MEMBER)

    expect(withdrawn).toMatchObject({ state: "rejected" })
  })

  test("a delete needs an admin approver now; without it permissionMissing and the change stays pending", async () => {
    setPolicy("delete")
    const seen = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "meta", ...CAMPAIGN },
      PROPOSER,
    )
    const staged = await stageAdsChange(
      {
        workspaceId: WORKSPACE,
        operation: "deleteEntity",
        input: {
          network: "meta",
          ...CAMPAIGN,
          previewToken: seen.previewToken ?? undefined,
        },
      },
      PROPOSER,
      ADMIN,
    )

    const plain = await decide(
      staged.id as string,
      "approve",
      APPROVER,
      NOT_ADMIN,
    )
    const admin = await decide(staged.id as string, "approve", APPROVER, ADMIN)

    expect(plain).toMatchObject({ refused: "permissionMissing" })
    expect(meta.remove).toHaveBeenCalledTimes(1)
    expect(admin).toMatchObject({ state: "applied" })
    expect(admin.result).toMatchObject({ result: { outcome: "deleted" } })
  })

  test("two approvers at once: exactly one write, the other is told it was decided", async () => {
    const id = await stagedRaise()

    const [first, second] = await Promise.all([
      decide(id, "approve", APPROVER),
      decide(id, "approve", OTHER_APPROVER),
    ])

    expect([first.refused, second.refused]).toEqual(
      expect.arrayContaining([null, "alreadyDecided"]),
    )
    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(changeFake.requests).toHaveLength(1)
  })

  test("the same approver repeating the decision gets the stored answer; nothing is sent again", async () => {
    const id = await stagedRaise()
    const first = await decide(id, "approve")

    const again = await decide(id, "approve")

    expect(again).toEqual(first)
    expect(meta.update).toHaveBeenCalledTimes(1)
  })

  test("another approver after the decision is told it is decided", async () => {
    const id = await stagedRaise()
    await decide(id, "approve")

    const late = await decide(id, "approve", OTHER_APPROVER)

    expect(late).toMatchObject({ refused: "alreadyDecided" })
  })

  test("a repeat after a crash between taking and writing resumes the same write under its key", async () => {
    const id = await stagedRaise()
    // The approver's process took the change and died before the write.
    await adsStagedChangeFake.takeForDecision({
      workspaceId: WORKSPACE,
      id,
      decision: "approving",
      decider: { kind: "token", id: "account-token:2" },
      now: new Date(),
    })
    const taken = stagedFake.rows[0]

    // A repeat right away could be the first call still running: it never overlaps it.
    const tooSoon = await decide(id, "approve", APPROVER)
    if (taken) {
      taken.updatedAt = new Date(Date.now() - 5 * 60_000)
    }
    const resumed = await decide(id, "approve", APPROVER)

    expect(tooSoon).toMatchObject({ refused: "alreadyDecided" })
    expect(meta.update).toHaveBeenCalledTimes(1)
    expect(resumed).toMatchObject({ state: "applied" })
  })

  test("a read-only caller can neither stage nor decide", async () => {
    const id = await stagedRaise()

    const decided = await decide(id, "approve", APPROVER, READ_ONLY)
    const staged = await stageUpdate(
      await budgetInput(AD_SET, "70"),
      PROPOSER,
      READ_ONLY,
    )

    expect(decided).toMatchObject({ refused: "permissionMissing" })
    expect(staged).toMatchObject({ refused: "permissionMissing" })
    expect(stagedFake.rows[0]?.state).toBe("pending")
  })

  test("an object that moved since staging is stale: the change fails, nothing is sent", async () => {
    const id = await stagedRaise()
    const raw = adSets.get("200")
    if (raw) {
      raw.daily = 5500
    }

    const decided = await decide(id, "approve")

    expect(decided).toMatchObject({ state: "failed", resultCode: "stale" })
    expect(meta.update).not.toHaveBeenCalled()
    expect(stagedFake.rows[0]).toMatchObject({ state: "failed" })
  })

  test("a raise with a spend warning stays pending without the approver's confirmation, and goes through with it", async () => {
    const id = await stagedRaise("150")

    const unconfirmed = await decide(id, "approve")
    const row = stagedFake.rows[0]

    expect(unconfirmed).toMatchObject({
      state: "pending",
      resultCode: "confirmSpendRequired",
    })
    expect(row).toMatchObject({
      state: "pending",
      attempts: 1,
      deciderId: null,
    })
    expect(meta.update).not.toHaveBeenCalled()

    const confirmed = await decide(id, "approve", OTHER_APPROVER, NOT_ADMIN, {
      confirmSpend: true,
    })

    expect(confirmed).toMatchObject({ state: "applied" })
    expect(changeFake.requests.at(-1)?.idempotencyKey).toBe(`staged:${id}:1`)
    expect(meta.update).toHaveBeenCalledTimes(1)
  })

  test("the guard rail is judged again: a maximum set after staging stops the approval", async () => {
    const id = await stagedRaise("60")
    meta.rails.current = {
      approvalRequiredFor: ["money"],
      spendMaximums: { USD: "55" },
    }

    const decided = await decide(id, "approve")

    expect(decided).toMatchObject({
      state: "failed",
      resultCode: "aboveMaximum",
    })
    expect(meta.update).not.toHaveBeenCalled()
  })
})

describe("a bulk call and turning on, staged", () => {
  test("a bulk raise is staged with its preview token spent and approved without one: each row is judged live and sent", async () => {
    setPolicy("money")
    adSets.set("201", { name: "Da Nang", daily: 8000 })
    const previewed = await previewAdsBulkChange(
      {
        workspaceId: WORKSPACE,
        network: "meta",
        level: "adSet",
        ids: ["200", "201"],
        operation: { kind: "setBudget", amount: "90" },
      },
      PROPOSER,
    )
    const staged = await stageAdsChange(
      {
        workspaceId: WORKSPACE,
        operation: "bulkUpdateEntities",
        input: {
          network: "meta",
          level: "adSet",
          rows: previewed.applicable,
          previewToken: previewed.previewToken ?? "",
          confirmSpend: true,
        },
      },
      PROPOSER,
      NOT_ADMIN,
    )

    const decided = await decide(
      staged.id as string,
      "approve",
      APPROVER,
      NOT_ADMIN,
      {
        confirmSpend: true,
      },
    )

    expect(staged).toMatchObject({ state: "pending" })
    expect(stagedFake.rows[0]?.payload).not.toHaveProperty("previewToken")
    expect(decided).toMatchObject({ state: "applied" })
    expect(meta.update).toHaveBeenCalledTimes(2)
    expect(adSets.get("200")?.daily).toBe(9000)
  })

  test("turning ads on is staged without a token and waits for an approver", async () => {
    setPolicy("money")

    const staged = await stageAdsChange(
      {
        workspaceId: WORKSPACE,
        operation: "updateEntityStatus",
        input: {
          network: "meta",
          level: "campaign",
          ids: ["100"],
          status: "active",
        },
      },
      PROPOSER,
      NOT_ADMIN,
    )
    const pausing = await stageAdsChange(
      {
        workspaceId: WORKSPACE,
        operation: "updateEntityStatus",
        input: {
          network: "meta",
          level: "campaign",
          ids: ["100"],
          status: "paused",
        },
      },
      PROPOSER,
      NOT_ADMIN,
    )

    expect(staged).toMatchObject({ state: "pending", refused: null })
    expect(pausing).toMatchObject({ refused: "approvalNotRequired" })
  })
})

describe("rejecting and expiring", () => {
  test("reject records the decider, sends nothing and cannot be approved afterwards", async () => {
    const id = await stagedRaise()

    const rejected = await decide(id, "reject")
    const again = await decide(id, "reject")
    const late = await decide(id, "approve", OTHER_APPROVER)

    expect(rejected).toMatchObject({ state: "rejected" })
    expect(stagedFake.rows[0]).toMatchObject({
      state: "rejected",
      deciderId: "account-token:2",
    })
    expect(again).toEqual(rejected)
    expect(late).toMatchObject({ refused: "alreadyDecided" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("an expired change cannot be approved even before the job has marked it", async () => {
    const id = await stagedRaise()
    const row = stagedFake.rows[0]
    if (row) {
      row.expiresAt = new Date(Date.now() - 1000)
    }

    const late = await decide(id, "approve")

    expect(late).toMatchObject({ refused: "expired" })
    expect(meta.update).not.toHaveBeenCalled()
  })

  test("the housekeeping job marks overdue changes expired in bounded batches and leaves the rest", async () => {
    const overdue = await stagedRaise("60")
    const fresh = await stageUpdate(await budgetInput(AD_SET, "70"))
    const row = stagedFake.rows.find((candidate) => candidate.id === overdue)
    if (row) {
      row.expiresAt = new Date(Date.now() - 1000)
    }

    const run = await runStagedChangeHousekeeping()

    expect(run).toMatchObject({ expired: 1 })
    expect(stagedFake.rows.find((c) => c.id === overdue)?.state).toBe("expired")
    expect(stagedFake.rows.find((c) => c.id === fresh.id)?.state).toBe(
      "pending",
    )
  })

  test("an approval left half way is settled: answered request closes it, no request sends it back", async () => {
    const answered = await stagedRaise("60")
    await decide(answered, "approve")
    const half = stagedFake.rows[0]
    if (half) {
      // The close never happened: back to `approving`, long ago.
      half.state = "approving"
      half.result = null
      half.updatedAt = new Date(Date.now() - 2 * 60 * 60_000)
    }
    const unsent = await stageUpdate(await budgetInput(AD_SET, "80"))
    const stuck = stagedFake.rows.find((row) => row.id === unsent.id)
    if (stuck) {
      stuck.state = "approving"
      stuck.deciderKind = "token"
      stuck.deciderId = "account-token:2"
      stuck.updatedAt = new Date(Date.now() - 2 * 60 * 60_000)
    }

    const run = await runStagedChangeHousekeeping()

    expect(run).toMatchObject({ settled: 2 })
    expect(stagedFake.rows[0]).toMatchObject({ state: "applied" })
    expect(stagedFake.rows.find((row) => row.id === unsent.id)).toMatchObject({
      state: "pending",
      attempts: 1,
    })
    expect(meta.update).toHaveBeenCalledTimes(1)
  })
})

describe("reading", () => {
  test("the list says whose it is, who may decide it now, and names its objects", async () => {
    const id = await stagedRaise()
    meta.labels.mockResolvedValue(
      new Map([
        [`meta:adSet:${AD_SET.id}`, { name: "Spring sale", currency: "USD" }],
      ]),
    )

    const mine = await listAdsStagedChanges(
      { workspaceId: WORKSPACE, limit: 50 },
      { actor: PROPOSER, caller: NOT_ADMIN },
    )
    const theirs = await listAdsStagedChanges(
      { workspaceId: WORKSPACE, limit: 50, id },
      { actor: APPROVER, caller: NOT_ADMIN },
    )

    const readOnly = await listAdsStagedChanges(
      { workspaceId: WORKSPACE, limit: 50, id },
      { actor: APPROVER, caller: READ_ONLY },
    )

    expect(meta.labels).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      objects: [{ network: "meta", level: "adSet", key: AD_SET.id }],
    })
    expect(theirs.items[0]?.objects).toEqual([
      { id: AD_SET.id, name: "Spring sale", currency: "USD" },
    ])
    expect(readOnly.items[0]?.canDecide).toBe(false)
    expect(mine.items[0]).toMatchObject({
      proposedByYou: true,
      canDecide: false,
    })
    expect(theirs.items[0]).toMatchObject({
      id,
      operation: "updateEntity",
      category: "money",
      state: "pending",
      proposedByYou: false,
      canDecide: true,
    })
  })

  test("a delete is decidable only by an admin viewer", async () => {
    setPolicy("delete")
    const seen = await previewDeleteAdsEntity(
      { workspaceId: WORKSPACE, network: "meta", ...CAMPAIGN },
      PROPOSER,
    )
    await stageAdsChange(
      {
        workspaceId: WORKSPACE,
        operation: "deleteEntity",
        input: {
          network: "meta",
          ...CAMPAIGN,
          previewToken: seen.previewToken ?? undefined,
        },
      },
      PROPOSER,
      ADMIN,
    )
    const view = (caller: typeof ADMIN) =>
      listAdsStagedChanges(
        { workspaceId: WORKSPACE, limit: 50 },
        { actor: APPROVER, caller },
      )

    expect((await view(NOT_ADMIN)).items[0]?.canDecide).toBe(false)
    expect((await view(ADMIN)).items[0]?.canDecide).toBe(true)
  })

  test("the policy is saved as a unique list and an empty list switches it off", async () => {
    const saved = await setApprovalPolicy(WORKSPACE, {
      requiredFor: ["money", "money", "delete"],
    })
    const off = await setApprovalPolicy(WORKSPACE, { requiredFor: [] })

    expect(meta.upsertSettings.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: WORKSPACE,
      change: { approvalRequiredFor: ["money", "delete"] },
    })
    expect(meta.upsertSettings.mock.calls[1]?.[0]).toMatchObject({
      change: { approvalRequiredFor: null },
    })
    expect(saved).toBeDefined()
    expect(off).toBeDefined()
    expect(await getApprovalPolicy(WORKSPACE)).toEqual({ requiredFor: [] })
  })
})
