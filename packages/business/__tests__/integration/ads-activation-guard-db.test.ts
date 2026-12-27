// @vitest-environment node

/**
 * The activation guard on a real database, through the PRODUCTION entry the
 * single and bulk status switch use (`updateAdsEntityStatus`): every turn-on is
 * judged by the spend guard rails before anything is claimed or sent, counted
 * with what ChatbotX committed in the last 24 hours (a shared budget once, a
 * create's reservation converted), and a refusal sends nothing. The network's
 * writer and live reader are fakes; the ledger, the inventory and the claim
 * are real. Commits for real, so each test deletes its workspace and users.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import {
  adsChangeRequestModel,
  adsCreateRequestModel,
  adsSpendCommitmentModel,
  advertisingAccountModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type {
  AdsEntityLive,
  AdsEntityLiveRead,
  AdsStatusWriteRow,
} from "../../src/ads-analytics/network-adapter"
import { acceptAdsCreate } from "../../src/ads-create/accept"
import { registerAdsCreateAdapter } from "../../src/ads-create/adapter"
import { runAdsCreateRequest } from "../../src/ads-create/run"
import {
  guardActivation,
  guardPublish,
  settleActivation,
} from "../../src/ads-entity-management/activation"
import { approvedExecutionOf } from "../../src/ads-entity-management/approval-gate"
import {
  previewAdsEntityChange,
  updateAdsEntity,
} from "../../src/ads-entity-management/entity-change"
import { updateAdsEntityStatus } from "../../src/ads-entity-management/service"
import { rejectedRow } from "../../src/ads-entity-management/status-rows"
import { FakeVendor } from "../helpers/fake-ads-create-vendor"

const fakes = vi.hoisted(() => ({
  writers: {} as Record<
    string,
    (input: { ids: string[] }) => Promise<AdsStatusWriteRow[]>
  >,
  entityOutcome: "updated" as "updated" | "rejected",
  sentChanges: [] as string[],
  countedBudgets: undefined as unknown,
  watched: undefined as unknown,
  pending: "none" as "none" | "pending" | "unreadable",
  liveReader: undefined as
    | undefined
    | ((input: { id: string; level: string }) => Promise<AdsEntityLiveRead>),
}))

vi.mock("../../src/ads-analytics/network-adapter", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/ads-analytics/network-adapter")
  >()),
  adsAdapterOf: (network: string) =>
    fakes.writers[network]
      ? {
          updateEntityStatus: (
            input: { ids: string[] },
            hooks: { countedBudgets?: unknown },
          ) => {
            fakes.countedBudgets = hooks?.countedBudgets
            fakes.watched = (
              hooks as { watchedBudgetObjects?: unknown }
            )?.watchedBudgetObjects
            return fakes.writers[network]?.(input)
          },
          // The change writer: asks the service's decision on the live read, stores the intent, "sends".
          updateEntity: async (
            input: { id: string },
            hooks: {
              decide: (live: unknown) => Promise<{
                kind: string
                code?: string
                field?: string
                before: string | null
                target?: string
              }>
              prepared: (row: unknown) => Promise<boolean>
            },
          ) => {
            const read = await fakes.liveReader?.({
              id: input.id,
              level: "adSet",
            })
            const live = read?.state === "ok" ? read.live : undefined
            const decision = await hooks.decide(live)
            const base = {
              id: input.id,
              field: "budget",
              historyField: decision.field ?? "dailyBudget",
              period: null,
              adAccountId: "act_1",
              before: decision.before,
            }
            if (decision.kind !== "send") {
              return {
                ...base,
                after: null,
                outcome: "rejected",
                code: decision.code,
              }
            }
            await hooks.prepared({
              adAccountId: "act_1",
              field: decision.field,
              before: decision.before,
              target: decision.target,
            })
            fakes.sentChanges.push(input.id)
            return {
              ...base,
              after: decision.target,
              outcome: fakes.entityOutcome,
              ...(fakes.entityOutcome === "rejected"
                ? { code: "providerRejected" }
                : {}),
            }
          },
          // TikTok: a daily ad group budget that is scheduled and not applied yet.
          ...(network === "tiktok"
            ? { pendingBudgetOf: async () => fakes.pending }
            : {}),
          ...(network === "meta" && fakes.liveReader
            ? { readEntityLive: fakes.liveReader, isLiveReadComplete: true }
            : {}),
        }
      : undefined,
}))
vi.mock("../../src/audit/service", () => ({
  auditService: { record: vi.fn(async () => true) },
}))
vi.mock("../../src/ads-entity-management/refresh-after-write", () => ({
  refreshAccountAfterWrite: vi.fn(async () => undefined),
}))
vi.mock("../../src/ads-entity-management/inventory-record", () => ({
  recordStatusInInventory: vi.fn(async () => undefined),
  recordFieldsInInventory: vi.fn(async () => undefined),
}))
vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: async () => ({ freezeReason: null }),
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  adsCreateQueue: { add: vi.fn(async () => undefined) },
}))

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const HOUR_MS = 60 * 60 * 1000
const TRAILING_MILLISECONDS = /\.\d+Z$/
/** UTC text to the second, as the network reports a schedule. */
const utcSeconds = (ms: number): string =>
  new Date(ms).toISOString().replace(TRAILING_MILLISECONDS, "Z")

describe.skipIf(!realDatabaseUrl())("ads activation guard", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []
  let sent: string[][]

  beforeEach(() => {
    sent = []
    // biome-ignore lint/suspicious/useAwait: the fake answers the async contract of the real one
    const writerOf = (on: string) => async (input: { ids: string[] }) => {
      sent.push(input.ids)
      return input.ids.map(
        (id): AdsStatusWriteRow => ({
          id,
          outcome: "updated",
          adAccountId: "act_1",
          configuredStatus: on,
          effectiveStatus: null,
          before: null,
        }),
      )
    }
    fakes.writers = {
      meta: writerOf("ACTIVE"),
      google: writerOf("ENABLED"),
      tiktok: writerOf("ENABLE"),
    }
    fakes.liveReader = undefined
    fakes.pending = "none"
    fakes.entityOutcome = "updated"
    fakes.sentChanges = []
    const tokens = new Map<string, unknown>()
    vi.spyOn(distributedStore, "put").mockImplementation(
      (key: string, value: unknown) => {
        tokens.set(key, value)
        return Promise.resolve()
      },
    )
    vi.spyOn(distributedStore, "take").mockImplementation((key: string) => {
      const value = tokens.get(key) ?? null
      tokens.delete(key)
      return Promise.resolve(value as never)
    })
    vi.spyOn(distributedStore, "incrWithWindow").mockResolvedValue(1)
    vi.spyOn(distributedStore, "getKeyOwner").mockResolvedValue(null)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    if (workspaceIds.length > 0) {
      await db
        .delete(workspaceModel)
        .where(inArray(workspaceModel.id, workspaceIds.splice(0)))
    }
    if (userIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, userIds.splice(0)))
    }
  })

  const seed = async (
    network: "meta" | "google" | "tiktok" = "meta",
    currency: string | null = "USD",
  ) => {
    const [user] = await db
      .insert(userModel)
      .values({ email: `ads-activation-${createId()}@example.test` })
      .returning({ id: userModel.id })
    userIds.push(user?.id ?? "")
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ads-activation-${createId()}`, ownerId: user?.id ?? "" })
      .returning({ id: workspaceModel.id })
    const workspaceId = workspace?.id ?? ""
    workspaceIds.push(workspaceId)
    const [account] = await db
      .insert(advertisingAccountModel)
      .values({ workspaceId, network, accountKey: "act_1", currency })
      .returning({ id: advertisingAccountModel.id })
    return {
      workspaceId,
      userId: user?.id ?? "",
      advertisingAccountId: account?.id ?? "",
    }
  }

  type Seeded = Awaited<ReturnType<typeof seed>>

  const campaign = async (
    seeded: Seeded,
    key: string,
    values: Partial<typeof advertisingCampaignModel.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(advertisingCampaignModel)
      .values({
        workspaceId: seeded.workspaceId,
        advertisingAccountId: seeded.advertisingAccountId,
        campaignKey: key,
        configuredStatus: "PAUSED",
        lastSeenAt: new Date(),
        ...values,
      })
      .returning({ id: advertisingCampaignModel.id })
    return row?.id ?? ""
  }

  const adSet = async (
    seeded: Seeded,
    campaignId: string,
    campaignKey: string,
    key: string,
    values: Partial<typeof advertisingAdSetModel.$inferInsert> = {},
  ) => {
    await db.insert(advertisingAdSetModel).values({
      workspaceId: seeded.workspaceId,
      advertisingAccountId: seeded.advertisingAccountId,
      advertisingCampaignId: campaignId,
      campaignKey,
      adSetKey: key,
      configuredStatus: "PAUSED",
      lastSeenAt: new Date(),
      ...values,
    })
  }

  const turnOn = async (
    seeded: Seeded,
    ids: string[],
    options: {
      level?: "campaign" | "adSet" | "ad"
      network?: "meta" | "google" | "tiktok"
      confirmSpend?: boolean
      status?: "active" | "paused"
      approved?: ReturnType<typeof approvedExecutionOf>
    } = {},
  ) =>
    await updateAdsEntityStatus(
      {
        workspaceId: seeded.workspaceId,
        network: options.network ?? "meta",
        level: options.level ?? "campaign",
        ids,
        status: options.status ?? "active",
        confirmSpend: options.confirmSpend,
      },
      { via: "builder", userId: seeded.userId },
      options.approved ? { approved: options.approved } : {},
    )

  const codes = (answer: Awaited<ReturnType<typeof turnOn>>) =>
    answer.results.map((row) => row.code ?? row.outcome)

  const setMaximum = async (seeded: Seeded, amount: string, currency = "USD") =>
    await adsSettingsRepository.changeSpendGuardRails({
      workspaceId: seeded.workspaceId,
      maximums: { [currency]: amount },
    })

  const commitments = async (seeded: Seeded) =>
    await db
      .select()
      .from(adsSpendCommitmentModel)
      .where(eq(adsSpendCommitmentModel.workspaceId, seeded.workspaceId))

  const requests = async (seeded: Seeded) =>
    await db
      .select({ id: adsChangeRequestModel.id })
      .from(adsChangeRequestModel)
      .where(eq(adsChangeRequestModel.workspaceId, seeded.workspaceId))

  test("with no limit and no history a turn-on is sent and its money is counted", async () => {
    const seeded = await seed()
    await campaign(seeded, "C1", { dailyBudget: "40.00" })

    const answer = await turnOn(seeded, ["C1"])

    expect(codes(answer)).toEqual(["updated"])
    expect(sent).toEqual([["C1"]])
    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({
        resourceKey: "campaign:C1",
        state: "counted",
        source: "activation",
        dailyMinor: "4000",
        currency: "USD",
      }),
    ])
  })

  test("a campaign above the enforced maximum is refused for every id: nothing is claimed, sent or counted", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    await campaign(seeded, "C1", { dailyBudget: "150.00" })
    await campaign(seeded, "C2", { dailyBudget: "10.00" })

    const answer = await turnOn(seeded, ["C1", "C2"])

    expect(codes(answer)).toEqual(["aboveMaximum", "aboveMaximum"])
    expect(sent).toEqual([])
    expect(await commitments(seeded)).toEqual([])
    expect(await requests(seeded)).toEqual([])
  })

  test("turning off is never judged", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "1")
    await campaign(seeded, "C1", { dailyBudget: "150.00" })

    const answer = await turnOn(seeded, ["C1"], { status: "paused" })

    expect(codes(answer)).toEqual(["updated"])
    expect(await commitments(seeded)).toEqual([])
  })

  test("a bulk call is judged as a whole, and the 24-hour total carries across calls", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    const parent = await campaign(seeded, "P", {})
    for (const key of ["S1", "S2", "S3"]) {
      await adSet(seeded, parent, "P", key, { dailyBudget: "40.00" })
    }

    expect(
      codes(await turnOn(seeded, ["S1", "S2", "S3"], { level: "adSet" })),
    ).toEqual(["aboveMaximum", "aboveMaximum", "aboveMaximum"])
    expect(sent).toEqual([])

    expect(
      codes(await turnOn(seeded, ["S1", "S2"], { level: "adSet" })),
    ).toEqual(["updated", "updated"])
    // 80 committed in the last 24 hours: one more of 40 is over the maximum even though it is small.
    expect(codes(await turnOn(seeded, ["S3"], { level: "adSet" }))).toEqual([
      "aboveMaximum",
    ])
    expect(sent).toEqual([["S1", "S2"]])
  })

  test("a warning needs the confirmation; confirmed, it is sent", async () => {
    const seeded = await seed()
    await campaign(seeded, "A", {
      dailyBudget: "50.00",
      configuredStatus: "ACTIVE",
    })
    await campaign(seeded, "B", { dailyBudget: "150.00" })

    const refused = await turnOn(seeded, ["B"])
    expect(codes(refused)).toEqual(["confirmSpendRequired"])
    expect(sent).toEqual([])
    expect(await commitments(seeded)).toEqual([])

    const confirmed = await turnOn(seeded, ["B"], { confirmSpend: true })
    expect(codes(confirmed)).toEqual(["updated"])
    expect(sent).toEqual([["B"]])
  })

  test("a shared Google budget is counted once", async () => {
    const seeded = await seed("google")
    await setMaximum(seeded, "100")
    for (const key of ["G1", "G2"]) {
      await campaign(seeded, key, {
        dailyBudget: "80.00",
        budgetKey: "B9",
        isBudgetShared: true,
        configuredStatus: "PAUSED",
      })
    }

    const answer = await turnOn(seeded, ["G1", "G2"], { network: "google" })

    expect(codes(answer)).toEqual(["updated", "updated"])
    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({ resourceKey: "budget:B9", dailyMinor: "8000" }),
    ])
  })

  test("a shared budget stays counted when only one of its campaigns was refused; it goes back when all were", async () => {
    const seeded = await seed("google")
    for (const key of ["G1", "G2"]) {
      await campaign(seeded, key, {
        dailyBudget: "80.00",
        budgetKey: "B9",
        isBudgetShared: true,
      })
    }
    fakes.writers.google = async ({ ids }) =>
      ids.map((id) =>
        id === "G1"
          ? rejectedRow(id, "act_1", { code: "providerRejected" })
          : {
              id,
              outcome: "updated",
              adAccountId: "act_1",
              configuredStatus: "ENABLED",
              effectiveStatus: null,
              before: null,
            },
      )

    await turnOn(seeded, ["G1", "G2"], { network: "google" })
    expect((await commitments(seeded))[0]?.state).toBe("counted")

    fakes.writers.google = async ({ ids }) =>
      ids.map((id) => rejectedRow(id, "act_1", { code: "providerRejected" }))
    const other = await seed("google")
    await campaign(other, "H1", {
      dailyBudget: "10.00",
      budgetKey: "B7",
      isBudgetShared: true,
    })
    await turnOn(other, ["H1"], { network: "google" })

    expect((await commitments(other))[0]?.state).toBe("released")
  })

  test("a create's reservation is converted by the turn-on, never charged twice", async () => {
    const seeded = await seed()
    const vendor = new FakeVendor()
    registerAdsCreateAdapter("fake.tree", vendor.adapter())
    // A maximum that fits the budget once but not twice.
    await setMaximum(seeded, "6")
    const accepted = await acceptAdsCreate(
      {
        workspaceId: seeded.workspaceId,
        kind: "fake.tree",
        network: "meta",
        adAccountKey: "act_1",
        connection: { kind: "messagingAds", id: "c1" },
        steps: [{ kind: "campaign", name: "New", payload: {} }],
        budgets: [
          {
            stepIndex: 0,
            budgetKind: "campaign",
            currency: "USD",
            dailyAmount: "5.00",
          },
        ],
      },
      { via: "builder", userId: seeded.userId },
      { idempotencyKey: "k" },
    )
    const [stored] = await db
      .select({ dispatchCount: adsCreateRequestModel.dispatchCount })
      .from(adsCreateRequestModel)
      .where(eq(adsCreateRequestModel.id, accepted.requestId))
    await runAdsCreateRequest({
      workspaceId: seeded.workspaceId,
      requestId: accepted.requestId,
      dispatchCount: stored?.dispatchCount ?? 0,
    })
    // The sync has seen the new object, paused.
    await campaign(seeded, "v1", { dailyBudget: "5.00" })
    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({
        resourceKey: "campaign:v1",
        state: "reserved",
      }),
    ])

    const answer = await turnOn(seeded, ["v1"])

    expect(codes(answer)).toEqual(["updated"])
    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({
        resourceKey: "campaign:v1",
        state: "counted",
        source: "create",
        dailyMinor: "500",
      }),
    ])
  })

  test("an ad set is counted even when its campaign still reads paused (a lost answer must not hide the money)", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "50")
    const parent = await campaign(seeded, "P", { configuredStatus: "PAUSED" })
    await adSet(seeded, parent, "P", "S1", { dailyBudget: "90.00" })

    const answer = await turnOn(seeded, ["S1"], { level: "adSet" })

    expect(codes(answer)).toEqual(["aboveMaximum"])
  })

  test("an ad set under a campaign that holds the budget adds nothing of its own", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "50")
    const parent = await campaign(seeded, "P", { dailyBudget: "40.00" })
    await adSet(seeded, parent, "P", "S1", { dailyBudget: "90.00" })

    expect(codes(await turnOn(seeded, ["S1"], { level: "adSet" }))).toEqual([
      "updated",
    ])
  })

  test("turning a campaign without a budget on counts the ad sets that are on", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "50")
    const parent = await campaign(seeded, "P")
    await adSet(seeded, parent, "P", "S1", {
      dailyBudget: "40.00",
      configuredStatus: "ACTIVE",
    })
    await adSet(seeded, parent, "P", "S2", {
      dailyBudget: "40.00",
      configuredStatus: "ACTIVE",
    })
    await adSet(seeded, parent, "P", "S3", {
      dailyBudget: "400.00",
      configuredStatus: "PAUSED",
    })

    const answer = await turnOn(seeded, ["P"])

    expect(codes(answer)).toEqual(["aboveMaximum"])
  })

  test("a lifetime budget is judged per remaining day, rounded up; with no end and a maximum it cannot be judged", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "99")
    await campaign(seeded, "L1", {
      lifetimeBudget: "300.00",
      endAt: new Date(Date.now() + 3 * 24 * HOUR_MS - HOUR_MS),
    })
    await campaign(seeded, "L2", { lifetimeBudget: "300.00" })
    await campaign(seeded, "L3", {
      lifetimeBudget: "100.00",
      endAt: new Date(Date.now() - HOUR_MS),
    })

    expect(codes(await turnOn(seeded, ["L1"]))).toEqual(["aboveMaximum"])
    expect(codes(await turnOn(seeded, ["L2"]))).toEqual(["maximumUnverifiable"])
    // An end in the past counts as one day: the whole 100 on one day.
    expect(codes(await turnOn(seeded, ["L3"]))).toEqual(["aboveMaximum"])
    expect(sent).toEqual([])
  })

  test("an object the sync has not seen lately, or does not know, is no evidence: nothing is sent", async () => {
    const seeded = await seed()
    await campaign(seeded, "OLD", {
      dailyBudget: "1.00",
      lastSeenAt: new Date(Date.now() - 48 * HOUR_MS),
    })
    await campaign(seeded, "NEW", { dailyBudget: "1.00" })

    expect(codes(await turnOn(seeded, ["OLD"]))).toEqual([
      "inventoryUnavailable",
    ])
    expect(codes(await turnOn(seeded, ["NEW", "UNKNOWN"]))).toEqual([
      "inventoryUnavailable",
      "inventoryUnavailable",
    ])
    expect(sent).toEqual([])
  })

  test("an ad holds no budget: it is not judged", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "1")

    const answer = await turnOn(seeded, ["AD1"], { level: "ad" })

    expect(codes(answer)).toEqual(["updated"])
  })

  test("Meta budgets are read live: an edit made in Ads Manager is judged, and a failed read refuses", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    await campaign(seeded, "C1", { dailyBudget: "40.00" })
    const live = (amount: string): AdsEntityLiveRead => ({
      state: "ok",
      live: {
        adAccountId: "act_1",
        currency: "USD",
        decimals: 2,
        name: null,
        budget: { period: "daily", amount, remaining: null },
        spendCap: null,
        minimumBudget: null,
        daysLeft: null,
        spent: null,
        observedAt: new Date(),
        inventory: {},
      } satisfies AdsEntityLive,
    })
    fakes.liveReader = async () => live("150.00")

    expect(codes(await turnOn(seeded, ["C1"]))).toEqual(["aboveMaximum"])

    fakes.liveReader = async () => ({ state: "refused", code: "throttled" })
    expect(codes(await turnOn(seeded, ["C1"]))).toEqual(["throttled"])
    expect(sent).toEqual([])

    fakes.liveReader = async () => live("40.00")
    expect(codes(await turnOn(seeded, ["C1"]))).toEqual(["updated"])
  })

  test("a currency without decimals is judged in whole units", async () => {
    const seeded = await seed("meta", "VND")
    await setMaximum(seeded, "500000", "VND")
    await campaign(seeded, "V1", { dailyBudget: "500000" })
    await campaign(seeded, "V2", { dailyBudget: "500001" })

    expect(codes(await turnOn(seeded, ["V2"]))).toEqual(["aboveMaximum"])
    expect(codes(await turnOn(seeded, ["V1"]))).toEqual(["updated"])
  })

  test("two turn-ons at the same moment cannot both pass the same ceiling", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    await campaign(seeded, "C1", { dailyBudget: "60.00" })
    await campaign(seeded, "C2", { dailyBudget: "60.00" })

    const [first, second] = await Promise.all([
      turnOn(seeded, ["C1"]),
      turnOn(seeded, ["C2"]),
    ])

    expect([codes(first)[0], codes(second)[0]].sort()).toEqual([
      "aboveMaximum",
      "updated",
    ])
    expect(sent).toHaveLength(1)
  })

  test("a shared-budget campaign that fails does not take back the money an earlier campaign of it counted", async () => {
    const seeded = await seed("google")
    for (const key of ["G1", "G2"]) {
      await campaign(seeded, key, {
        dailyBudget: "80.00",
        budgetKey: "B9",
        isBudgetShared: true,
      })
    }
    await turnOn(seeded, ["G1"], { network: "google" })
    fakes.writers.google = (input) =>
      Promise.resolve(
        input.ids.map((id) =>
          rejectedRow(id, "act_1", { code: "providerRejected" }),
        ),
      )

    await turnOn(seeded, ["G2"], { network: "google" })

    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({ resourceKey: "budget:B9", state: "counted" }),
    ])
  })

  test("two reads of one shared budget that disagree count the larger", async () => {
    const seeded = await seed("google")
    await setMaximum(seeded, "100")
    await campaign(seeded, "G1", {
      dailyBudget: "50.00",
      budgetKey: "B9",
      isBudgetShared: true,
    })
    await campaign(seeded, "G2", {
      dailyBudget: "200.00",
      budgetKey: "B9",
      isBudgetShared: true,
    })

    const answer = await turnOn(seeded, ["G1", "G2"], { network: "google" })

    expect(codes(answer)).toEqual(["aboveMaximum", "aboveMaximum"])
  })

  test("a budget whose currency is unknown is refused when a maximum exists, and passes when none does", async () => {
    const seeded = await seed("meta", null)
    await campaign(seeded, "C1", { dailyBudget: "40.00" })
    expect(codes(await turnOn(seeded, ["C1"]))).toEqual(["updated"])

    await setMaximum(seeded, "100")
    await campaign(seeded, "C2", { dailyBudget: "40.00" })
    expect(codes(await turnOn(seeded, ["C2"]))).toEqual(["maximumUnverifiable"])
  })

  test("children and parents the sync has not seen lately are no evidence either", async () => {
    const seeded = await seed()
    const parent = await campaign(seeded, "P", {})
    await adSet(seeded, parent, "P", "S1", {
      dailyBudget: "10.00",
      configuredStatus: "ACTIVE",
      lastSeenAt: new Date(Date.now() - 48 * HOUR_MS),
    })
    expect(codes(await turnOn(seeded, ["P"]))).toEqual(["inventoryUnavailable"])

    const stale = await campaign(seeded, "Q", {
      dailyBudget: "40.00",
      lastSeenAt: new Date(Date.now() - 48 * HOUR_MS),
    })
    await adSet(seeded, stale, "Q", "T1", { dailyBudget: "10.00" })
    expect(codes(await turnOn(seeded, ["T1"], { level: "adSet" }))).toEqual([
      "inventoryUnavailable",
    ])
    expect(sent).toEqual([])
  })

  const liveBudget = (amount: string | null): AdsEntityLiveRead => ({
    state: "ok",
    live: {
      adAccountId: "act_1",
      currency: "USD",
      decimals: 2,
      name: null,
      configuredStatus: null,
      budget: amount ? { period: "daily", amount, remaining: null } : null,
      spendCap: null,
      minimumBudget: null,
      daysLeft: null,
      spent: null,
      observedAt: new Date(),
      inventory: {},
    },
  })

  test("a later call that reads a smaller amount never shrinks what is counted", async () => {
    const seeded = await seed("google")
    await campaign(seeded, "G1", {
      dailyBudget: "80.00",
      budgetKey: "B9",
      isBudgetShared: true,
    })
    await campaign(seeded, "G2", {
      dailyBudget: "20.00",
      budgetKey: "B9",
      isBudgetShared: true,
    })
    await turnOn(seeded, ["G1"], { network: "google" })

    await turnOn(seeded, ["G2"], { network: "google" })

    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({ resourceKey: "budget:B9", dailyMinor: "8000" }),
    ])
  })

  test("an earlier call that is refused late cannot take back what a later call counted", async () => {
    const seeded = await seed()
    await campaign(seeded, "C1", { dailyBudget: "40.00" })
    const first = await guardActivation({
      workspaceId: seeded.workspaceId,
      network: "meta",
      level: "campaign",
      ids: ["C1"],
      confirmSpend: false,
    })
    const second = await guardActivation({
      workspaceId: seeded.workspaceId,
      network: "meta",
      level: "campaign",
      ids: ["C1"],
      confirmSpend: false,
    })
    if (first.kind !== "proceed" || second.kind !== "proceed") {
      throw new Error("both calls should have passed the guard")
    }

    await settleActivation({
      workspaceId: seeded.workspaceId,
      guard: first,
      rows: [{ id: "C1", outcome: "rejected" }],
    })

    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({ resourceKey: "campaign:C1", state: "counted" }),
    ])
  })

  test("a campaign without a budget reads its ad sets live: an edit made after the last sync is judged", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    const parent = await campaign(seeded, "P", {})
    await adSet(seeded, parent, "P", "S1", {
      dailyBudget: "40.00",
      configuredStatus: "ACTIVE",
    })
    fakes.liveReader = async ({ level }) =>
      level === "campaign" ? liveBudget(null) : liveBudget("150.00")

    expect(codes(await turnOn(seeded, ["P"]))).toEqual(["aboveMaximum"])

    fakes.liveReader = async ({ level }) =>
      level === "campaign" ? liveBudget(null) : liveBudget("40.00")
    expect(codes(await turnOn(seeded, ["P"]))).toEqual(["updated"])
  })

  test("the wizard's publish judges the ad set as the network shows it now, and falls back to the stored budget for one it cannot resolve yet", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "50")
    const publish = async () =>
      await guardPublish({
        workspaceId: seeded.workspaceId,
        adAccountKey: "act_1",
        adSetId: "ADS1",
        dailyMinor: 2000n,
        confirmSpend: false,
      })

    // Created at 20.00, raised to 80.00 afterwards.
    fakes.liveReader = async () => liveBudget("80.00")
    expect(await publish()).toEqual({ kind: "refused", code: "aboveMaximum" })

    fakes.liveReader = async () => ({ state: "refused", code: "throttled" })
    expect(await publish()).toEqual({ kind: "refused", code: "throttled" })

    // Not resolvable yet (just created): with a maximum set that is refused ...
    fakes.liveReader = async () => ({ state: "refused", code: "notFound" })
    expect(await publish()).toEqual({
      kind: "refused",
      code: "inventoryUnavailable",
    })
    // ... and without one the stored 20.00 stands.
    await setMaximum(seeded, "0.01")
    await adsSettingsRepository.changeSpendGuardRails({
      workspaceId: seeded.workspaceId,
      maximums: { USD: null },
    })
    expect(await publish()).toMatchObject({ kind: "proceed" })
    expect(await commitments(seeded)).toEqual([
      expect.objectContaining({
        resourceKey: "adSet:ADS1",
        dailyMinor: "2000",
      }),
    ])
  })

  describe("raising what is already on", () => {
    const liveOf = (overrides: Partial<AdsEntityLive>): AdsEntityLiveRead => ({
      state: "ok",
      live: {
        adAccountId: "act_1",
        currency: "USD",
        decimals: 2,
        name: null,
        configuredStatus: null,
        budget: { period: "daily", amount: "40.00", remaining: null },
        inheritedBudget: null,
        spendCap: null,
        schedule: { startAt: null, endAt: null },
        bid: { amount: null, strategy: null },
        minimumBudget: null,
        daysLeft: null,
        spent: null,
        observedAt: new Date(),
        inventory: {},
        ...overrides,
      } as AdsEntityLive,
    })

    /** What an agent does: preview the change, then apply it with the token. */
    const raise = async (
      seeded: Seeded,
      id: string,
      change: Record<string, unknown>,
      level: "campaign" | "adSet" = "campaign",
      between?: () => Promise<void>,
    ) => {
      const actor = { via: "builder", userId: seeded.userId } as const
      const input = {
        workspaceId: seeded.workspaceId,
        network: "meta",
        level,
        id,
        change,
      } as never
      const preview = await previewAdsEntityChange(input, actor)
      await between?.()
      const result = await updateAdsEntity(
        {
          ...(input as object),
          expected: preview.current ?? undefined,
          previewToken: preview.previewToken ?? "none",
        } as never,
        actor,
      )
      return { preview, result: result.result }
    }

    /** Empties the ledger of the workspace (a test step, not a product path). */
    const adsSpendCommitmentModelReset = async (seeded: Seeded) => {
      await db
        .delete(adsSpendCommitmentModel)
        .where(eq(adsSpendCommitmentModel.workspaceId, seeded.workspaceId))
    }

    /** The ids that stand for earlier turn-ons are read with their own budget, the rest as `base`. */
    const windowBudgets = new Map<string, string>()
    const useLive = (base: () => AdsEntityLiveRead) => {
      fakes.liveReader = ({ id }) => {
        const own = windowBudgets.get(id)
        return Promise.resolve(
          own
            ? liveOf({
                budget: { period: "daily", amount: own, remaining: null },
              })
            : base(),
        )
      }
    }

    const seedWindow = async (seeded: Seeded, key: string, budget: string) => {
      windowBudgets.set(key, budget)
      await campaign(seeded, key, { dailyBudget: budget })
      await turnOn(seeded, [key])
    }

    test("a raise that takes the 24-hour total past the maximum is refused by the preview, and by the apply when the ledger moved after the preview", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await seedWindow(seeded, "OTHER", "70.00")
      await campaign(seeded, "C1", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })
      await campaign(seeded, "C2", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })
      useLive(() => liveOf({}))

      const refusedAtPreview = await raise(seeded, "C1", {
        kind: "budget",
        amount: "60.00",
      })
      expect(refusedAtPreview.preview.refused).toBe("aboveMaximum")
      expect(refusedAtPreview.result.code).toBe("previewRequired")

      // Passes the preview with an empty window; another turn-on fills the window before the apply.
      await adsSpendCommitmentModelReset(seeded)
      const raced = await raise(
        seeded,
        "C2",
        { kind: "budget", amount: "60.00" },
        "campaign",
        async () => {
          await seedWindow(seeded, "OTHER2", "70.00")
        },
      )
      expect(raced.preview.refused).toBeNull()
      expect(raced.result).toMatchObject({ code: "aboveMaximum" })
      expect(fakes.sentChanges).toEqual([])
    })

    test("an allowed raise is counted before it is sent, at the larger amount", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await campaign(seeded, "C1", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })
      useLive(() => liveOf({}))

      const { result } = await raise(seeded, "C1", {
        kind: "budget",
        amount: "60.00",
      })

      expect(result.outcome).toBe("updated")
      expect(await commitments(seeded)).toEqual([
        expect.objectContaining({
          resourceKey: "campaign:C1",
          state: "counted",
          dailyMinor: "6000",
        }),
      ])
    })

    test("a raise the network definitely refuses puts the money back", async () => {
      const seeded = await seed()
      await campaign(seeded, "C1", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })
      useLive(() => liveOf({}))
      fakes.entityOutcome = "rejected"

      await raise(seeded, "C1", { kind: "budget", amount: "60.00" })

      expect(await commitments(seeded)).toEqual([
        expect.objectContaining({
          resourceKey: "campaign:C1",
          state: "released",
        }),
      ])
    })

    test("a lowering, or a raise of an object that is off, is not held against the ledger", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await seedWindow(seeded, "OTHER", "70.00")
      await campaign(seeded, "ON", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })
      await campaign(seeded, "OFF", { dailyBudget: "40.00" })
      useLive(() => liveOf({}))

      const lowered = await raise(seeded, "ON", {
        kind: "budget",
        amount: "20.00",
      })
      const paused = await raise(seeded, "OFF", {
        kind: "budget",
        amount: "70.00",
      })

      expect(lowered.result).toMatchObject({ outcome: "updated" })
      expect(paused.result.code).toBeUndefined()
      expect(paused.result).toMatchObject({ outcome: "updated" })
      expect((await commitments(seeded)).map((row) => row.resourceKey)).toEqual(
        ["campaign:OTHER"],
      )
    })

    test("a shorter run of a lifetime budget raises the daily rate: held against the ledger like a bigger budget", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await seedWindow(seeded, "OTHER", "60.00")
      const parent = await campaign(seeded, "P", {})
      await adSet(seeded, parent, "P", "S1", {
        lifetimeBudget: "300.00",
        configuredStatus: "ACTIVE",
        endAt: new Date(Date.now() + 10 * 24 * HOUR_MS),
      })
      useLive(() =>
        liveOf({
          budget: { period: "lifetime", amount: "300.00", remaining: "300.00" },
          daysLeft: 10,
          spent: "0.00",
          schedule: {
            startAt: utcSeconds(Date.now() - 24 * HOUR_MS),
            endAt: utcSeconds(Date.now() + 10 * 24 * HOUR_MS),
          },
        }),
      )

      // 300 over about 6 days is 50 a day: fine alone, but 60 + 50 is past 100.
      const { preview, result } = await raise(
        seeded,
        "S1",
        {
          kind: "schedule",
          edge: "end",
          at: utcSeconds(Date.now() + 5.5 * 24 * HOUR_MS),
        },
        "adSet",
      )

      expect(preview.refused).toBe("aboveMaximum")
      expect(result.code).toBe("previewRequired")
      expect(fakes.sentChanges).toEqual([])
    })
  })

  test("a publish judges the whole campaign: its own budget, or its other ad sets that are on, with the wizard's ad set", async () => {
    const seeded = await seed()
    await setMaximum(seeded, "100")
    const parent = await campaign(seeded, "CAMP", {})
    await adSet(seeded, parent, "CAMP", "OLD", {
      dailyBudget: "90.00",
      configuredStatus: "ACTIVE",
    })
    const publish = async (campaignId: string) =>
      await guardPublish({
        workspaceId: seeded.workspaceId,
        adAccountKey: "act_1",
        campaignId,
        adSetId: "NEW",
        dailyMinor: 2000n,
        confirmSpend: false,
      })

    // 90 (already on, switched on with the campaign) + 20 (the wizard's) is past 100.
    expect(await publish("CAMP")).toEqual({
      kind: "refused",
      code: "aboveMaximum",
    })

    // A campaign the sync has not seen yet is read from Meta; when Meta cannot answer, a maximum refuses it.
    fakes.liveReader = ({ level }) =>
      Promise.resolve(
        level === "campaign"
          ? ({ state: "refused", code: "notFound" } as const)
          : liveBudget("20.00"),
      )
    expect(await publish("UNSYNCED")).toEqual({
      kind: "refused",
      code: "inventoryUnavailable",
    })
    // ... and when Meta answers, that answer is judged (here: no budget on the campaign, so the wizard's ad set alone).
    fakes.liveReader = ({ level }) =>
      Promise.resolve(
        level === "campaign" ? liveBudget(null) : liveBudget("20.00"),
      )
    expect(await publish("UNSYNCED")).toMatchObject({ kind: "proceed" })
    // ... and a campaign that holds a budget there is judged by it.
    fakes.liveReader = ({ level }) =>
      Promise.resolve(
        level === "campaign" ? liveBudget("150.00") : liveBudget("20.00"),
      )
    expect(await publish("UNSYNCED")).toEqual({
      kind: "refused",
      code: "aboveMaximum",
    })

    // A campaign that holds the budget: that budget, not the ad set's own.
    await campaign(seeded, "CBO", { dailyBudget: "150.00" })
    expect(await publish("CBO")).toEqual({
      kind: "refused",
      code: "aboveMaximum",
    })
  })

  describe("a turn-on or raise whose spend cannot be checked is refused when a maximum is set", () => {
    const stale = () => new Date(Date.now() - 48 * HOUR_MS)

    test("a publish of a campaign that is known but stale is refused with a maximum, and passes without one", async () => {
      const seeded = await seed()
      await campaign(seeded, "OLD", { lastSeenAt: stale() })
      const publish = async () =>
        await guardPublish({
          workspaceId: seeded.workspaceId,
          adAccountKey: "act_1",
          campaignId: "OLD",
          adSetId: "NEW",
          dailyMinor: 2000n,
          confirmSpend: false,
        })

      expect(await publish()).toMatchObject({ kind: "proceed" })

      await setMaximum(seeded, "100")
      expect(await publish()).toEqual({
        kind: "refused",
        code: "inventoryUnavailable",
      })
    })

    const rise = async (
      seeded: Seeded,
      id: string,
      liveStatus: string | null,
    ) => {
      fakes.liveReader = () =>
        Promise.resolve({
          state: "ok",
          live: {
            adAccountId: "act_1",
            currency: "USD",
            decimals: 2,
            name: null,
            configuredStatus: liveStatus,
            budget: { period: "daily", amount: "40.00", remaining: null },
            inheritedBudget: null,
            spendCap: null,
            schedule: { startAt: null, endAt: null },
            bid: { amount: null, strategy: null },
            minimumBudget: null,
            daysLeft: null,
            spent: null,
            observedAt: new Date(),
            inventory: {},
          } as unknown as AdsEntityLive,
        })
      const actor = { via: "builder", userId: seeded.userId } as const
      const input = {
        workspaceId: seeded.workspaceId,
        network: "meta",
        level: "campaign",
        id,
        change: { kind: "budget", amount: "60.00" },
      } as never
      const preview = await previewAdsEntityChange(input, actor)
      return {
        preview,
        result: (
          await updateAdsEntity(
            {
              ...(input as object),
              expected: preview.current ?? undefined,
              previewToken: preview.previewToken ?? "none",
            } as never,
            actor,
          )
        ).result,
      }
    }

    test("a raise whose object the inventory does not know and the network does not say is on is refused with a maximum, and passes without one", async () => {
      const seeded = await seed()
      const answer = await rise(seeded, "GHOST", null)
      expect(answer.result.outcome).toBe("updated")

      await setMaximum(seeded, "100")
      const refused = await rise(seeded, "GHOST", null)
      expect(refused.preview.refused).toBe("inventoryUnavailable")
      expect(refused.result.code).toBe("previewRequired")
    })

    test("a raise of an object the inventory last saw long ago is refused with a maximum", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await campaign(seeded, "OLD", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
        lastSeenAt: stale(),
      })

      const answer = await rise(seeded, "OLD", null)

      expect(answer.preview.refused).toBe("inventoryUnavailable")
    })

    test("the network's own answer decides: off is not judged, on is judged, whatever the inventory shows", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      // Other money in the window, so a judged raise is refused.
      await campaign(seeded, "OTHER", { dailyBudget: "70.00" })
      await turnOn(seeded, ["OTHER"])
      await campaign(seeded, "OFF", {
        dailyBudget: "40.00",
        configuredStatus: "ACTIVE",
      })

      expect((await rise(seeded, "OFF", "PAUSED")).preview.refused).toBeNull()
      expect((await rise(seeded, "GHOST", "ACTIVE")).preview.refused).toBe(
        "aboveMaximum",
      )
    })

    test("an object something turned on through this product counts as on with no status from the network", async () => {
      const seeded = await seed()
      await setMaximum(seeded, "100")
      await campaign(seeded, "OTHER", { dailyBudget: "70.00" })
      await turnOn(seeded, ["OTHER"])
      // Not in the inventory at all, but the ledger knows it was turned on.
      await db.insert(adsSpendCommitmentModel).values({
        workspaceId: seeded.workspaceId,
        network: "meta",
        adAccountKey: "act_1",
        resourceKey: "campaign:LEDGER",
        currency: "USD",
        dailyMinor: "4000",
        source: "activation",
        state: "counted",
      })

      expect((await rise(seeded, "LEDGER", null)).preview.refused).toBe(
        "aboveMaximum",
      )
    })
  })

  describe("a TikTok budget scheduled for midnight is not judged on the old one", () => {
    const tiktokTree = async () => {
      const seeded = await seed("tiktok")
      const campaignId = await campaign(seeded, "C", {
        configuredStatus: "DISABLE",
      })
      await adSet(seeded, campaignId, "C", "A1", { configuredStatus: "ENABLE" })
      await adSet(seeded, campaignId, "C", "A2", {
        configuredStatus: "DISABLE",
        dailyBudget: "10.00",
      })
      return seeded
    }

    test("switching the ad group on directly is refused while its budget change is pending, and sent when none is", async () => {
      const seeded = await tiktokTree()
      fakes.pending = "pending"
      const refused = await turnOn(seeded, ["A2"], {
        network: "tiktok",
        level: "adSet",
      })
      expect(codes(refused)).toEqual(["tooSoon"])
      expect(sent).toEqual([])

      fakes.pending = "none"
      expect(
        codes(
          await turnOn(seeded, ["A2"], { network: "tiktok", level: "adSet" }),
        ),
      ).toEqual(["updated"])
    })

    test("switching its campaign on is refused while an ad group that turns on with it has one pending", async () => {
      const seeded = await tiktokTree()
      fakes.pending = "pending"
      const refused = await turnOn(seeded, ["C"], { network: "tiktok" })
      expect(codes(refused)).toEqual(["tooSoon"])
      expect(sent).toEqual([])
    })

    test("the writer is handed the budgets the guard judged, for its last look under the slot", async () => {
      const seeded = await tiktokTree()
      expect(
        codes(
          await turnOn(seeded, ["A2"], { network: "tiktok", level: "adSet" }),
        ),
      ).toEqual(["updated"])
      const [counted] = fakes.countedBudgets as {
        amount: string
      }[]
      expect(fakes.countedBudgets).toEqual([
        {
          adAccountKey: "act_1",
          level: "adSet",
          key: "A2",
          period: "daily",
          amount: expect.any(String),
        },
      ])
      // The stored decimal text may carry more zeros; the writer compares numbers.
      expect(Number(counted?.amount)).toBe(10)
    })

    test("the writer is also told which objects the verdict depends on: the parent that holds the budget, the ad groups that turn on with a campaign", async () => {
      const seeded = await seed("tiktok")
      const parent = await campaign(seeded, "P", {
        configuredStatus: "ENABLE",
        dailyBudget: "50.00",
      })
      await adSet(seeded, parent, "P", "P1", { configuredStatus: "DISABLE" })
      await turnOn(seeded, ["P1"], { network: "tiktok", level: "adSet" })
      expect(new Set(fakes.watched as string[])).toEqual(new Set(["P1", "P"]))

      const other = await tiktokTree()
      await turnOn(other, ["C"], { network: "tiktok" })
      expect(new Set(fakes.watched as string[])).toEqual(new Set(["C", "A1"]))
    })

    test("a campaign that holds a budget of its own is refused too while an ad group that turns on with it has one pending", async () => {
      const seeded = await seed("tiktok")
      const campaignId = await campaign(seeded, "D", {
        configuredStatus: "DISABLE",
        dailyBudget: "50.00",
      })
      await adSet(seeded, campaignId, "D", "D1", { configuredStatus: "ENABLE" })
      fakes.pending = "pending"
      const refused = await turnOn(seeded, ["D"], { network: "tiktok" })
      expect(codes(refused)).toEqual(["tooSoon"])
      expect(sent).toEqual([])
    })

    test("a bulk status call is refused as a whole", async () => {
      const seeded = await tiktokTree()
      fakes.pending = "pending"
      const refused = await turnOn(seeded, ["A1", "A2"], {
        network: "tiktok",
        level: "adSet",
      })
      expect(codes(refused)).toEqual(["tooSoon", "tooSoon"])
      expect(sent).toEqual([])
    })

    test("a pending state that cannot be read refuses, fail closed", async () => {
      const seeded = await tiktokTree()
      fakes.pending = "unreadable"
      const refused = await turnOn(seeded, ["A2"], {
        network: "tiktok",
        level: "adSet",
      })
      expect(codes(refused)).toEqual(["providerUnavailable"])
      expect(sent).toEqual([])
    })

    test("the execution of an approved staged change is judged the same way", async () => {
      const seeded = await tiktokTree()
      fakes.pending = "pending"
      const refused = await turnOn(seeded, ["A2"], {
        network: "tiktok",
        level: "adSet",
        approved: approvedExecutionOf(null),
      })
      expect(codes(refused)).toEqual(["tooSoon"])
      expect(sent).toEqual([])
    })
  })
})
