// @vitest-environment node

/**
 * The create ledger (Stage 5 PR 1a) on a real database with a FAKE VENDOR: a
 * lost answer is adopted by its marker and never sent again, silence never
 * permits a second send, several matches are refused, a stale worker writes
 * nothing, the outbox survives a lost queue add, and cleanup deletes only what
 * the request made. The fake registers through the same function a real adapter
 * will use. Commits for real, so each test deletes its workspace and users.
 */

import { db, eq, inArray, sql } from "@chatbotx.io/database/client"
import { adsCreateRepository } from "@chatbotx.io/database/repositories/ads-create"
import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import {
  adsCreateRequestModel,
  adsCreateStepModel,
  adsSpendCommitmentModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { adsCreateQueue } from "@chatbotx.io/worker-config"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { acceptAdsCreate } from "../../src/ads-create/accept"
import {
  removeAdsCreatedParts,
  resumeAdsCreate,
} from "../../src/ads-create/actions"
import { registerAdsCreateAdapter } from "../../src/ads-create/adapter"
import { dispatchDueCreateRequests } from "../../src/ads-create/dispatch"
import { runAdsCreateRequest } from "../../src/ads-create/run"
import { getAdsCreateRequest } from "../../src/ads-create/view"
import { purgeExpiredAdsChanges } from "../../src/ads-entity-management/change-retention"
import {
  FakeVendor,
  type VendorObject,
} from "../helpers/fake-ads-create-vendor"

const state = vi.hoisted(() => ({ freezeReason: null as string | null }))

vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: async () => ({
    freezeReason: state.freezeReason,
  }),
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  adsCreateQueue: { add: vi.fn(async () => undefined) },
}))

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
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

describe.skipIf(!realDatabaseUrl())("ads create ledger", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []
  let vendor: FakeVendor
  let storeDown = false
  const add = vi.mocked(adsCreateQueue.add)

  beforeEach(() => {
    vendor = new FakeVendor()
    registerAdsCreateAdapter("fake.tree", vendor.adapter())
    state.freezeReason = null
    storeDown = false
    delete process.env.ADS_WRITES_DISABLED
    add.mockReset()
    add.mockResolvedValue(undefined as never)
    vi.spyOn(distributedStore, "incrWithWindow").mockImplementation(
      // biome-ignore lint/suspicious/useAwait: stands in for an async store call
      async () => {
        if (storeDown) {
          throw new Error("redis down")
        }
        return 1
      },
    )
    // biome-ignore lint/suspicious/useAwait: stands in for an async store call
    vi.spyOn(distributedStore, "getKeyOwner").mockImplementation(async () => {
      if (storeDown) {
        throw new Error("redis down")
      }
      return null
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    delete process.env.ADS_WRITES_DISABLED
    if (workspaceIds.length > 0) {
      await db
        .delete(workspaceModel)
        .where(inArray(workspaceModel.id, workspaceIds.splice(0)))
    }
    if (userIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, userIds.splice(0)))
    }
  })

  const seed = async () => {
    const [user] = await db
      .insert(userModel)
      .values({ email: `ads-create-${createId()}@example.test` })
      .returning({ id: userModel.id })
    userIds.push(user?.id ?? "")
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ads-create-${createId()}`, ownerId: user?.id ?? "" })
      .returning({ id: workspaceModel.id })
    workspaceIds.push(workspace?.id ?? "")
    return { workspaceId: workspace?.id ?? "", userId: user?.id ?? "" }
  }

  const actorOf = (userId: string) => ({ via: "builder" as const, userId })

  const tree = (
    workspaceId: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    workspaceId,
    kind: "fake.tree",
    network: "meta",
    adAccountKey: "act_1",
    connection: { kind: "messagingAds", id: "conn-1" },
    steps: [
      { kind: "campaign", name: "Spring", payload: {} },
      { kind: "adSet", name: "Spring set", payload: {}, parentStepIndex: 0 },
      { kind: "ad", name: "Spring ad", payload: {}, parentStepIndex: 1 },
    ],
    ...overrides,
  })

  const accept = async (
    workspaceId: string,
    userId: string,
    key = createId(),
    overrides: Record<string, unknown> = {},
  ) =>
    await acceptAdsCreate(tree(workspaceId, overrides), actorOf(userId), {
      idempotencyKey: key,
    })

  /** Makes the request workable now and runs the worker once, as the queue would. */
  const run = async (workspaceId: string, requestId: string) => {
    await db
      .update(adsCreateRequestModel)
      .set({ nextRunAt: sql`CURRENT_TIMESTAMP - interval '1 second'` })
      .where(eq(adsCreateRequestModel.id, requestId))
    const [request] = await db
      .select()
      .from(adsCreateRequestModel)
      .where(eq(adsCreateRequestModel.id, requestId))
    await runAdsCreateRequest({
      workspaceId,
      requestId,
      dispatchCount: request?.dispatchCount ?? 0,
    })
  }

  const stepsOf = async (requestId: string) =>
    await db
      .select()
      .from(adsCreateStepModel)
      .where(eq(adsCreateStepModel.requestId, requestId))
      .orderBy(adsCreateStepModel.stepIndex)

  const requestOf = async (requestId: string) => {
    const [request] = await db
      .select()
      .from(adsCreateRequestModel)
      .where(eq(adsCreateRequestModel.id, requestId))
    return request
  }

  describe("accepting a request", () => {
    test("the request, its steps and its reservation are claimed in one commit, then handed to the queue", async () => {
      const { workspaceId, userId } = await seed()

      const { requestId, replay } = await accept(workspaceId, userId, "k1", {
        budgets: [
          {
            stepIndex: 1,
            budgetKind: "adSet",
            currency: "USD",
            dailyAmount: "10.50",
          },
        ],
      })

      expect(replay).toBe(false)
      const steps = await stepsOf(requestId)
      expect(steps.map((step) => [step.stepIndex, step.state])).toEqual([
        [0, "intent"],
        [1, "intent"],
        [2, "intent"],
      ])
      const [reservation] = await db
        .select()
        .from(adsSpendCommitmentModel)
        .where(eq(adsSpendCommitmentModel.requestId, requestId))
      expect(reservation).toMatchObject({
        state: "reserved",
        source: "create",
        dailyMinor: "1050",
        resourceKey: `pending:${requestId}:1`,
        budgetKind: "adSet",
      })
      expect(add).toHaveBeenCalledTimes(1)
      expect((await requestOf(requestId))?.dispatchCount).toBe(1)
    })

    test("the same key answers with the stored request; another input with that key is refused", async () => {
      const { workspaceId, userId } = await seed()
      const first = await accept(workspaceId, userId, "same-key")

      const again = await accept(workspaceId, userId, "same-key")
      expect(again).toEqual({ requestId: first.requestId, replay: true })
      expect(
        await db
          .select({ id: adsCreateRequestModel.id })
          .from(adsCreateRequestModel)
          .where(eq(adsCreateRequestModel.workspaceId, workspaceId)),
      ).toHaveLength(1)

      await expect(
        accept(workspaceId, userId, "same-key", {
          steps: [{ kind: "campaign", name: "Other", payload: {} }],
        }),
      ).rejects.toMatchObject({
        code: "idempotencyKeyReused",
        httpStatusCode: 422,
      })
    })

    test("five concurrent accepts of one key make one request", async () => {
      const { workspaceId, userId } = await seed()

      const answers = await Promise.all(
        Array.from({ length: 5 }, () =>
          accept(workspaceId, userId, "race-key"),
        ),
      )

      expect(new Set(answers.map((answer) => answer.requestId)).size).toBe(1)
      expect(answers.filter((answer) => !answer.replay)).toHaveLength(1)
      expect(
        await db
          .select({ id: adsCreateStepModel.id })
          .from(adsCreateStepModel)
          .where(eq(adsCreateStepModel.workspaceId, workspaceId)),
      ).toHaveLength(3)
    })

    test("a create without a key is refused and nothing is stored", async () => {
      const { workspaceId, userId } = await seed()

      await expect(accept(workspaceId, userId, "  ")).rejects.toMatchObject({
        code: "idempotencyKeyRequired",
      })
      expect(
        await db
          .select({ id: adsCreateRequestModel.id })
          .from(adsCreateRequestModel)
          .where(eq(adsCreateRequestModel.workspaceId, workspaceId)),
      ).toHaveLength(0)
    })

    test("a kind with no adapter (real networks are off) is refused", async () => {
      const { workspaceId, userId } = await seed()

      await expect(
        accept(workspaceId, userId, "k", { kind: "meta.campaign" }),
      ).rejects.toMatchObject({ code: "createNotSupported" })
    })

    test("a frozen workspace and a store that cannot count refuse before anything is stored", async () => {
      const { workspaceId, userId } = await seed()
      state.freezeReason = "ownerBlocked"
      await expect(accept(workspaceId, userId, "a")).rejects.toMatchObject({
        code: "workspaceFrozen",
      })
      state.freezeReason = null
      storeDown = true
      await expect(accept(workspaceId, userId, "b")).rejects.toMatchObject({
        code: "providerUnavailable",
      })
      expect(
        await db
          .select({ id: adsCreateRequestModel.id })
          .from(adsCreateRequestModel)
          .where(eq(adsCreateRequestModel.workspaceId, workspaceId)),
      ).toHaveLength(0)
    })

    test("a workspace being purged takes no new request", async () => {
      const { workspaceId, userId } = await seed()
      await db
        .update(workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(workspaceModel.id, workspaceId))

      await expect(accept(workspaceId, userId, "p")).rejects.toMatchObject({
        code: "workspaceFrozen",
      })
    })

    test("a budget above the enforced maximum refuses and stores nothing; ten small ones cannot get past it", async () => {
      const { workspaceId, userId } = await seed()
      await adsSettingsRepository.changeSpendGuardRails({
        workspaceId,
        maximums: { USD: "100" },
      })
      const budget = (dailyAmount: string) => ({
        budgets: [
          {
            stepIndex: 0,
            budgetKind: "campaign",
            currency: "USD",
            dailyAmount,
          },
        ],
      })

      await expect(
        accept(workspaceId, userId, "big", budget("100.01")),
      ).rejects.toMatchObject({ code: "aboveMaximum" })
      for (let index = 0; index < 5; index += 1) {
        await accept(workspaceId, userId, `small-${index}`, budget("20.00"))
      }

      await expect(
        accept(workspaceId, userId, "small-5", budget("1.00")),
      ).rejects.toMatchObject({ code: "aboveMaximum" })
      expect(
        await db
          .select({ id: adsCreateRequestModel.id })
          .from(adsCreateRequestModel)
          .where(eq(adsCreateRequestModel.workspaceId, workspaceId)),
      ).toHaveLength(5)
    })
  })

  describe("running a request", () => {
    test("steps are sent in order, each with its parent's id, and the reservation takes the object's identity", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k", {
        budgets: [
          {
            stepIndex: 1,
            budgetKind: "adSet",
            currency: "USD",
            dailyAmount: "5.00",
          },
        ],
      })

      await run(workspaceId, requestId)

      expect(vendor.sends.map((send) => send.kind)).toEqual([
        "campaign",
        "adSet",
        "ad",
      ])
      expect(vendor.objects.map((object) => object.parentId)).toEqual([
        null,
        "v1",
        "v2",
      ])
      expect(vendor.objects[0]?.name).toBe(`Spring [cbx:${requestId}.0.1]`)
      expect((await requestOf(requestId))?.state).toBe("done")
      const [reservation] = await db
        .select()
        .from(adsSpendCommitmentModel)
        .where(eq(adsSpendCommitmentModel.requestId, requestId))
      expect(reservation?.resourceKey).toBe("adSet:v2")
    })

    test("a lost answer is adopted by its marker and never sent again", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = (context) =>
        context.step.index === 1 ? "createThenLoseAnswer" : "create"

      await run(workspaceId, requestId)
      expect((await stepsOf(requestId)).map((step) => step.state)).toEqual([
        "created",
        "unknown",
        "intent",
      ])

      await run(workspaceId, requestId)

      const steps = await stepsOf(requestId)
      expect(steps.map((step) => step.state)).toEqual([
        "created",
        "adopted",
        "created",
      ])
      expect(steps[1]?.vendorObjectId).toBe("v2")
      expect(vendor.sends.filter((send) => send.kind === "adSet")).toHaveLength(
        1,
      )
      expect(vendor.objects).toHaveLength(3)
      // The step after the adopted one is made under the adopted object, not under nothing.
      expect(vendor.objects.map((object) => object.parentId)).toEqual([
        null,
        "v1",
        "v2",
      ])
      expect((await requestOf(requestId))?.state).toBe("done")
    })

    test("a worker that loses its lease mid-send cannot store the answer; the next run adopts the object, no second send", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      const adapter = vendor.adapter()
      registerAdsCreateAdapter("fake.tree", {
        ...adapter,
        send: async (context) => {
          const outcome = await adapter.send(context)
          // The lease runs out while the vendor call is in flight.
          await db
            .update(adsCreateRequestModel)
            .set({ leaseUntil: sql`CURRENT_TIMESTAMP - interval '1 second'` })
            .where(eq(adsCreateRequestModel.id, requestId))
          return outcome
        },
      })

      await run(workspaceId, requestId)

      expect((await stepsOf(requestId))[0]?.state).toBe("sent")
      expect(vendor.objects).toHaveLength(1)

      registerAdsCreateAdapter("fake.tree", vendor.adapter())
      await run(workspaceId, requestId)

      expect(
        vendor.sends.filter((send) => send.kind === "campaign"),
      ).toHaveLength(1)
      expect((await stepsOf(requestId))[0]?.state).toBe("adopted")
      expect((await requestOf(requestId))?.state).toBe("done")
    })

    test("an object that appears late is adopted, not duplicated", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = (context) =>
        context.step.index === 0 ? "createThenLoseAnswer" : "create"
      vendor.hideForLookups = 2

      await run(workspaceId, requestId)
      await run(workspaceId, requestId)
      let first = (await stepsOf(requestId))[0]
      expect(first).toMatchObject({ state: "unknown", emptyReads: 1 })
      await run(workspaceId, requestId)
      first = (await stepsOf(requestId))[0]
      expect(first).toMatchObject({ state: "unknown", emptyReads: 2 })

      await run(workspaceId, requestId)

      expect((await stepsOf(requestId))[0]?.state).toBe("adopted")
      expect(
        vendor.sends.filter((send) => send.kind === "campaign"),
      ).toHaveLength(1)
      expect(
        vendor.objects.filter((object) => object.kind === "campaign"),
      ).toHaveLength(1)
    })

    test("silence is never a licence to send again: empty reads, an incomplete read and a resume only read", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = () => "silence"

      await run(workspaceId, requestId)
      await run(workspaceId, requestId)
      vendor.lookupComplete = false
      await run(workspaceId, requestId)
      // Past the polling horizon the request waits for a person.
      await db
        .update(adsCreateRequestModel)
        .set({ pollingStartedAt: sql`CURRENT_TIMESTAMP - interval '25 hours'` })
        .where(eq(adsCreateRequestModel.id, requestId))
      await run(workspaceId, requestId)
      expect((await requestOf(requestId))?.state).toBe("needsAttention")

      await resumeAdsCreate({ workspaceId, requestId })
      await run(workspaceId, requestId)

      expect(vendor.sends).toHaveLength(1)
      expect((await stepsOf(requestId))[0]?.state).toBe("unknown")
      const view = await getAdsCreateRequest({ workspaceId, requestId })
      expect(view.lookAgain).toBe(true)
    })

    test("several objects with the marker are refused and shown; resume does not send", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = () => "createThenLoseAnswer"
      await run(workspaceId, requestId)
      // A second object carries the same marker (made by hand, or by a duplicate send elsewhere).
      const original = vendor.objects[0]
      vendor.objects.push({ ...(original as VendorObject), id: "dup" })

      await run(workspaceId, requestId)

      expect((await stepsOf(requestId))[0]?.state).toBe("ambiguous")
      expect((await requestOf(requestId))?.state).toBe("needsAttention")
      await expect(
        resumeAdsCreate({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "createAmbiguous" })
      expect(vendor.sends).toHaveLength(1)
    })

    test("a retryable refusal is sent again with a new marker; both markers are searched", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      let refused = false
      vendor.behavior = (context) => {
        if (context.step.index === 0 && !refused) {
          refused = true
          return "refuseRetryable"
        }
        return "create"
      }

      await run(workspaceId, requestId)
      expect((await stepsOf(requestId))[0]).toMatchObject({
        state: "refused",
        attempt: 1,
      })

      await run(workspaceId, requestId)

      const first = (await stepsOf(requestId))[0]
      expect(first).toMatchObject({ state: "created", attempt: 2 })
      expect(vendor.objects[0]?.name).toBe(`Spring [cbx:${requestId}.0.2]`)
      expect((await requestOf(requestId))?.state).toBe("done")
    })

    test("a final refusal stops the request; a person's resume sends a new attempt", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      let refuse = true
      vendor.behavior = () => (refuse ? "refuseFinal" : "create")

      await run(workspaceId, requestId)

      expect((await stepsOf(requestId))[0]?.state).toBe("failed")
      expect((await requestOf(requestId))?.state).toBe("needsAttention")
      refuse = false
      await resumeAdsCreate({ workspaceId, requestId })
      await run(workspaceId, requestId)

      expect((await stepsOf(requestId))[0]).toMatchObject({
        state: "created",
        attempt: 2,
      })
      expect((await requestOf(requestId))?.state).toBe("done")
    })

    test("two workers for one request send each step once", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      await db
        .update(adsCreateRequestModel)
        .set({ nextRunAt: sql`CURRENT_TIMESTAMP - interval '1 second'` })
        .where(eq(adsCreateRequestModel.id, requestId))
      const dispatchCount = (await requestOf(requestId))?.dispatchCount ?? 0

      await Promise.all([
        runAdsCreateRequest({ workspaceId, requestId, dispatchCount }),
        runAdsCreateRequest({ workspaceId, requestId, dispatchCount }),
      ])

      expect(vendor.sends).toHaveLength(3)
    })

    test("a job of an older dispatch generation, or before the request is due, does nothing", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      await runAdsCreateRequest({ workspaceId, requestId, dispatchCount: 0 })
      expect(vendor.sends).toHaveLength(0)

      await db
        .update(adsCreateRequestModel)
        .set({ nextRunAt: sql`CURRENT_TIMESTAMP + interval '1 hour'` })
        .where(eq(adsCreateRequestModel.id, requestId))
      await runAdsCreateRequest({ workspaceId, requestId, dispatchCount: 1 })

      expect(vendor.sends).toHaveLength(0)
    })

    test("the emergency switch stops sends (the request waits) but reads still run", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = (context) =>
        context.step.index === 0 ? "createThenLoseAnswer" : "create"
      await run(workspaceId, requestId)
      process.env.ADS_WRITES_DISABLED = "true"

      await run(workspaceId, requestId)

      expect((await stepsOf(requestId)).map((step) => step.state)).toEqual([
        "adopted",
        "intent",
        "intent",
      ])
      expect(vendor.sends).toHaveLength(1)
      const request = await requestOf(requestId)
      expect(request?.state).toBe("queued")
      expect(request?.nextRunAt.getTime()).toBeGreaterThan(
        Date.now() + 10 * 60_000,
      )
    })

    test("a store that cannot answer means no send", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      storeDown = true

      await run(workspaceId, requestId)

      expect(vendor.sends).toHaveLength(0)
      expect((await stepsOf(requestId))[0]?.state).toBe("intent")
    })

    test("a connection that lost its grant stops the request before anything is sent", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.access = "reconnectRequired"

      await run(workspaceId, requestId)

      expect(vendor.sends).toHaveLength(0)
      const request = await requestOf(requestId)
      expect(request).toMatchObject({
        state: "needsAttention",
        result: { code: "reconnectRequired" },
      })
    })

    test("a workspace that starts being purged sends nothing more (the answer of a send in flight is not stored)", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      await db
        .update(workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(workspaceModel.id, workspaceId))

      await run(workspaceId, requestId)

      expect(vendor.sends).toHaveLength(0)
      expect((await stepsOf(requestId))[0]?.state).toBe("intent")
    })
  })

  describe("the outbox", () => {
    /** The sweep takes whatever is due in the whole database (other suites' requests too, 50 at a time): sweep until this request was handed over. */
    const sweepUntilDispatched = async (
      requestId: string,
      dispatchCount: number,
    ) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await dispatchDueCreateRequests()
        if ((await requestOf(requestId))?.dispatchCount === dispatchCount) {
          return
        }
      }
    }

    test("a crash before the queue add is covered by the sweep; a lost add is retried after the window", async () => {
      const { workspaceId, userId } = await seed()
      add.mockRejectedValueOnce(new Error("queue down"))
      const { requestId } = await accept(workspaceId, userId, "k")
      // The accept's own add failed: the request says it was dispatched once, a moment ago.
      expect((await requestOf(requestId))?.dispatchCount).toBe(1)
      add.mockClear()

      // The sweep also hands over other tests' requests: only this one is looked at.
      await dispatchDueCreateRequests()
      expect((await requestOf(requestId))?.dispatchCount).toBe(1)

      await db
        .update(adsCreateRequestModel)
        .set({ dispatchedAt: sql`CURRENT_TIMESTAMP - interval '3 minutes'` })
        .where(eq(adsCreateRequestModel.id, requestId))
      await sweepUntilDispatched(requestId, 2)
      expect((await requestOf(requestId))?.dispatchCount).toBe(2)
      expect(add).toHaveBeenCalledWith(
        "run",
        expect.objectContaining({
          data: expect.objectContaining({ requestId, dispatchCount: 2 }),
        }),
        { jobId: `ads-create-${requestId}-2` },
      )
    })

    test("a request that was committed but never dispatched is picked up by the sweep", async () => {
      const { workspaceId, userId } = await seed()
      // The process died right after the commit: no dispatch stamp at all.
      const { requestId } = await accept(workspaceId, userId, "k")
      await db
        .update(adsCreateRequestModel)
        .set({ dispatchedAt: null, dispatchCount: 0 })
        .where(eq(adsCreateRequestModel.id, requestId))
      add.mockClear()

      await sweepUntilDispatched(requestId, 1)

      expect((await requestOf(requestId))?.dispatchCount).toBe(1)
      expect(add).toHaveBeenCalledWith(
        "run",
        expect.objectContaining({
          data: expect.objectContaining({ requestId, dispatchCount: 1 }),
        }),
        { jobId: `ads-create-${requestId}-1` },
      )
    })

    test("a request waiting for its next look is not handed out before its time", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      await db
        .update(adsCreateRequestModel)
        .set({
          dispatchedAt: null,
          nextRunAt: sql`CURRENT_TIMESTAMP + interval '10 minutes'`,
        })
        .where(eq(adsCreateRequestModel.id, requestId))

      add.mockClear()
      await dispatchDueCreateRequests()

      expect((await requestOf(requestId))?.dispatchCount).toBe(1)
      expect(add).not.toHaveBeenCalledWith(
        "run",
        expect.objectContaining({
          data: expect.objectContaining({ requestId }),
        }),
        expect.anything(),
      )
    })
  })

  describe("cleanup", () => {
    const finishedTree = async (workspaceId: string, userId: string) => {
      const { requestId } = await accept(workspaceId, userId, createId(), {
        budgets: [
          {
            stepIndex: 0,
            budgetKind: "campaign",
            currency: "USD",
            dailyAmount: "5.00",
          },
        ],
      })
      await run(workspaceId, requestId)
      return requestId
    }

    test("deletes only what the request made, newest first, stops the request and releases the reservation", async () => {
      const { workspaceId, userId } = await seed()
      vendor.behavior = (context) =>
        context.step.index === 1 ? "reuse" : "create"
      const requestId = await finishedTree(workspaceId, userId)

      const answer = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(answer.removed.map((part) => part.kind)).toEqual([
        "ad",
        "campaign",
      ])
      expect(answer.kept.map((part) => [part.kind, part.reason])).toEqual([
        ["adSet", "reused"],
      ])
      expect(
        vendor.objects.map((object) => [object.kind, object.deleted]),
      ).toEqual([
        ["campaign", true],
        ["adSet", false],
        ["ad", true],
      ])
      expect((await requestOf(requestId))?.state).toBe("stopped")
      const [reservation] = await db
        .select()
        .from(adsSpendCommitmentModel)
        .where(eq(adsSpendCommitmentModel.requestId, requestId))
      expect(reservation?.state).toBe("released")
      await expect(
        resumeAdsCreate({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "createStopped" })
    })

    test("a resource still in use is kept and its reservation stays; a second cleanup finishes the job", async () => {
      const { workspaceId, userId } = await seed()
      const requestId = await finishedTree(workspaceId, userId)
      vendor.removeOutcome = (resource) =>
        resource.kind === "campaign" ? "inUse" : "removed"

      const first = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(first.kept).toEqual([
        expect.objectContaining({ kind: "campaign", reason: "inUse" }),
      ])
      const [held] = await db
        .select()
        .from(adsSpendCommitmentModel)
        .where(eq(adsSpendCommitmentModel.requestId, requestId))
      expect(held?.state).toBe("reserved")

      vendor.removeOutcome = () => "removed"
      const second = await removeAdsCreatedParts({ workspaceId, requestId })
      expect(second.removed.map((part) => part.kind)).toEqual(["campaign"])
    })

    test("a part that may exist but was never confirmed is reported, not guessed at", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = (context) =>
        context.step.index === 1 ? "silence" : "create"
      await run(workspaceId, requestId)

      const answer = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(answer.kept).toEqual([
        expect.objectContaining({ kind: "adSet", reason: "unresolved" }),
      ])
      expect(answer.removed.map((part) => part.kind)).toEqual(["campaign"])
    })

    test("a request a worker holds cannot be cleaned up; a stopped request is never worked on again", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      await db
        .update(adsCreateRequestModel)
        .set({
          leaseToken: "worker",
          leaseUntil: sql`CURRENT_TIMESTAMP + interval '1 minute'`,
        })
        .where(eq(adsCreateRequestModel.id, requestId))

      await expect(
        removeAdsCreatedParts({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "idempotencyKeyConflict" })

      await db
        .update(adsCreateRequestModel)
        .set({ leaseToken: null, leaseUntil: null })
        .where(eq(adsCreateRequestModel.id, requestId))
      await removeAdsCreatedParts({ workspaceId, requestId })
      await run(workspaceId, requestId)

      expect(vendor.sends).toHaveLength(0)
      expect((await requestOf(requestId))?.state).toBe("stopped")
    })

    test("a cleanup that loses its lease stops removing and does not claim what it did not settle", async () => {
      const { workspaceId, userId } = await seed()
      const requestId = await finishedTree(workspaceId, userId)
      const adapter = vendor.adapter()
      let removals = 0
      registerAdsCreateAdapter("fake.tree", {
        ...adapter,
        remove: async (context) => {
          removals += 1
          const outcome = await adapter.remove(context)
          // Another cleanup takes the request over while this one is still deleting.
          await db
            .update(adsCreateRequestModel)
            .set({
              leaseToken: "other",
              leaseUntil: sql`CURRENT_TIMESTAMP + interval '1 minute'`,
            })
            .where(eq(adsCreateRequestModel.id, requestId))
          return outcome
        },
      })

      const answer = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(removals).toBe(1)
      expect(answer.removed.map((part) => part.kind)).toEqual(["ad"])
      expect(answer.kept.map((part) => part.reason)).toEqual([
        "failed",
        "failed",
      ])
    })

    test("cleanup has the gates of accepting: a frozen workspace or a write admission that refuses takes no lease and deletes nothing", async () => {
      const { workspaceId, userId } = await seed()
      const requestId = await finishedTree(workspaceId, userId)

      state.freezeReason = "ownerBlocked"
      await expect(
        removeAdsCreatedParts({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "workspaceFrozen" })
      state.freezeReason = null
      storeDown = true
      await expect(
        removeAdsCreatedParts({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "providerUnavailable" })
      storeDown = false
      process.env.ADS_WRITES_DISABLED = "true"
      await expect(
        removeAdsCreatedParts({ workspaceId, requestId }),
      ).rejects.toMatchObject({ code: "providerUnavailable" })

      expect(vendor.objects.every((object) => !object.deleted)).toBe(true)
      expect((await requestOf(requestId))?.state).toBe("done")
    })

    test("a switch flipped in the middle of a cleanup stops the next delete", async () => {
      const { workspaceId, userId } = await seed()
      const requestId = await finishedTree(workspaceId, userId)
      const adapter = vendor.adapter()
      registerAdsCreateAdapter("fake.tree", {
        ...adapter,
        remove: async (context) => {
          const outcome = await adapter.remove(context)
          process.env.ADS_WRITES_DISABLED = "true"
          return outcome
        },
      })

      const answer = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(answer.removed.map((part) => part.kind)).toEqual(["ad"])
      expect(answer.kept.map((part) => part.reason)).toEqual([
        "failed",
        "failed",
      ])
      expect(vendor.objects.filter((object) => object.deleted)).toHaveLength(1)
    })

    test("a lost connection keeps the parts and still stops the request", async () => {
      const { workspaceId, userId } = await seed()
      const requestId = await finishedTree(workspaceId, userId)
      vendor.access = "reconnectRequired"

      const answer = await removeAdsCreatedParts({ workspaceId, requestId })

      expect(answer.removed).toEqual([])
      expect(answer.kept.map((part) => part.reason)).toEqual([
        "failed",
        "failed",
        "failed",
      ])
      expect(answer.state).toBe("stopped")
    })
  })

  describe("a request that is not the caller's", () => {
    test("another workspace's request is not found", async () => {
      const first = await seed()
      const other = await seed()
      const { requestId } = await accept(first.workspaceId, first.userId, "k")

      await expect(
        getAdsCreateRequest({ workspaceId: other.workspaceId, requestId }),
      ).rejects.toMatchObject({ httpStatusCode: 404 })
      await expect(
        resumeAdsCreate({ workspaceId: other.workspaceId, requestId }),
      ).rejects.toMatchObject({ httpStatusCode: 404 })
      await expect(
        removeAdsCreatedParts({ workspaceId: other.workspaceId, requestId }),
      ).rejects.toMatchObject({ httpStatusCode: 404 })
    })
  })

  describe("the view", () => {
    test("two empty reads and ten minutes make a part `notFoundYet` (a screen hint only)", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k")
      vendor.behavior = () => "silence"
      await run(workspaceId, requestId)
      await run(workspaceId, requestId)
      await run(workspaceId, requestId)
      await db
        .update(adsCreateStepModel)
        .set({ firstSentAt: sql`CURRENT_TIMESTAMP - interval '11 minutes'` })
        .where(eq(adsCreateStepModel.requestId, requestId))

      const view = await getAdsCreateRequest({ workspaceId, requestId })

      expect(view.steps[0]).toMatchObject({
        state: "unknown",
        notFoundYet: true,
      })
      expect(view.steps[0]?.name).toBe("Spring")
      expect(vendor.sends).toHaveLength(1)
    })
  })

  describe("retention and purge", () => {
    test("an old finished request goes with its steps and commitments; a recent one stays", async () => {
      const { workspaceId, userId } = await seed()
      const old = await accept(workspaceId, userId, "old", {
        budgets: [
          {
            stepIndex: 0,
            budgetKind: "campaign",
            currency: "USD",
            dailyAmount: "1.00",
          },
        ],
      })
      const recent = await accept(workspaceId, userId, "recent")
      await run(workspaceId, old.requestId)
      await run(workspaceId, recent.requestId)
      await db
        .update(adsCreateRequestModel)
        .set({ finishedAt: sql`CURRENT_TIMESTAMP - interval '26 months'` })
        .where(eq(adsCreateRequestModel.id, old.requestId))

      await purgeExpiredAdsChanges()

      expect(await requestOf(old.requestId)).toBeUndefined()
      expect(await stepsOf(old.requestId)).toHaveLength(0)
      expect(
        await db
          .select({ id: adsSpendCommitmentModel.id })
          .from(adsSpendCommitmentModel)
          .where(eq(adsSpendCommitmentModel.requestId, old.requestId)),
      ).toHaveLength(0)
      expect(await requestOf(recent.requestId)).toBeDefined()
    })

    test("deleting the workspace removes the whole ledger", async () => {
      const { workspaceId, userId } = await seed()
      const { requestId } = await accept(workspaceId, userId, "k", {
        budgets: [
          {
            stepIndex: 0,
            budgetKind: "campaign",
            currency: "USD",
            dailyAmount: "1.00",
          },
        ],
      })

      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))

      expect(await requestOf(requestId)).toBeUndefined()
      expect(
        await adsCreateRepository.listSteps({ workspaceId, requestId }),
      ).toHaveLength(0)
      expect(
        await db
          .select({ id: adsSpendCommitmentModel.id })
          .from(adsSpendCommitmentModel)
          .where(eq(adsSpendCommitmentModel.workspaceId, workspaceId)),
      ).toHaveLength(0)
    })
  })
})
