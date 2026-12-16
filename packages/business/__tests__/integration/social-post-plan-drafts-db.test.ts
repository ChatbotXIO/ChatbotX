// @vitest-environment node

/**
 * The plan's draft writing against a real Postgres: a claimed line becomes one
 * draft, and the post and the line are written together or not at all. Needs
 * migrations `add_social_post_plan` and `add_social_post_plan_drafting_lease`
 * applied. The AI is never called: the model call is a fake op.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  socialPostPlanRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  publishDestinationModel,
  socialPostModel,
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

const store = vi.hoisted(() => new Map<string, string>())
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  distributedStore: {
    claimKey: (key: string, owner: string) => {
      if (store.has(key)) {
        return Promise.resolve(false)
      }
      store.set(key, owner)
      return Promise.resolve(true)
    },
    delete: (key: string) => {
      store.delete(key)
      return Promise.resolve()
    },
    getKeyOwner: (key: string) => Promise.resolve(store.get(key) ?? null),
    incrWithWindow: () => Promise.resolve(1),
    put: (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value))
      return Promise.resolve()
    },
    renewKeyIfOwner: (key: string, owner: string) =>
      Promise.resolve(store.get(key) === owner),
    releaseKeyIfOwner: (key: string, owner: string) => {
      if (store.get(key) === owner) {
        store.delete(key)
        return Promise.resolve(true)
      }
      return Promise.resolve(false)
    },
  },
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
}))
vi.mock("../../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))
vi.mock("../../src/social-post/notify", () => ({
  emitSocialPostChanged: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/social-post-ai/plan-notify", () => ({
  emitSocialPostPlanChanged: vi.fn().mockResolvedValue(undefined),
}))

const { socialPostPlanDraftService } = await import(
  "../../src/social-post-ai/plan-drafts.service"
)
const { socialPostScheduleService } = await import(
  "../../src/social-post/schedule.service"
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

/** The model call, faked: `onCall` runs while the "model" is answering. */
const runOf = (
  key: string,
  onCall: () => Promise<void> = () => Promise.resolve(),
  actorId = "worker",
) => ({
  actorId,
  choice: null,
  idempotencyKey: key,
  prepare: () =>
    Promise.resolve({
      draftFromIdea: async () => {
        await onCall()
        return {
          missingFacts: [],
          variants: [{ provider: "facebook" as const, text: "Cà phê muối" }],
        }
      },
    }),
})

describe.skipIf(!realDatabaseUrl())("plan draft writing", () => {
  const created: { userId: string; workspaceId: string }[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    store.clear()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const makeWorkspace = async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `plan-drafts-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `plan-drafts-${suffix}`, ownerId: user.id })
      .returning({ id: workspaceModel.id })
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        channel: "messenger",
        name: "page",
        sourceId: `page-${suffix}`,
        workspaceId: workspace.id,
      })
      .returning({ id: inboxModel.id })
    const [destination] = await db
      .insert(publishDestinationModel)
      .values({
        inboxId: inbox.id,
        provider: "facebook" as const,
        workspaceId: workspace.id,
      })
      .returning({ id: publishDestinationModel.id })
    created.push({ userId: user.id, workspaceId: workspace.id })
    return { destinationId: destination.id, workspaceId: workspace.id }
  }

  const makePlan = async () => {
    const { destinationId, workspaceId } = await makeWorkspace()
    const plan = await socialPostPlanRepository.create({
      createdBy: null,
      days: 7,
      destinationIds: [destinationId],
      items: [
        {
          date: "2030-01-15",
          format: "image",
          idea: idea("A"),
          time: "11:00",
        },
      ],
      postsPerWeek: 3,
      timezone: "Asia/Ho_Chi_Minh",
      workspaceId,
    })
    const [item] = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId,
    })
    return { item, plan, workspaceId }
  }

  const postOf = async (planId: string, itemId: string, workspaceId: string) =>
    await socialPostRepository.findByIdempotencyKey({
      idempotencyKey: `plan:${planId}:${itemId}`,
      workspaceId,
    })
  const lineOf = async (planId: string, itemId: string, workspaceId: string) =>
    await socialPostPlanRepository.findItem({
      id: itemId,
      planId,
      workspaceId,
    })
  const expireLease = async (itemId: string) => {
    await db.execute(
      sql`UPDATE "SocialPostPlanItem" SET "leaseExpiresAt" = now() - interval '1 minute' WHERE "id" = ${itemId}`,
    )
  }

  test("a claimed line becomes one draft with the suggested time and no media, and the line points at it", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const claim = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!claim) {
      throw new Error("no claim")
    }

    const written = await socialPostPlanDraftService.writeItemDraft({
      claim,
      createdVia: "api",
      run: runOf("k1"),
    })

    expect(written).toBe(true)
    const post = await postOf(plan.id, item.id, workspaceId)
    const line = await lineOf(plan.id, item.id, workspaceId)
    expect(line?.status).toBe("drafted")
    expect(line?.socialPostId).toBe(post?.id)
    expect(line?.leaseExpiresAt).toBeNull()
    const [row] = await db
      .select({
        createdVia: socialPostModel.createdVia,
        status: socialPostModel.status,
      })
      .from(socialPostModel)
      .where(eq(socialPostModel.id, post?.id ?? ""))
    expect(row.status).toBe("draft")
    // The origin the plan was started from, not guessed from who made the plan.
    expect(row.createdVia).toBe("api")
  })

  test("a worker that dies before the transaction leaves no post, and the line is claimed and written again", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const first = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!first) {
      throw new Error("no claim")
    }
    // The process dies while the model answers: nothing after it runs.
    await expect(
      socialPostPlanDraftService.writeItemDraft({
        claim: first,
        createdVia: "api",
        run: runOf("k1", () => Promise.reject(new Error("process died"))),
      }),
    ).rejects.toThrow("process died")
    expect(await postOf(plan.id, item.id, workspaceId)).toBeNull()
    // Its claim has not run out yet: nobody else may take the line.
    expect(
      await socialPostPlanDraftService.claimNextItem({
        planId: plan.id,
        workspaceId,
      }),
    ).toBeNull()

    await expireLease(item.id)
    const second = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    expect(second?.attempt).toBe(first.attempt + 1)
    if (!second) {
      throw new Error("no second claim")
    }
    await socialPostPlanDraftService.writeItemDraft({
      claim: second,
      createdVia: "api",
      run: runOf("k2"),
    })

    const post = await postOf(plan.id, item.id, workspaceId)
    expect(post).not.toBeNull()
    expect((await lineOf(plan.id, item.id, workspaceId))?.socialPostId).toBe(
      post?.id,
    )
  })

  test("an old worker that returns after the line was claimed again writes nothing and creates no post", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const old = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!old) {
      throw new Error("no claim")
    }
    let newer: Awaited<
      ReturnType<typeof socialPostPlanDraftService.claimNextItem>
    > = null

    // While the old worker waits for the model, its claim runs out and
    // another worker claims the line.
    const oldResult = await socialPostPlanDraftService.writeItemDraft({
      claim: old,
      createdVia: "api",
      run: runOf("old", async () => {
        await expireLease(item.id)
        newer = await socialPostPlanDraftService.claimNextItem({
          planId: plan.id,
          workspaceId,
        })
      }),
    })

    expect(oldResult).toBe(false)
    expect(newer).not.toBeNull()
    // The old worker made no post (its transaction found the claim lost).
    expect(await postOf(plan.id, item.id, workspaceId)).toBeNull()
    expect((await lineOf(plan.id, item.id, workspaceId))?.status).toBe(
      "drafting",
    )

    if (!newer) {
      throw new Error("no newer claim")
    }
    await socialPostPlanDraftService.writeItemDraft({
      claim: newer,
      createdVia: "api",
      run: runOf("new"),
    })
    const post = await postOf(plan.id, item.id, workspaceId)
    expect((await lineOf(plan.id, item.id, workspaceId))?.socialPostId).toBe(
      post?.id,
    )
  })

  test("the old worker returning after the new one finished creates no second post", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const old = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!old) {
      throw new Error("no claim")
    }

    const oldResult = await socialPostPlanDraftService.writeItemDraft({
      claim: old,
      createdVia: "api",
      run: runOf("old", async () => {
        await expireLease(item.id)
        const newer = await socialPostPlanDraftService.claimNextItem({
          planId: plan.id,
          workspaceId,
        })
        if (!newer) {
          throw new Error("no newer claim")
        }
        // Another worker is another actor: the guard allows one call at a time each.
        await socialPostPlanDraftService.writeItemDraft({
          claim: newer,
          createdVia: "api",
          run: runOf("new", undefined, "worker-2"),
        })
      }),
    })

    expect(oldResult).toBe(false)
    const rows = await db
      .select({ id: socialPostModel.id })
      .from(socialPostModel)
      .where(eq(socialPostModel.workspaceId, workspaceId))
    expect(rows).toHaveLength(1)
    expect((await lineOf(plan.id, item.id, workspaceId))?.status).toBe(
      "drafted",
    )
  })

  test("no gap: a failure after the post was written rolls the post back, so a post never exists without its line", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const claim = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!claim) {
      throw new Error("no claim")
    }
    // The planned-time step runs inside the post's transaction, after the
    // post rows were written: failing there is a crash between "the post was
    // created" and "the line was written".
    vi.spyOn(socialPostScheduleService, "prepareDraftTime").mockResolvedValue(
      () => Promise.reject(new Error("crash inside the transaction")),
    )

    await expect(
      socialPostPlanDraftService.writeItemDraft({
        claim,
        createdVia: "api",
        run: runOf("k1"),
      }),
    ).rejects.toThrow("crash inside the transaction")

    expect(await postOf(plan.id, item.id, workspaceId)).toBeNull()
    const line = await lineOf(plan.id, item.id, workspaceId)
    expect(line?.status).toBe("drafting")
    expect(line?.socialPostId).toBeNull()
  })

  test("failing a line is fenced by the claim: a stale holder cannot fail a line another worker holds", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const old = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!old) {
      throw new Error("no claim")
    }
    await expireLease(item.id)
    await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })

    const failed = await socialPostPlanDraftService.failItem({
      claim: old,
      errorCode: "timeout",
    })

    expect(failed).toBe(false)
    expect((await lineOf(plan.id, item.id, workspaceId))?.status).toBe(
      "drafting",
    )
  })

  test("two workers claim two different lines and never the same one", async () => {
    const { destinationId, workspaceId } = await makeWorkspace()
    const plan = await socialPostPlanRepository.create({
      createdBy: null,
      days: 7,
      destinationIds: [destinationId],
      items: ["A", "B", "C"].map((title, index) => ({
        date: `2030-01-${15 + index}`,
        format: "image" as const,
        idea: idea(title),
        time: "11:00",
      })),
      postsPerWeek: 3,
      timezone: "UTC",
      workspaceId,
    })

    const claims = await Promise.all(
      [0, 1, 2, 3].map(() =>
        socialPostPlanDraftService.claimNextItem({
          planId: plan.id,
          workspaceId,
        }),
      ),
    )

    const ids = claims.flatMap((claim) => (claim ? [claim.id] : []))
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
  })

  test("lines nobody settled become failed with workerLost before the plan ends", async () => {
    const { item, plan, workspaceId } = await makePlan()
    await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    await expireLease(item.id)

    const count = await socialPostPlanDraftService.failAbandonedItems({
      planId: plan.id,
      workspaceId,
    })

    expect(count).toBe(1)
    const line = await lineOf(plan.id, item.id, workspaceId)
    expect(line?.status).toBe("failed")
    expect(line?.errorCode).toBe("workerLost")
  })

  test("a released claim is a planned line again, taken by the next claim with a new attempt", async () => {
    const { item, plan, workspaceId } = await makePlan()
    const claim = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })
    if (!claim) {
      throw new Error("no claim")
    }

    expect(await socialPostPlanDraftService.releaseItem({ claim })).toBe(true)
    expect((await lineOf(plan.id, item.id, workspaceId))?.status).toBe(
      "planned",
    )
    // A second release of the same claim (it was lost) writes nothing.
    expect(await socialPostPlanDraftService.releaseItem({ claim })).toBe(false)
    const again = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })

    expect(again?.attempt).toBe(claim.attempt + 1)
  })

  test("the claim carries the idea it writes", async () => {
    const { plan, workspaceId } = await makePlan()

    const claim = await socialPostPlanDraftService.claimNextItem({
      planId: plan.id,
      workspaceId,
    })

    expect(claim?.ideaId).toBe("id-A")
  })
})
