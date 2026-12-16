// @vitest-environment node

/**
 * Approving, rejecting and expiring AI series posts against a real Postgres:
 * the decision, the schedule and the run's ledger row in one transaction, two
 * approvals (or an approval and the expiry job) racing for one post, the
 * bounded expiry batches, the facts-changed warning and the paths that must
 * refuse a post waiting for a person. Slots are relative to now, never fixed
 * dates. Commits for real, so every test deletes its workspace.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { socialPostRecurrenceRepository } from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  publishDestinationModel,
  socialPostModel,
  socialPostRecurrenceOccurrenceModel,
  socialPostTargetModel,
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
vi.mock("../../src/platform/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/platform/settings")>()),
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))
const queueAdd = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  postPublishQueue: { add: queueAdd },
}))
const findStudioProduct = vi.fn()
vi.mock("../../src/social-post-ai/studio-product", () => ({
  findStudioProduct,
}))

const { ALREADY_DECIDED_CODE } = await import(
  "../../src/social-post/approval-transitions"
)
const {
  APPROVAL_SLOT_PASSED_CODE,
  FACTS_CHANGED_CODE,
  socialPostApprovalService,
} = await import("../../src/social-post/approval.service")
const { NEEDS_HUMAN_APPROVAL_CODE } = await import(
  "../../src/social-post/approval-transitions"
)
const { socialPostService } = await import("../../src/social-post/service")
const { socialPostPublishService } = await import(
  "../../src/social-post/publish.service"
)
const { claimDueTarget } = await import(
  "../../src/social-post/publish-recovery"
)
const { socialPostScheduleService } = await import(
  "../../src/social-post/schedule.service"
)
const { socialPostRecurrenceService } = await import(
  "../../src/social-post/recurrence.service"
)
const { aiSeriesService } = await import(
  "../../src/social-post/ai-series.service"
)

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 3_600_000

type Fixture = { destinationId: string; userId: string; workspaceId: string }
type State = "pending" | "expired" | "rejected"

describe.skipIf(!databaseUrl)("post approval on a real database", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `approval-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `approval-${suffix}`, ownerId: user.id })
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
        provider: "facebook",
        workspaceId: workspace.id,
      })
      .returning({ id: publishDestinationModel.id })
    const fixture = {
      destinationId: destination.id,
      userId: user.id,
      workspaceId: workspace.id,
    }
    created.push(fixture)
    return fixture
  }

  afterEach(async () => {
    findStudioProduct.mockReset()
    queueAdd.mockReset()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db
        .delete(socialPostRecurrenceOccurrenceModel)
        .where(eq(socialPostRecurrenceOccurrenceModel.workspaceId, workspaceId))
      await db
        .delete(socialPostTargetModel)
        .where(eq(socialPostTargetModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  /** A series, only to own the ledger rows of the posts below. */
  const seriesOf = async (fixture: Fixture) =>
    await aiSeriesService.create({
      createdById: fixture.userId,
      createdVia: "api",
      destinationIds: [fixture.destinationId],
      schedule: { kind: "daily", time: "09:00" },
      timezone: "UTC",
      topic: "Weekly coffee tips",
      workspaceId: fixture.workspaceId,
    })

  /** A post an AI series wrote: `state`, planned `slotInMs` from now, with the run's ledger row. */
  const prepared = async (
    fixture: Fixture,
    options: {
      facts?: { name: string; price: string | null; productId: string }
      slotInMs?: number
      state?: State
      text?: string
    } = {},
  ) => {
    const series = await seriesOf(fixture)
    const slot = new Date(Date.now() + (options.slotInMs ?? 6 * HOUR_MS))
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: options.text ?? "weekly tip",
      workspaceId: fixture.workspaceId,
    })
    await db
      .update(socialPostModel)
      .set({
        approvalSlotAt: slot,
        approvalState: options.state ?? "pending",
      })
      .where(eq(socialPostModel.id, post.id))
    await db.transaction(async (tx) => {
      await socialPostRecurrenceRepository.insertLedgerRow(
        {
          errorCode: null,
          localSlot: slot.toISOString().slice(0, 16).replace("T", " "),
          occurrenceAt: slot,
          outcome: "prepared",
          recurrenceId: series.id,
          socialPostId: post.id,
          workspaceId: fixture.workspaceId,
          writtenFacts: options.facts ?? null,
        },
        tx,
      )
    })
    return {
      id: post.id,
      seriesId: series.id,
      slot,
      workspaceId: fixture.workspaceId,
    }
  }

  const updatedAtOf = async (id: string): Promise<Date> => {
    const row = await postRow(id)
    return row?.updatedAt ?? new Date(0)
  }

  const member = (fixture: Fixture) =>
    ({ kind: "member", userId: fixture.userId }) as const

  const postRow = async (id: string) => {
    const [row] = await db
      .select()
      .from(socialPostModel)
      .where(eq(socialPostModel.id, id))
    return row
  }

  const outcomeOf = async (id: string) => {
    const [row] = await db
      .select({ outcome: socialPostRecurrenceOccurrenceModel.outcome })
      .from(socialPostRecurrenceOccurrenceModel)
      .where(eq(socialPostRecurrenceOccurrenceModel.socialPostId, id))
    return row?.outcome
  }

  const targetTimes = async (id: string) =>
    await db
      .select({
        nextAttemptAt: socialPostTargetModel.nextAttemptAt,
        scheduledAt: socialPostTargetModel.scheduledAt,
      })
      .from(socialPostTargetModel)
      .where(eq(socialPostTargetModel.socialPostId, id))

  test("approving before the slot schedules the post for exactly its slot and records who and when, with the run", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    const approved = await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(post.id),
      actor: member(fixture),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })

    expect(approved.status).toBe("scheduled")
    const row = await postRow(post.id)
    expect(row?.approvalState).toBe("approved")
    expect(await outcomeOf(post.id)).toBe("approved")
    const [target] = await targetTimes(post.id)
    expect(target?.scheduledAt?.getTime()).toBe(post.slot.getTime())
    expect(target?.nextAttemptAt?.getTime()).toBe(post.slot.getTime())
  })

  test("a post that fails the content check stays pending and nothing is scheduled", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { text: "" })

    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(post.id),
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })

    expect((await postRow(post.id))?.approvalState).toBe("pending")
    expect(await outcomeOf(post.id)).toBe("prepared")
    expect((await targetTimes(post.id))[0]?.nextAttemptAt).toBeNull()
  })

  test("a slot that passed needs a new time, and a new time approves an expired post", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { slotInMs: -HOUR_MS })

    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(post.id),
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: APPROVAL_SLOT_PASSED_CODE })
    expect(await socialPostApprovalService.expireOverdue(10)).toBeGreaterThan(0)
    expect((await postRow(post.id))?.approvalState).toBe("expired")
    expect(await outcomeOf(post.id)).toBe("expired")

    const at = new Date(Date.now() + 5 * HOUR_MS)
    const approved = await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(post.id),
      actor: member(fixture),
      scheduledAt: at,
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })

    expect(approved.status).toBe("scheduled")
    expect((await targetTimes(post.id))[0]?.scheduledAt?.getTime()).toBe(
      at.getTime(),
    )
    expect(await outcomeOf(post.id)).toBe("approved")
  })

  test("two people approving at the same time: one succeeds, the other is told it was already decided", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)
    const stamp = await updatedAtOf(post.id)
    const approve = () =>
      socialPostApprovalService.approve({
        expectedUpdatedAt: stamp,
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      })

    const results = await Promise.allSettled([approve(), approve()])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const failed = results.find((r) => r.status === "rejected")
    expect(failed?.status === "rejected" && failed.reason).toMatchObject({
      code: ALREADY_DECIDED_CODE,
    })
    expect((await targetTimes(post.id))[0]?.scheduledAt?.getTime()).toBe(
      post.slot.getTime(),
    )
  })

  test("an approval and the expiry job racing at the slot: exactly one wins and the other sees the result", async () => {
    for (let round = 0; round < 5; round += 1) {
      const fixture = await makeFixture()
      const post = await prepared(fixture, { slotInMs: HOUR_MS })
      // The approver looks at the clock a little before the slot (outside the scheduling lead), the job just after it.
      const beforeSlot = new Date(post.slot.getTime() - 3 * 60_000)
      const afterSlot = new Date(post.slot.getTime() + 1000)

      const [approval, expiry] = await Promise.allSettled([
        socialPostApprovalService.approve({
          expectedUpdatedAt: await updatedAtOf(post.id),
          actor: member(fixture),
          now: beforeSlot,
          socialPostId: post.id,
          workspaceId: post.workspaceId,
        }),
        socialPostApprovalService.expireOverdue(10, afterSlot),
      ])

      const row = await postRow(post.id)
      expect(expiry.status).toBe("fulfilled")
      if (approval.status === "fulfilled") {
        expect(row?.approvalState).toBe("approved")
        expect(await outcomeOf(post.id)).toBe("approved")
        expect((await targetTimes(post.id))[0]?.nextAttemptAt).not.toBeNull()
      } else {
        expect(approval.reason).toMatchObject({
          code: APPROVAL_SLOT_PASSED_CODE,
        })
        expect(row?.approvalState).toBe("expired")
        expect(await outcomeOf(post.id)).toBe("expired")
        expect((await targetTimes(post.id))[0]?.nextAttemptAt).toBeNull()
      }
    }
  })

  test("a changed product price must be acknowledged before approving", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, {
      facts: { name: "Salt coffee", price: "45000 VND", productId: "7" },
    })
    findStudioProduct.mockResolvedValue({
      imageUrl: null,
      linkUrl: null,
      product: {
        description: null,
        id: "7",
        name: "Salt coffee",
        price: "55000 VND",
      },
    })

    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(post.id),
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({
      code: FACTS_CHANGED_CODE,
      data: { newPrice: "55000 VND", oldPrice: "45000 VND" },
    })
    expect((await postRow(post.id))?.approvalState).toBe("pending")

    const approved = await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(post.id),
      acknowledgeChanges: true,
      actor: member(fixture),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })
    expect(approved.status).toBe("scheduled")
  })

  test("a product that is gone counts as changed; an unchanged one does not", async () => {
    const fixture = await makeFixture()
    const facts = { name: "Salt coffee", price: null, productId: "7" }
    const gone = await prepared(fixture, { facts })
    findStudioProduct.mockResolvedValueOnce(null)
    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(gone.id),
        actor: member(fixture),
        socialPostId: gone.id,
        workspaceId: gone.workspaceId,
      }),
    ).rejects.toMatchObject({
      code: FACTS_CHANGED_CODE,
      data: { available: 0 },
    })

    const same = await prepared(fixture, { facts })
    findStudioProduct.mockResolvedValueOnce({
      imageUrl: null,
      linkUrl: null,
      product: { description: null, id: "7", name: "Salt coffee", price: null },
    })
    const approved = await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(same.id),
      actor: member(fixture),
      socialPostId: same.id,
      workspaceId: same.workspaceId,
    })
    expect(approved.status).toBe("scheduled")
  })

  test("approveMany reports each post and an expired or invalid one does not block the others", async () => {
    const fixture = await makeFixture()
    const good = await prepared(fixture)
    const invalid = await prepared(fixture, { text: "" })
    const late = await prepared(fixture, { slotInMs: -HOUR_MS })
    const decided = await prepared(fixture, { state: "rejected" })

    const results = await socialPostApprovalService.approveMany({
      actor: member(fixture),
      posts: await Promise.all(
        [late, invalid, good, decided, good].map(async (post) => ({
          id: post.id,
          updatedAt: await updatedAtOf(post.id),
        })),
      ),
      workspaceId: fixture.workspaceId,
    })

    expect(results).toEqual([
      { id: late.id, ok: false, reason: APPROVAL_SLOT_PASSED_CODE },
      { id: invalid.id, ok: false, reason: "socialPostContentInvalid" },
      { id: good.id, ok: true },
      { id: decided.id, ok: false, reason: APPROVAL_SLOT_PASSED_CODE },
    ])
    expect((await postRow(good.id))?.approvalState).toBe("approved")
  })

  test("reject keeps the draft, records the run, and a second decision is refused; a rejected post can be approved with a new time", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    const rejected = await socialPostApprovalService.reject({
      actor: member(fixture),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })

    expect(rejected.status).toBe("draft")
    expect((await postRow(post.id))?.approvalState).toBe("rejected")
    expect(await outcomeOf(post.id)).toBe("rejected")
    await expect(
      socialPostApprovalService.reject({
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(post.id),
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: APPROVAL_SLOT_PASSED_CODE })

    const approved = await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(post.id),
      actor: member(fixture),
      scheduledAt: new Date(Date.now() + 4 * HOUR_MS),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })
    expect(approved.status).toBe("scheduled")
  })

  test("an approved post cannot be approved or rejected again, and an unknown post is not found as decided", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)
    await socialPostApprovalService.approve({
      expectedUpdatedAt: await updatedAtOf(post.id),
      actor: member(fixture),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })

    await expect(
      socialPostApprovalService.reject({
        actor: member(fixture),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf("1"),
        actor: member(fixture),
        socialPostId: "1",
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
  })

  test("another workspace cannot decide the post", async () => {
    const fixture = await makeFixture()
    const other = await makeFixture()
    const post = await prepared(fixture)

    await expect(
      socialPostApprovalService.approve({
        expectedUpdatedAt: await updatedAtOf(post.id),
        actor: member(other),
        socialPostId: post.id,
        workspaceId: other.workspaceId,
      }),
    ).rejects.toMatchObject({ code: ALREADY_DECIDED_CODE })
    expect((await postRow(post.id))?.approvalState).toBe("pending")
  })

  test("a post a person approved cannot be turned into a repeating one", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state: "approved" })

    await expect(
      db.transaction((tx) =>
        socialPostRecurrenceService.setRuleInTx(tx, {
          rule: {
            end: { kind: "never" },
            frequency: "daily",
            interval: 1,
            startsOn: "2026-01-01",
            timeOfDay: "09:00",
            timezone: "UTC",
          },
          socialPostId: post.id,
          workspaceId: fixture.workspaceId,
        }),
      ),
    ).rejects.toThrow("needed an approval")
  })

  test("expireOverdue works in bounded batches, leaves drafts unscheduled and skips posts still in time", async () => {
    const fixture = await makeFixture()
    const overdue = [
      await prepared(fixture, { slotInMs: -3 * HOUR_MS }),
      await prepared(fixture, { slotInMs: -2 * HOUR_MS }),
      await prepared(fixture, { slotInMs: -HOUR_MS }),
    ]
    const inTime = await prepared(fixture)
    const batch = (limit: number) =>
      socialPostApprovalService.expireOverdue(limit)

    // Other workspaces' overdue posts may share the database: count only ours.
    const first = await batch(2)
    expect(first).toBeLessThanOrEqual(2)
    while ((await batch(2)) > 0) {
      // drain
    }

    for (const post of overdue) {
      expect((await postRow(post.id))?.approvalState).toBe("expired")
      expect((await postRow(post.id))?.status).toBe("draft")
      expect(await outcomeOf(post.id)).toBe("expired")
      expect((await targetTimes(post.id))[0]?.nextAttemptAt).toBeNull()
    }
    expect((await postRow(inTime.id))?.approvalState).toBe("pending")
  })

  test("two expiry runs at once never move a post twice", async () => {
    const fixture = await makeFixture()
    const posts = await Promise.all(
      [1, 2, 3, 4].map((hours) =>
        prepared(fixture, { slotInMs: -hours * HOUR_MS }),
      ),
    )

    const [a, b] = await Promise.all([
      socialPostApprovalService.expireOverdue(100),
      socialPostApprovalService.expireOverdue(100),
    ])

    expect(a + b).toBeGreaterThanOrEqual(posts.length)
    for (const post of posts) {
      expect((await postRow(post.id))?.approvalState).toBe("expired")
    }
  })

  // ---- the paths that must refuse a post waiting for a person ---------------------------

  test.each([
    "pending",
    "expired",
    "rejected",
  ] as const)("an API token cannot copy a %s post, and a member can", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })

    await expect(
      socialPostService.duplicate({
        createdById: null,
        createdVia: "api",
        id: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({
      code: NEEDS_HUMAN_APPROVAL_CODE,
      httpStatusCode: 403,
    })
    const copy = await socialPostService.duplicate({
      caller: member(fixture),
      createdById: fixture.userId,
      createdVia: "ui",
      id: post.id,
      workspaceId: post.workspaceId,
    })
    expect(copy.status).toBe("draft")
  })

  test("a post waiting for a person cannot become a repeating template", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    await expect(
      socialPostRecurrenceService.setRule({
        rule: {
          end: { kind: "never" },
          frequency: "daily",
          interval: 1,
          startsOn: "2026-01-01",
          timeOfDay: "09:00",
          timezone: "UTC",
        },
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: NEEDS_HUMAN_APPROVAL_CODE })
  })

  test("editing the content of a pending post is allowed, but an edit that schedules it is refused", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    const edited = await socialPostService.update({
      id: post.id,
      text: "better tip",
      workspaceId: post.workspaceId,
    })
    expect(edited.text).toBe("better tip")

    await expect(
      socialPostService.update({
        afterWrite: await socialPostScheduleService.prepare({
          plan: { scheduledAt: new Date(Date.now() + 5 * HOUR_MS) },
          workspaceId: post.workspaceId,
        }),
        id: post.id,
        text: "again",
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: NEEDS_HUMAN_APPROVAL_CODE })
    expect((await postRow(post.id))?.text).toBe("better tip")
  })

  // ---- the caller: a token is refused, a member's own change is the approval --------------

  const token = { kind: "apiToken" } as const
  const STATES = ["pending", "expired", "rejected"] as const
  const needsHuman = { code: NEEDS_HUMAN_APPROVAL_CODE, httpStatusCode: 403 }
  const approvalRequired = { code: "approvalRequired", httpStatusCode: 409 }

  const stateOf = async (id: string) => (await postRow(id))?.approvalState

  test.each(
    STATES,
  )("publish now on a %s post: a token gets 403, a member gets 409 approvalRequired with a fix, and nothing changes", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })
    const ref = { id: post.id, workspaceId: post.workspaceId }

    await expect(
      socialPostPublishService.publishNow(ref),
    ).rejects.toMatchObject(needsHuman)
    await expect(
      socialPostPublishService.publishNow({ ...ref, caller: token }),
    ).rejects.toMatchObject(needsHuman)
    await expect(
      socialPostPublishService.publishNow({ ...ref, caller: member(fixture) }),
    ).rejects.toMatchObject({
      ...approvalRequired,
      data: { fix: expect.stringContaining("privateApproveSocialPostAPI") },
    })

    expect(await stateOf(post.id)).toBe(state)
    expect(await outcomeOf(post.id)).not.toBe("approved")
    expect(queueAdd).not.toHaveBeenCalled()
  })

  test.each(
    STATES,
  )("reschedule at, queue and timezone on a %s post: a token gets 403, a member 409 approvalRequired (also for one destination, as a calendar drag does), unschedule stays open", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })
    const ref = { id: post.id, workspaceId: post.workspaceId }
    const at = new Date(Date.now() + 5 * HOUR_MS)
    const [target] = await db
      .select({ id: socialPostTargetModel.id })
      .from(socialPostTargetModel)
      .where(eq(socialPostTargetModel.socialPostId, post.id))

    for (const change of [
      { kind: "at", scheduledAt: at },
      { kind: "queue", position: "next" },
      { kind: "timezone", timezone: "Asia/Tokyo" },
    ] as const) {
      await expect(
        socialPostScheduleService.reschedule({ ...ref, change, caller: token }),
      ).rejects.toMatchObject(needsHuman)
      await expect(
        socialPostScheduleService.reschedule({ ...ref, change }),
      ).rejects.toMatchObject(needsHuman)
      await expect(
        socialPostScheduleService.reschedule({
          ...ref,
          caller: member(fixture),
          change,
        }),
      ).rejects.toMatchObject(approvalRequired)
    }
    await expect(
      socialPostScheduleService.reschedule({
        ...ref,
        caller: member(fixture),
        change: { kind: "at", scheduledAt: at },
        targetId: target?.id,
      }),
    ).rejects.toMatchObject(approvalRequired)
    expect(await stateOf(post.id)).toBe(state)
    expect((await targetTimes(post.id))[0]?.nextAttemptAt).toBeNull()
    await expect(
      socialPostScheduleService.reschedule({
        ...ref,
        caller: token,
        change: { kind: "unschedule" },
      }),
    ).resolves.toMatchObject({ status: "draft" })
    expect(await stateOf(post.id)).toBe(state)
  })

  test.each(
    STATES,
  )("update with a schedule on a %s post: a token gets 403 and a member 409, and nothing is saved either way", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })
    const plan = { scheduledAt: new Date(Date.now() + 5 * HOUR_MS) }

    for (const [caller, expected] of [
      [token, needsHuman],
      [member(fixture), approvalRequired],
    ] as const) {
      await expect(
        socialPostService.update({
          afterWrite: await socialPostScheduleService.prepare({
            caller,
            plan,
            workspaceId: post.workspaceId,
          }),
          caller,
          id: post.id,
          text: "edit with a schedule",
          workspaceId: post.workspaceId,
        }),
      ).rejects.toMatchObject(expected)
    }

    expect((await postRow(post.id))?.text).toBe("weekly tip")
    expect(await stateOf(post.id)).toBe(state)
  })

  test.each(
    STATES,
  )("a member may edit the content of a %s post", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })

    const edited = await socialPostService.update({
      caller: member(fixture),
      id: post.id,
      text: "member edit",
      workspaceId: post.workspaceId,
    })

    expect(edited.text).toBe("member edit")
    expect(await stateOf(post.id)).toBe(state)
  })

  test.each(
    STATES,
  )("assertCallerMay: a %s post refuses a token before anything is saved, a member too for schedule and publish, and only the planned time passes", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })
    const ref = { socialPostId: post.id, workspaceId: post.workspaceId }

    for (const change of ["publish", "schedule", "plannedTime"] as const) {
      await expect(
        socialPostApprovalService.assertCallerMay({
          ...ref,
          caller: token,
          change,
        }),
      ).rejects.toMatchObject(needsHuman)
    }
    for (const change of ["publish", "schedule"] as const) {
      await expect(
        socialPostApprovalService.assertCallerMay({
          ...ref,
          caller: member(fixture),
          change,
        }),
      ).rejects.toMatchObject(approvalRequired)
    }
    await expect(
      socialPostApprovalService.assertCallerMay({
        ...ref,
        caller: member(fixture),
        change: "plannedTime",
      }),
    ).resolves.toBeUndefined()
    await expect(
      socialPostApprovalService.assertCallerMay({
        ...ref,
        caller: token,
        change: "content",
      }),
    ).resolves.toBeUndefined()
  })

  test.each(
    STATES,
  )("a repeat rule on a %s post is refused for a member as well", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })

    await expect(
      socialPostRecurrenceService.setRule({
        rule: {
          end: { kind: "never" },
          frequency: "daily",
          interval: 1,
          startsOn: "2026-01-01",
          timeOfDay: "09:00",
          timezone: "UTC",
        },
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject(needsHuman)
  })

  test.each(
    STATES,
  )("the planned time of a %s post: a token cannot move or clear it; a member moves the slot with it and cannot clear it", async (state) => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { state })
    const planned = new Date(Date.now() + 9 * HOUR_MS)
    const setPlanned = async (
      plannedAt: Date | null,
      caller: Parameters<
        typeof socialPostScheduleService.prepareDraftTime
      >[0]["caller"],
    ) =>
      await socialPostService.update({
        afterWrite: await socialPostScheduleService.prepareDraftTime({
          caller,
          plannedAt,
          workspaceId: post.workspaceId,
        }),
        id: post.id,
        workspaceId: post.workspaceId,
      })

    await expect(setPlanned(planned, token)).rejects.toMatchObject(needsHuman)
    await expect(setPlanned(null, token)).rejects.toMatchObject(needsHuman)
    await expect(setPlanned(null, member(fixture))).rejects.toMatchObject({
      httpStatusCode: 422,
    })
    expect((await postRow(post.id))?.approvalSlotAt?.getTime()).toBe(
      post.slot.getTime(),
    )

    await setPlanned(planned, member(fixture))

    expect((await postRow(post.id))?.approvalSlotAt?.getTime()).toBe(
      planned.getTime(),
    )
    expect((await targetTimes(post.id))[0]?.scheduledAt?.getTime()).toBe(
      planned.getTime(),
    )
    expect(await stateOf(post.id)).toBe(state)
  })

  test("while pending a token may edit the content, and approving then needs the version the person saw", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)
    const seen = await updatedAtOf(post.id)

    await socialPostService.update({
      id: post.id,
      text: "changed by an agent",
      workspaceId: post.workspaceId,
    })

    await expect(
      socialPostApprovalService.approve({
        actor: member(fixture),
        expectedUpdatedAt: seen,
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({
      code: "socialPostChangedMeanwhile",
      httpStatusCode: 409,
    })
    expect(await stateOf(post.id)).toBe("pending")
    const results = await socialPostApprovalService.approveMany({
      actor: member(fixture),
      posts: [{ id: post.id, updatedAt: seen }],
      workspaceId: post.workspaceId,
    })
    expect(results).toEqual([
      { id: post.id, ok: false, reason: "socialPostChangedMeanwhile" },
    ])

    const approved = await socialPostApprovalService.approve({
      actor: member(fixture),
      expectedUpdatedAt: await updatedAtOf(post.id),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })
    expect(approved.text).toBe("changed by an agent")
    expect(approved.approvalState).toBe("approved")
  })

  test("once a person approved a post a token can no longer change, move or publish it, and a member still can", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)
    await socialPostApprovalService.approve({
      actor: member(fixture),
      expectedUpdatedAt: await updatedAtOf(post.id),
      socialPostId: post.id,
      workspaceId: post.workspaceId,
    })
    const ref = { id: post.id, workspaceId: post.workspaceId }
    const at = new Date(Date.now() + 8 * HOUR_MS)

    await expect(
      socialPostService.update({ ...ref, text: "swapped after approval" }),
    ).rejects.toMatchObject(needsHuman)
    await expect(
      socialPostService.update({
        ...ref,
        targets: [{ destinationId: fixture.destinationId, text: "other" }],
      }),
    ).rejects.toMatchObject(needsHuman)
    await expect(
      socialPostScheduleService.reschedule({
        ...ref,
        change: { kind: "at", scheduledAt: at },
      }),
    ).rejects.toMatchObject(needsHuman)
    await expect(
      socialPostPublishService.publishNow(ref),
    ).rejects.toMatchObject(needsHuman)
    expect((await postRow(post.id))?.text).toBe("weekly tip")

    const edited = await socialPostService.update({
      ...ref,
      caller: member(fixture),
      text: "member edit",
    })
    expect(edited.text).toBe("member edit")
    await expect(
      socialPostScheduleService.reschedule({
        ...ref,
        change: { kind: "unschedule" },
      }),
    ).resolves.toMatchObject({ status: "draft" })
  })

  test("the post carries its approval state and slot, read-only", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    const dto = await socialPostService.get({
      id: post.id,
      workspaceId: post.workspaceId,
    })

    expect(dto.approvalState).toBe("pending")
    expect(dto.approvalSlotAt?.getTime()).toBe(post.slot.getTime())
    const ordinary = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "plain",
      workspaceId: fixture.workspaceId,
    })
    expect(ordinary.approvalState).toBeNull()
    expect(ordinary.approvalSlotAt).toBeNull()
  })

  test("a slot less than two minutes away counts as passed: approvalSlotPassed, not a validation error", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture, { slotInMs: 60_000 })

    await expect(
      socialPostApprovalService.approve({
        actor: member(fixture),
        expectedUpdatedAt: await updatedAtOf(post.id),
        socialPostId: post.id,
        workspaceId: post.workspaceId,
      }),
    ).rejects.toMatchObject({ code: APPROVAL_SLOT_PASSED_CODE })
    expect(await stateOf(post.id)).toBe("pending")
  })

  test("deleting a post nobody decided is allowed and the run keeps its history as rejected", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)

    await socialPostService.delete({
      id: post.id,
      workspaceId: post.workspaceId,
    })

    expect(await postRow(post.id)).toBeUndefined()
    const runs = await aiSeriesService.listRuns({
      id: post.seriesId,
      limit: 10,
      workspaceId: post.workspaceId,
    })
    expect(runs.items).toHaveLength(1)
    expect(runs.items[0]).toMatchObject({
      outcome: "rejected",
      socialPostId: null,
    })
  })

  test("deleting a waiting post while it is approved never deadlocks: one order of locks (post, then run)", async () => {
    for (let round = 0; round < 8; round += 1) {
      const fixture = await makeFixture()
      const post = await prepared(fixture, { slotInMs: HOUR_MS })
      const stamp = await updatedAtOf(post.id)

      const results = await Promise.allSettled([
        socialPostService.delete({
          id: post.id,
          workspaceId: post.workspaceId,
        }),
        socialPostApprovalService.approve({
          actor: member(fixture),
          expectedUpdatedAt: stamp,
          socialPostId: post.id,
          workspaceId: post.workspaceId,
        }),
      ])

      for (const result of results) {
        if (result.status === "rejected") {
          // A refusal is fine (already decided, not found); a database deadlock is not.
          expect(JSON.stringify(result.reason)).not.toContain("40P01")
          expect((result.reason as { code?: string }).code).not.toBe("40P01")
        }
      }
      const row = await postRow(post.id)
      if (row) {
        expect(["approved", "pending"]).toContain(row.approvalState)
      }
    }
  })

  test("deleting a waiting post while the expiry job runs never deadlocks", async () => {
    for (let round = 0; round < 8; round += 1) {
      const fixture = await makeFixture()
      const post = await prepared(fixture, { slotInMs: -HOUR_MS })

      const results = await Promise.allSettled([
        socialPostService.delete({
          id: post.id,
          workspaceId: post.workspaceId,
        }),
        socialPostApprovalService.expireOverdue(50),
      ])

      for (const result of results) {
        if (result.status === "rejected") {
          expect((result.reason as { code?: string }).code).not.toBe("40P01")
          expect(JSON.stringify(result.reason)).not.toContain("deadlock")
        }
      }
      expect(results[1].status).toBe("fulfilled")
      expect(await postRow(post.id)).toBeUndefined()
      const runs = await aiSeriesService.listRuns({
        id: post.seriesId,
        limit: 10,
        workspaceId: post.workspaceId,
      })
      expect(runs.items[0]?.socialPostId).toBeNull()
      expect(["rejected", "expired"]).toContain(runs.items[0]?.outcome)
    }
  })

  test("a due target of a post waiting for approval is not taken by the scan or by a recovery claim", async () => {
    const fixture = await makeFixture()
    const post = await prepared(fixture)
    const due = new Date(Date.now() - 60_000)
    await db
      .update(socialPostTargetModel)
      .set({ nextAttemptAt: due, scheduledAt: due })
      .where(eq(socialPostTargetModel.socialPostId, post.id))
    const [target] = await db
      .select({ id: socialPostTargetModel.id })
      .from(socialPostTargetModel)
      .where(eq(socialPostTargetModel.socialPostId, post.id))

    await socialPostPublishService.scanDue()
    const claimed = await claimDueTarget({
      expectedDueAt: due,
      id: target?.id ?? "",
      now: new Date(),
      workspaceId: post.workspaceId,
    })

    const queuedTargets = queueAdd.mock.calls.map(
      ([, job]) =>
        (job as { data: { socialPostTargetId: string } }).data
          .socialPostTargetId,
    )
    expect(queuedTargets).not.toContain(target?.id)
    expect(claimed).toBeNull()
    expect((await targetTimes(post.id))[0]?.nextAttemptAt?.getTime()).toBe(
      due.getTime(),
    )
  })
})
