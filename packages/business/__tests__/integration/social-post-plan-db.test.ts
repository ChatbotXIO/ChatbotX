// @vitest-environment node

/**
 * The content plan against a real Postgres: one plan per workspace can be
 * `drafting` (the partial unique index), and a seller's edit of one line never
 * overwrites a worker's write to another. Needs migration
 * `add_social_post_plan` applied.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import { socialPostPlanRepository } from "@chatbotx.io/database/repositories"
import {
  socialPostPlanItemModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, describe, expect, test, vi } from "vitest"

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

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

// The tests start drafts but must not queue real jobs for a worker.
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueuePlanDraftsStep: vi.fn().mockResolvedValue(undefined),
}))
const freezeOf = vi.hoisted(() => ({
  frozen: new Set<string>(),
  noAi: new Set<string>(),
}))
// The start asks for the AI first; none is connected in these workspaces.
vi.mock(
  "../../src/social-post-ai/ai-choice.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../src/social-post-ai/ai-choice.service")
    >()),
    // Per workspace: some have no AI connected.
    resolvePostAiModel: async (props: { workspaceId: string }) => {
      if (freezeOf.noAi.has(props.workspaceId)) {
        const { ChatbotXException } = await import("../../src/errors")
        throw new ChatbotXException("none", "aiNotConnected", 409)
      }
      return {}
    },
  }),
)

vi.mock(
  "../../src/workspace-lifecycle/with-blocked-owner-guard",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../src/workspace-lifecycle/with-blocked-owner-guard")
    >()),
    resolveWorkspaceFreezeReasonById: (workspaceId: string) =>
      Promise.resolve({
        freezeReason: freezeOf.frozen.has(workspaceId) ? "ownerBlocked" : null,
        ownerId: undefined,
      }),
  }),
)

const { socialPostPlanService } = await import(
  "../../src/social-post-ai/plan.service"
)

const idea = (title: string) => ({
  brief: "b",
  channelPostId: null,
  claims: [],
  id: `id-${title}`,
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title,
})

describe.skipIf(!realDatabaseUrl())("social post plan", () => {
  const created: { userId: string; workspaceId: string }[] = []

  afterEach(async () => {
    freezeOf.frozen.clear()
    freezeOf.noAi.clear()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const makeWorkspace = async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `plan-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `plan-${suffix}`, ownerId: user.id })
      .returning({ id: workspaceModel.id })
    created.push({ userId: user.id, workspaceId: workspace.id })
    return workspace.id
  }

  const makePlan = async (workspaceId: string, lines = 3) =>
    await socialPostPlanRepository.create({
      createdBy: null,
      days: 7,
      destinationIds: ["1"],
      items: Array.from({ length: lines }, (_, index) => ({
        date: `2026-12-${String(8 + index).padStart(2, "0")}`,
        format: "image" as const,
        idea: idea(`T${index}`),
        time: "11:00",
      })),
      postsPerWeek: 3,
      timezone: "UTC",
      workspaceId,
    })

  /** What the drafting worker's claim does to one line: one conditional UPDATE on `status`. */
  const claim = async (itemId: string) => {
    const rows = await db
      .update(socialPostPlanItemModel)
      .set({
        attempt: sql`${socialPostPlanItemModel.attempt} + 1`,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        status: "drafting",
      })
      .where(
        sql`${socialPostPlanItemModel.id} = ${itemId} AND ${socialPostPlanItemModel.status} = 'planned'`,
      )
      .returning({ id: socialPostPlanItemModel.id })
    return rows.length === 1
  }

  test("two startDrafts at once on two plans of one workspace let exactly one through", async () => {
    const workspaceId = await makeWorkspace()
    const [a, b] = await Promise.all([
      makePlan(workspaceId),
      makePlan(workspaceId),
    ])

    const results = await Promise.allSettled([
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: a.id,
        workspaceId,
      }),
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: b.id,
        workspaceId,
      }),
    ])

    const fulfilled = results.filter((r) => r.status === "fulfilled")
    const rejected = results.filter((r) => r.status === "rejected")
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({
      code: "planDraftsInProgress",
      httpStatusCode: 409,
    })
  })

  test("two startDrafts at once on the same plan let exactly one through", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId)

    const results = await Promise.allSettled([
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: plan.id,
        workspaceId,
      }),
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: plan.id,
        workspaceId,
      }),
    ])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const [rejected] = results.filter((r) => r.status === "rejected")
    expect(rejected.reason).toMatchObject({ code: "planDraftsInProgress" })
  })

  test("a second plan can be drafted once the first is no longer drafting", async () => {
    const workspaceId = await makeWorkspace()
    const [a, b] = await Promise.all([
      makePlan(workspaceId),
      makePlan(workspaceId),
    ])
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: a.id,
      workspaceId,
    })
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'done' WHERE "id" = ${a.id}`,
    )

    const plan = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: b.id,
      workspaceId,
    })

    expect(plan.status).toBe("drafting")
  })

  test("another workspace's plan is 404", async () => {
    const owner = await makeWorkspace()
    const other = await makeWorkspace()
    const plan = await makePlan(owner)

    await expect(
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: plan.id,
        workspaceId: other,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("a seller's skip and a worker's claim of different lines both survive", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 2)
    const [first, second] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })

    const [skipped, claimed] = await Promise.all([
      socialPostPlanRepository.skipItem({
        id: first.id,
        planId: plan.id,
        workspaceId,
      }),
      claim(second.id),
    ])

    expect(skipped?.status).toBe("skipped")
    expect(claimed).toBe(true)
    const after = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    expect(after.map((item) => item.status)).toEqual(["skipped", "drafting"])
  })

  test("a skip and a claim of the same line: exactly one wins and the line is never both", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })

    const [skipped, claimed] = await Promise.all([
      socialPostPlanRepository.skipItem({
        id: item.id,
        planId: plan.id,
        workspaceId,
      }),
      claim(item.id),
    ])

    expect(Number(skipped !== null) + Number(claimed)).toBe(1)
    const [after] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    expect(after.status).toBe(skipped ? "skipped" : "drafting")
  })

  test("a replaced idea keeps the line's date, time and format and is refused once the line is claimed", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    const ref = { id: item.id, planId: plan.id, workspaceId }

    const replaced = await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: item.idea.id,
      idea: idea("New"),
    })
    await claim(item.id)
    const refused = await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: "id-New",
      idea: idea("Late"),
    })

    expect(replaced?.idea.title).toBe("New")
    expect(replaced?.date).toBe(item.date)
    expect(replaced?.time).toBe(item.time)
    expect(replaced?.format).toBe(item.format)
    expect(refused).toBeNull()
  })

  test("the plan reads back in plan order with all its lines", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 5)

    const read = await socialPostPlanService.get({
      planId: plan.id,
      workspaceId,
    })

    expect(read.items.map((item) => item.idea.title)).toEqual([
      "T0",
      "T1",
      "T2",
      "T3",
      "T4",
    ])
  })

  /** The lease ran out AND one more lease length (5 minutes) passed: stalled. */
  const STALLED_MINUTES = -6
  const setLease = async (planId: string, minutes: number) => {
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "draftingLeaseExpiresAt" = now() + (${minutes} * interval '1 minute') WHERE "id" = ${planId}`,
    )
  }

  test("a stalled drafting plan is released by another startDrafts of the workspace", async () => {
    const workspaceId = await makeWorkspace()
    const [stalled, next] = await Promise.all([
      makePlan(workspaceId),
      makePlan(workspaceId),
    ])
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: stalled.id,
      workspaceId,
    })
    await setLease(stalled.id, STALLED_MINUTES)
    expect(
      (await socialPostPlanService.get({ planId: stalled.id, workspaceId }))
        .stalled,
    ).toBe(true)

    const started = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: next.id,
      workspaceId,
    })

    expect(started.status).toBe("drafting")
    expect(started.stalled).toBe(false)
    const released = await socialPostPlanService.get({
      planId: stalled.id,
      workspaceId,
    })
    expect(released.status).toBe("ready")
    expect(released.stalled).toBe(false)
  })

  test("a stalled plan can be started again itself", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })
    await setLease(plan.id, STALLED_MINUTES)

    const again = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    expect(again.status).toBe("drafting")
    expect(again.stalled).toBe(false)
  })

  test("a drafting plan within its lease still blocks another one with 409", async () => {
    const workspaceId = await makeWorkspace()
    const [live, other] = await Promise.all([
      makePlan(workspaceId),
      makePlan(workspaceId),
    ])
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: live.id,
      workspaceId,
    })
    await setLease(live.id, 5)

    await expect(
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: other.id,
        workspaceId,
      }),
    ).rejects.toMatchObject({ code: "planDraftsInProgress" })
    const still = await socialPostPlanService.get({
      planId: live.id,
      workspaceId,
    })
    expect(still.status).toBe("drafting")
  })

  test("a stalled plan of another workspace is not released", async () => {
    const a = await makeWorkspace()
    const b = await makeWorkspace()
    const planA = await makePlan(a)
    const planB = await makePlan(b)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: planA.id,
      workspaceId: a,
    })
    await setLease(planA.id, STALLED_MINUTES)

    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: planB.id,
      workspaceId: b,
    })

    expect(
      (await socialPostPlanService.get({ planId: planA.id, workspaceId: a }))
        .status,
    ).toBe("drafting")
  })

  test("a done plan with a replaced failed line is drafted again; with nothing planned it is 422", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    const ref = { id: item.id, planId: plan.id, workspaceId }
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = 'failed', "errorCode" = 'x' WHERE "id" = ${item.id}`,
    )
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'done' WHERE "id" = ${plan.id}`,
    )
    await expect(
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: plan.id,
        workspaceId,
      }),
    ).rejects.toMatchObject({ code: "planNothingToDraft" })

    await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: item.idea.id,
      idea: idea("N"),
    })
    const again = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    expect(again.status).toBe("drafting")
    expect(again.items[0].status).toBe("planned")
  })

  test("listPlans pages newest first with no gap and no repeat", async () => {
    const workspaceId = await makeWorkspace()
    const made: Awaited<ReturnType<typeof makePlan>>[] = []
    for (let n = 0; n < 5; n++) {
      made.push(await makePlan(workspaceId, 1))
    }

    const seen: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5; page++) {
      const result = await socialPostPlanService.list({
        cursor,
        limit: 2,
        workspaceId,
      })
      seen.push(...result.plans.map((plan) => plan.id))
      if (!result.nextCursor) {
        break
      }
      cursor = result.nextCursor
    }

    expect(seen).toEqual(made.map((plan) => plan.id).reverse())
  })

  const itemsOf = async (workspaceId: string, planId: string) =>
    await socialPostPlanRepository.listItems({ planId, workspaceId })
  const setItem = async (
    itemId: string,
    status: string,
    leaseMinutes: number,
  ) => {
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = ${status}::"socialPostPlanItemStatus", "leaseExpiresAt" = now() + (${leaseMinutes} * interval '1 minute') WHERE "id" = ${itemId}`,
    )
  }

  test("a stalled plan whose worker died holding a line can be started again", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })
    const [item] = await itemsOf(workspaceId, plan.id)
    // The line was claimed (nothing is `planned` any more) and the worker died.
    await setItem(item.id, "drafting", -1)
    await setLease(plan.id, STALLED_MINUTES)

    const again = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    expect(again.status).toBe("drafting")
    expect(again.stalled).toBe(false)
  })

  test("a plan whose only line is drafting with a live claim cannot start", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await itemsOf(workspaceId, plan.id)
    await setItem(item.id, "drafting", 3)
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'done' WHERE "id" = ${plan.id}`,
    )

    await expect(
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: plan.id,
        workspaceId,
      }),
    ).rejects.toMatchObject({ code: "planNothingToDraft" })
  })

  test("renewDraftingLease extends a drafting plan and stops (false) for any other", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId)

    expect(
      await socialPostPlanService.renewDraftingLease({
        planId: plan.id,
        workspaceId,
      }),
    ).toBe(false)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })
    await setLease(plan.id, STALLED_MINUTES)

    expect(
      await socialPostPlanService.renewDraftingLease({
        planId: plan.id,
        workspaceId,
      }),
    ).toBe(true)
    expect(
      (await socialPostPlanService.get({ planId: plan.id, workspaceId }))
        .stalled,
    ).toBe(false)
    expect(
      await socialPostPlanService.renewDraftingLease({
        planId: plan.id,
        workspaceId: await makeWorkspace(),
      }),
    ).toBe(false)
  })

  test("finishDrafting waits for planned and live-claimed lines, and finishes when only settled or abandoned ones are left", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 3)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })
    const ref = { planId: plan.id, workspaceId }
    const [a, b, c] = await itemsOf(workspaceId, plan.id)

    expect(await socialPostPlanService.finishDrafting(ref)).toBe(false)
    await setItem(a.id, "drafted", 0)
    await setItem(b.id, "drafting", 3)
    await setItem(c.id, "skipped", 0)
    expect(await socialPostPlanService.finishDrafting(ref)).toBe(false)
    await setItem(b.id, "drafting", -1)

    expect(await socialPostPlanService.finishDrafting(ref)).toBe(true)
    const done = await socialPostPlanService.get(ref)
    expect(done.status).toBe("done")
    expect(done.stalled).toBe(false)
    expect(await socialPostPlanService.finishDrafting(ref)).toBe(false)
  })

  test("a plan whose lines were all skipped finishes", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 2)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })
    for (const item of await itemsOf(workspaceId, plan.id)) {
      await setItem(item.id, "skipped", 0)
    }

    expect(
      await socialPostPlanService.finishDrafting({
        planId: plan.id,
        workspaceId,
      }),
    ).toBe(true)
  })

  test("a replace that was made for an older idea is refused once the line holds a newer one", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await itemsOf(workspaceId, plan.id)
    const ref = { id: item.id, planId: plan.id, workspaceId }
    await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: item.idea.id,
      idea: idea("X"),
    })
    await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: "id-X",
      idea: idea("Z"),
    })

    const late = await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId: item.idea.id,
      idea: idea("X again"),
    })

    expect(late).toBeNull()
    const [after] = await itemsOf(workspaceId, plan.id)
    expect(after.idea.title).toBe("Z")
  })

  test("a skipped line can be restored, and a line that is not skipped cannot", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    const [item] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    const ref = { id: item.id, planId: plan.id, workspaceId }

    expect(await socialPostPlanRepository.restoreItem(ref)).toBeNull()
    await socialPostPlanRepository.skipItem(ref)
    const restored = await socialPostPlanRepository.restoreItem(ref)

    expect(restored?.status).toBe("planned")
    expect(await socialPostPlanRepository.restoreItem(ref)).toBeNull()
  })

  const failLine = async (itemId: string, errorCode: string) => {
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = 'failed', "errorCode" = ${errorCode} WHERE "id" = ${itemId}`,
    )
  }

  test("starting the plan again writes the lines that failed for the system's sake, and keeps the ones refused for what they say", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 4)
    const [lost, daily, content, timeout] = await itemsOf(workspaceId, plan.id)
    await failLine(lost.id, "workerLost")
    await failLine(daily.id, "aiDailyLimitReached")
    await failLine(content.id, "validation")
    await failLine(timeout.id, "timeout")
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = 'drafted' WHERE "id" = ${timeout.id}`,
    )
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'done' WHERE "id" = ${plan.id}`,
    )

    const started = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    expect(started.status).toBe("drafting")
    expect(started.items.map((item) => [item.status, item.errorCode])).toEqual([
      ["planned", null],
      ["planned", null],
      ["failed", "validation"],
      // Written meanwhile: a retryable code on a line that is not failed is not touched.
      ["drafted", "timeout"],
    ])
  })

  test("a plan that is already drafting is not touched by a refused start: its failed lines stay failed", async () => {
    const workspaceId = await makeWorkspace()
    const [live, other] = await Promise.all([
      makePlan(workspaceId),
      makePlan(workspaceId, 1),
    ])
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: live.id,
      workspaceId,
    })
    const [line] = await itemsOf(workspaceId, other.id)
    await failLine(line.id, "workerLost")

    await expect(
      socialPostPlanService.startDrafts({
        createdVia: "ui",
        planId: other.id,
        workspaceId,
      }),
    ).rejects.toMatchObject({ code: "planDraftsInProgress" })

    expect((await itemsOf(workspaceId, other.id))[0].status).toBe("failed")
  })

  test("the sweeper ends a stalled plan with nothing left and starts the one with work, each in its own workspace", async () => {
    const wsDone = await makeWorkspace()
    const wsBusy = await makeWorkspace()
    const finished = await makePlan(wsDone, 1)
    const busy = await makePlan(wsBusy, 2)
    for (const [plan, workspaceId] of [
      [finished, wsDone],
      [busy, wsBusy],
    ] as const) {
      await db.execute(
        sql`UPDATE "SocialPostPlan" SET "status" = 'drafting', "draftingLeaseExpiresAt" = now() - interval '6 minutes' WHERE "id" = ${plan.id} AND "workspaceId" = ${workspaceId}`,
      )
    }
    const [doneLine] = await itemsOf(wsDone, finished.id)
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = 'drafted' WHERE "id" = ${doneLine.id}`,
    )
    const [claimed] = await itemsOf(wsBusy, busy.id)
    // The dead worker held a line: it has to be written, so the plan starts again.
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "status" = 'drafting', "leaseExpiresAt" = now() - interval '1 minute' WHERE "id" = ${claimed.id}`,
    )

    await socialPostPlanService.reconcileStalled({ limit: 100 })

    const ended = await socialPostPlanService.get({
      planId: finished.id,
      workspaceId: wsDone,
    })
    const restarted = await socialPostPlanService.get({
      planId: busy.id,
      workspaceId: wsBusy,
    })
    expect(ended.status).toBe("done")
    expect(restarted.status).toBe("drafting")
    expect(restarted.stalled).toBe(false)
    expect(restarted.draftingLeaseExpiresAt).not.toBeNull()
  })

  test("the sweeper leaves a plan that is not stalled alone", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    await socialPostPlanService.reconcileStalled({ limit: 100 })

    expect(
      (await socialPostPlanService.get({ planId: plan.id, workspaceId }))
        .status,
    ).toBe("drafting")
  })

  /** A stalled drafting plan of its own workspace, with a line left to write. */
  const stalledPlan = async (leaseMinutes = STALLED_MINUTES) => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 1)
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'drafting' WHERE "id" = ${plan.id}`,
    )
    await setLease(plan.id, leaseMinutes)
    return { plan, workspaceId }
  }
  const statusOf = async (planId: string, workspaceId: string) =>
    (await socialPostPlanService.get({ planId, workspaceId })).status

  test("a plan whose lease ran out is not stalled until a whole lease more has passed", async () => {
    const { plan, workspaceId } = await stalledPlan(-1)

    expect(
      (await socialPostPlanService.get({ planId: plan.id, workspaceId }))
        .stalled,
    ).toBe(false)
    expect(await socialPostPlanService.reconcileStalled({ limit: 100 })).toBe(0)
    expect(await statusOf(plan.id, workspaceId)).toBe("drafting")

    await setLease(plan.id, STALLED_MINUTES)
    expect(
      (await socialPostPlanService.get({ planId: plan.id, workspaceId }))
        .stalled,
    ).toBe(true)
  })

  test("a plan that cannot restart (no AI) is released to ready, so it is not tried again every minute", async () => {
    const { plan, workspaceId } = await stalledPlan()
    freezeOf.noAi.add(workspaceId)

    await socialPostPlanService.reconcileStalled({ limit: 100 })

    expect(await statusOf(plan.id, workspaceId)).toBe("ready")
    expect(
      (await socialPostPlanService.get({ planId: plan.id, workspaceId }))
        .stalled,
    ).toBe(false)
    // The next run finds nothing to do with it.
    expect(await socialPostPlanService.reconcileStalled({ limit: 100 })).toBe(0)
  })

  test("a frozen workspace's stalled plan is not restarted: it is released to ready", async () => {
    const { plan, workspaceId } = await stalledPlan()
    freezeOf.frozen.add(workspaceId)

    const restarted = await socialPostPlanService.reconcileStalled({
      limit: 100,
    })

    expect(restarted).toBe(0)
    expect(await statusOf(plan.id, workspaceId)).toBe("ready")
  })

  test("eleven stalled plans where the first ten cannot start: the eleventh still restarts, and the ten do not come back", async () => {
    const stalledOnes: Awaited<ReturnType<typeof stalledPlan>>[] = []
    for (let n = 0; n < 11; n++) {
      // The oldest leases first: the ten that cannot start come first.
      stalledOnes.push(await stalledPlan(STALLED_MINUTES - (20 - n)))
    }
    for (const { workspaceId } of stalledOnes.slice(0, 10)) {
      freezeOf.noAi.add(workspaceId)
    }

    const first = await socialPostPlanService.reconcileStalled({ limit: 10 })
    const second = await socialPostPlanService.reconcileStalled({ limit: 10 })

    expect(first).toBe(0)
    expect(second).toBe(1)
    const last = stalledOnes[10]
    expect(await statusOf(last.plan.id, last.workspaceId)).toBe("drafting")
    for (const { plan, workspaceId } of stalledOnes.slice(0, 10)) {
      expect(await statusOf(plan.id, workspaceId)).toBe("ready")
    }
  })

  test("a workspace has one stalled plan at most, so it cannot fill a batch alone", async () => {
    const workspaceId = await makeWorkspace()
    const [a, b] = await Promise.all([
      makePlan(workspaceId, 1),
      makePlan(workspaceId, 1),
    ])
    await db.execute(
      sql`UPDATE "SocialPostPlan" SET "status" = 'drafting' WHERE "id" = ${a.id}`,
    )

    await expect(
      db.execute(
        sql`UPDATE "SocialPostPlan" SET "status" = 'drafting' WHERE "id" = ${b.id}`,
      ),
    ).rejects.toThrow()
  })

  test("a line that timed out or failed with no code of its own is written again when the plan starts again", async () => {
    const workspaceId = await makeWorkspace()
    const plan = await makePlan(workspaceId, 2)
    const [slow, unknown] = await itemsOf(workspaceId, plan.id)
    await failLine(slow.id, "timeout")
    await failLine(unknown.id, "draftFailed")

    const started = await socialPostPlanService.startDrafts({
      createdVia: "ui",
      planId: plan.id,
      workspaceId,
    })

    expect(started.items.map((item) => item.status)).toEqual([
      "planned",
      "planned",
    ])
  })

  test("the sweeper does not release a plan whose chain came back and renewed the lease just before", async () => {
    const { plan, workspaceId } = await stalledPlan()
    // The sweeper read it as stalled; then the worker renewed.
    await socialPostPlanService.renewDraftingLease({
      planId: plan.id,
      workspaceId,
    })

    await socialPostPlanService.releaseDrafting({
      onlyIfStalled: true,
      planId: plan.id,
      workspaceId,
    })

    expect(await statusOf(plan.id, workspaceId)).toBe("drafting")
  })

  test("the same release does release a plan that is still stalled, and a plain release always does", async () => {
    const stalledOne = await stalledPlan()
    await socialPostPlanService.releaseDrafting({
      onlyIfStalled: true,
      planId: stalledOne.plan.id,
      workspaceId: stalledOne.workspaceId,
    })
    expect(await statusOf(stalledOne.plan.id, stalledOne.workspaceId)).toBe(
      "ready",
    )

    const live = await stalledPlan(5)
    await socialPostPlanService.releaseDrafting({
      planId: live.plan.id,
      workspaceId: live.workspaceId,
    })
    expect(await statusOf(live.plan.id, live.workspaceId)).toBe("ready")
  })

  test("a frozen workspace's plan that came back to life during the sweep is not released", async () => {
    const { plan, workspaceId } = await stalledPlan()
    freezeOf.frozen.add(workspaceId)
    const realFind = socialPostPlanRepository.findStalled
    // Between the sweeper's read and its release, the worker renews.
    vi.spyOn(socialPostPlanRepository, "findStalled").mockImplementation(
      async (input) => {
        const found = await realFind(input)
        await socialPostPlanService.renewDraftingLease({
          planId: plan.id,
          workspaceId,
        })
        return found
      },
    )

    await socialPostPlanService.reconcileStalled({ limit: 100 })

    expect(await statusOf(plan.id, workspaceId)).toBe("drafting")
    vi.restoreAllMocks()
  })
})
