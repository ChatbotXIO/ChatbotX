// @vitest-environment node

/**
 * AI series against a real Postgres: the claim of due preparations (two
 * workers never get one run twice, paused and ended series and copy series are
 * never returned, a run whose slot passed is accounted as missed), the cap on
 * live series under concurrent creates, settling a run, keyset paging of the
 * ledger, the approval state transition under a race, and that the copy
 * series' queries never see an AI series. Needs the migration
 * `add_social_post_ai_series`. Slots are relative to the database clock, never
 * fixed dates. Commits for real, so every test deletes its workspace.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  socialPostPublishRepository,
  socialPostRecurrenceRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  publishDestinationModel,
  socialPostModel,
  socialPostRecurrenceModel,
  socialPostRecurrenceOccurrenceModel,
  socialPostTargetModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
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
vi.mock("../../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))

const { aiSeriesService } = await import(
  "../../src/social-post/ai-series.service"
)
const { AI_SERIES_LIMIT_REACHED_CODE } = await import(
  "../../src/social-post/ai-series-types"
)
const { socialPostRecurrenceService } = await import(
  "../../src/social-post/recurrence.service"
)
const { socialPostService } = await import("../../src/social-post/service")
const { applyApprovalTransition, NEEDS_HUMAN_APPROVAL_CODE } = await import(
  "../../src/social-post/approval-transitions"
)
const { socialPostScheduleService } = await import(
  "../../src/social-post/schedule.service"
)
const { socialPostPublishService } = await import(
  "../../src/social-post/publish.service"
)
const { SOCIAL_POST_AI_SERIES_TEMPLATE_CODE } = await import(
  "../../src/social-post/ai-series-template"
)

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 3_600_000

type Fixture = { destinationId: string; userId: string; workspaceId: string }

/** `HH:mm` UTC of an instant `hours` from now, so a daily series' next run is about that far away. */
const timeIn = (hours: number): string =>
  new Date(Date.now() + hours * HOUR_MS).toISOString().slice(11, 16)

describe.skipIf(!databaseUrl)("AI series on a real database", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `ai-series-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ai-series-${suffix}`, ownerId: user.id })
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
    vi.unstubAllEnvs()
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

  const create = (
    fixture: Fixture,
    overrides: Partial<Parameters<typeof aiSeriesService.create>[0]> = {},
  ) =>
    aiSeriesService.create({
      createdById: fixture.userId,
      createdVia: "api",
      destinationIds: [fixture.destinationId],
      schedule: { kind: "daily", time: timeIn(6) },
      timezone: "UTC",
      topic: "Weekly coffee tips",
      workspaceId: fixture.workspaceId,
      ...overrides,
    })

  const rowOf = async (id: string) => {
    const [row] = await db
      .select()
      .from(socialPostRecurrenceModel)
      .where(eq(socialPostRecurrenceModel.id, id))
    return row
  }

  const ledgerOf = async (id: string) =>
    await db
      .select()
      .from(socialPostRecurrenceOccurrenceModel)
      .where(eq(socialPostRecurrenceOccurrenceModel.recurrenceId, id))
      .orderBy(socialPostRecurrenceOccurrenceModel.occurrenceAt)

  test("a series made less than 24 hours before its first run is due for preparation at once", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)

    const claimed = await aiSeriesService.claimDuePreparations(10)

    const mine = claimed.filter((run) => run.recurrenceId === series.id)
    expect(mine).toHaveLength(1)
    expect(mine[0]?.slot.getTime()).toBe(series.nextRunAt?.getTime())
    expect(mine[0]?.attempt).toBe(1)
    expect(series.destinationIds).toEqual([fixture.destinationId])
  })

  test("a run still more than its lead time away is not claimed", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    await db
      .update(socialPostRecurrenceModel)
      .set({ nextRunAt: new Date(Date.now() + 30 * HOUR_MS) })
      .where(eq(socialPostRecurrenceModel.id, series.id))

    const claimed = await aiSeriesService.claimDuePreparations(50)

    expect(claimed.some((run) => run.recurrenceId === series.id)).toBe(false)
  })

  test("two workers claiming at the same time never get the same run twice", async () => {
    const fixture = await makeFixture()
    const series = await Promise.all(
      [1, 2, 3, 4].map((hours) =>
        create(fixture, { schedule: { kind: "daily", time: timeIn(hours) } }),
      ),
    )
    const ids = new Set(series.map((item) => item.id))

    const batches = await Promise.all(
      Array.from({ length: 6 }, () => aiSeriesService.claimDuePreparations(50)),
    )

    const mine = batches.flat().filter((run) => ids.has(run.recurrenceId))
    expect(mine).toHaveLength(4)
    expect(new Set(mine.map((run) => run.recurrenceId)).size).toBe(4)
  })

  test("a claim that is still held is not handed out again; after its lease ends it is, and an attempt counts only once a job started it", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const [first] = (await aiSeriesService.claimDuePreparations(50)).filter(
      (run) => run.recurrenceId === series.id,
    )
    expect(first?.attempt).toBe(1)

    const again = await aiSeriesService.claimDuePreparations(50)
    expect(again.some((run) => run.recurrenceId === series.id)).toBe(false)

    await db
      .update(socialPostRecurrenceModel)
      .set({ aiPrepareLeaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const retaken = (await aiSeriesService.claimDuePreparations(50)).filter(
      (run) => run.recurrenceId === series.id,
    )
    // Nobody started a job under the first claim: nothing was counted.
    expect(retaken[0]?.attempt).toBe(1)
    expect(retaken[0]?.fence).toBe((first?.fence ?? 0) + 1)

    const started = await aiSeriesService.renewClaim(retaken[0], {
      countAttempt: true,
    })
    expect(started?.attempt).toBe(1)
    await db
      .update(socialPostRecurrenceModel)
      .set({ aiPrepareLeaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const third = (await aiSeriesService.claimDuePreparations(50)).filter(
      (run) => run.recurrenceId === series.id,
    )
    expect(third[0]?.attempt).toBe(2)
  })

  test("a paused or an ended series is not prepared", async () => {
    const fixture = await makeFixture()
    const paused = await create(fixture)
    const ended = await create(fixture)
    await aiSeriesService.pause({
      id: paused.id,
      workspaceId: fixture.workspaceId,
    })
    await aiSeriesService.end({
      id: ended.id,
      workspaceId: fixture.workspaceId,
    })

    const claimed = await aiSeriesService.claimDuePreparations(50)

    expect(
      claimed.some((run) => [paused.id, ended.id].includes(run.recurrenceId)),
    ).toBe(false)
    expect((await rowOf(ended.id)).nextRunAt).toBeNull()
  })

  test("a run whose slot passed is written as missed, never returned, and the series moves on", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const slot = new Date(Date.now() - 2 * HOUR_MS)
    await db
      .update(socialPostRecurrenceModel)
      .set({ nextRunAt: slot })
      .where(eq(socialPostRecurrenceModel.id, series.id))

    const claimed = await aiSeriesService.claimDuePreparations(50)

    expect(claimed.some((run) => run.recurrenceId === series.id)).toBe(false)
    const [row] = await ledgerOf(series.id)
    expect(row?.outcome).toBe("missed")
    expect(row?.occurrenceAt.getTime()).toBe(slot.getTime())
    const after = await rowOf(series.id)
    expect(after.nextRunAt && after.nextRunAt > new Date()).toBe(true)
    expect(after.aiPrepareAttempts).toBe(0)
    expect(after.aiPrepareLeaseExpiresAt).toBeNull()
  })

  test("settling a claimed run writes the ledger row and moves to the next slot once", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const [run] = (await aiSeriesService.claimDuePreparations(50)).filter(
      (item) => item.recurrenceId === series.id,
    )
    if (!run) {
      throw new Error("the run was not claimed")
    }
    const settle = (fence: number) =>
      db.transaction((tx) =>
        aiSeriesService.settleRunInTx(tx, {
          errorCode: "aiNotConnected",
          fence,
          outcome: "prepareFailed",
          recurrenceId: run.recurrenceId,
          slot: run.slot,
          socialPostId: null,
          workspaceId: fixture.workspaceId,
        }),
      )

    expect(await settle(run.fence + 1)).toBe(false)
    const results = await Promise.all([settle(run.fence), settle(run.fence)])

    expect(results.filter(Boolean)).toHaveLength(1)
    const rows = await ledgerOf(series.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      errorCode: "aiNotConnected",
      outcome: "prepareFailed",
    })
    const after = await rowOf(series.id)
    expect(after.nextRunAt?.getTime()).toBe(run.slot.getTime() + 24 * HOUR_MS)
    expect(after.occurrenceCount).toBe(0)
  })

  test("at most POST_AI_SERIES_MAX live series per workspace, even when created together", async () => {
    vi.stubEnv("POST_AI_SERIES_MAX", "2")
    const fixture = await makeFixture()

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => create(fixture)),
    )

    const failed = results.filter((result) => result.status === "rejected")
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(2)
    expect(failed).toHaveLength(3)
    for (const result of failed) {
      expect(result.reason).toMatchObject({
        code: AI_SERIES_LIMIT_REACHED_CODE,
      })
    }
    // A refused create leaves no template post behind.
    const posts = await db
      .select({ id: socialPostModel.id })
      .from(socialPostModel)
      .where(eq(socialPostModel.workspaceId, fixture.workspaceId))
    expect(posts).toHaveLength(2)
  })

  test("ending a series frees its place under the cap", async () => {
    vi.stubEnv("POST_AI_SERIES_MAX", "1")
    const fixture = await makeFixture()
    const first = await create(fixture)
    await expect(create(fixture)).rejects.toMatchObject({
      code: AI_SERIES_LIMIT_REACHED_CODE,
    })

    await aiSeriesService.end({
      id: first.id,
      workspaceId: fixture.workspaceId,
    })

    await expect(create(fixture)).resolves.toBeDefined()
  })

  test("the same idempotency key creates one series", async () => {
    const fixture = await makeFixture()

    const [a, b] = await Promise.all([
      create(fixture, { idempotencyKey: "k-1" }),
      create(fixture, { idempotencyKey: "k-1" }),
    ])

    expect(a.id).toBe(b.id)
    const rows = await db
      .select({ id: socialPostRecurrenceModel.id })
      .from(socialPostRecurrenceModel)
      .where(eq(socialPostRecurrenceModel.workspaceId, fixture.workspaceId))
    expect(rows).toHaveLength(1)
  })

  test("the ledger pages by keyset: two pages share no row", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    await db.insert(socialPostRecurrenceOccurrenceModel).values(
      Array.from({ length: 5 }, (_, index) => ({
        localSlot: `2026-01-0${index + 1} 09:00`,
        occurrenceAt: new Date(Date.UTC(2026, 0, index + 1, 9)),
        outcome: "prepared" as const,
        recurrenceId: series.id,
        workspaceId: fixture.workspaceId,
      })),
    )
    const ref = { id: series.id, workspaceId: fixture.workspaceId }

    const first = await aiSeriesService.listRuns({ ...ref, limit: 3 })
    const second = await aiSeriesService.listRuns({
      ...ref,
      cursor: first.nextCursor,
      limit: 3,
    })

    expect(first.items).toHaveLength(3)
    expect(second.items).toHaveLength(2)
    expect(second.nextCursor).toBeUndefined()
    const ids = [...first.items, ...second.items].map((item) => item.id)
    expect(new Set(ids).size).toBe(5)
    expect(first.items[0]?.slot.getTime()).toBeGreaterThan(
      second.items[0]?.slot.getTime() ?? 0,
    )
  })

  test("the copy series' queries and jobs never see an AI series", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    await db
      .update(socialPostRecurrenceModel)
      .set({ nextRunAt: new Date(Date.now() - 60_000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const key = {
      socialPostId: series.socialPostId,
      workspaceId: fixture.workspaceId,
    }

    const due = await socialPostRecurrenceRepository.listDue({ limit: 500 })
    expect(due.some((item) => item.id === series.id)).toBe(false)

    const listed = await socialPostRecurrenceRepository.listByPosts({
      postIds: [series.socialPostId],
      workspaceId: fixture.workspaceId,
    })
    expect(listed).toHaveLength(0)

    const rule: RecurrenceRule = {
      end: { kind: "never" },
      frequency: "daily",
      interval: 1,
      startsOn: "2026-01-01",
      timeOfDay: "09:00",
      timezone: "UTC",
    }
    await expect(socialPostRecurrenceService.get(key)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
    await expect(socialPostRecurrenceService.pause(key)).rejects.toMatchObject({
      httpStatusCode: 404,
    })
    await expect(
      socialPostRecurrenceService.setRule({ ...key, rule }),
    ).rejects.toMatchObject({ code: SOCIAL_POST_AI_SERIES_TEMPLATE_CODE })
    // The template of an AI series is still never published itself, and the
    // answer points at the AI series operations, ended or not.
    await expect(
      socialPostRecurrenceService.assertNotTemplate(key),
    ).rejects.toMatchObject({ code: SOCIAL_POST_AI_SERIES_TEMPLATE_CODE })
    // And the copy series' own scan leaves it untouched.
    const row = await rowOf(series.id)
    expect(row.occurrenceCount).toBe(0)
    expect(await ledgerOf(series.id)).toHaveLength(0)
  })

  test("a copy series is not claimed for AI preparation and still runs as before", async () => {
    const fixture = await makeFixture()
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "weekly tip",
      workspaceId: fixture.workspaceId,
    })
    const key = { socialPostId: post.id, workspaceId: fixture.workspaceId }
    await socialPostRecurrenceService.setRule({
      ...key,
      rule: {
        end: { kind: "never" },
        frequency: "daily",
        interval: 1,
        startsOn: "2026-01-01",
        timeOfDay: "09:00",
        timezone: "UTC",
      },
    })
    const copy = await socialPostRecurrenceRepository.findByPost(key)
    await db
      .update(socialPostRecurrenceModel)
      .set({ nextRunAt: new Date(Date.now() + HOUR_MS) })
      .where(eq(socialPostRecurrenceModel.socialPostId, post.id))

    const claimed = await aiSeriesService.claimDuePreparations(50)

    expect(claimed.some((run) => run.recurrenceId === copy?.id)).toBe(false)
    expect(copy?.mode).toBe("copy")
  })

  test("two members deciding at once: one wins, the other is told the post was already decided", async () => {
    const fixture = await makeFixture()
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      workspaceId: fixture.workspaceId,
    })
    await db
      .update(socialPostModel)
      .set({
        approvalSlotAt: new Date(Date.now() + HOUR_MS),
        approvalState: "pending",
      })
      .where(eq(socialPostModel.id, post.id))
    const decide = (to: "approved" | "rejected") =>
      db.transaction(async (tx) => {
        await socialPostRepository.lockForUpdate(
          { id: post.id, workspaceId: fixture.workspaceId },
          tx,
        )
        return await applyApprovalTransition(tx, {
          decider: { kind: "member", userId: fixture.userId },
          from: "pending",
          id: post.id,
          to,
          workspaceId: fixture.workspaceId,
        })
      })

    const results = await Promise.all([decide("approved"), decide("rejected")])

    expect(results.filter(Boolean)).toHaveLength(1)
    const [row] = await db
      .select()
      .from(socialPostModel)
      .where(eq(socialPostModel.id, post.id))
    expect(["approved", "rejected"]).toContain(row?.approvalState)
  })

  // ---- H1: the series never prepares a slot twice and heals itself --------------

  const claimOf = async (recurrenceId: string) =>
    (await aiSeriesService.claimDuePreparations(50)).find(
      (run) => run.recurrenceId === recurrenceId,
    )

  const claimedRun = async (recurrenceId: string) => {
    const run = await claimOf(recurrenceId)
    if (!run) {
      throw new Error("the run was not claimed")
    }
    return run
  }

  const settleClaim = async (
    run: Awaited<ReturnType<typeof claimedRun>>,
    workspaceId: string,
  ) =>
    await db.transaction((tx) =>
      aiSeriesService.settleRunInTx(tx, {
        errorCode: null,
        fence: run.fence,
        outcome: "prepared",
        recurrenceId: run.recurrenceId,
        slot: run.slot,
        socialPostId: null,
        workspaceId,
      }),
    )

  test("prepare, pause, resume, claim: the prepared slot is not claimed again", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const ref = { id: series.id, workspaceId: fixture.workspaceId }
    const run = await claimedRun(series.id)
    await settleClaim(run, fixture.workspaceId)

    await aiSeriesService.pause(ref)
    await aiSeriesService.resume(ref)

    const after = await rowOf(series.id)
    expect(after.nextRunAt?.getTime()).toBe(run.slot.getTime() + 24 * HOUR_MS)
    expect(after.accountedThroughAt?.getTime()).toBe(run.slot.getTime())
    expect(await claimOf(series.id)).toBeUndefined()
    expect(await ledgerOf(series.id)).toHaveLength(1)
  })

  test("prepare, then a schedule edit that adds a weekday, then claim: the prepared slot is not claimed again", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const run = await claimedRun(series.id)
    await settleClaim(run, fixture.workspaceId)

    await aiSeriesService.update({
      id: series.id,
      schedule: {
        kind: "weekdays",
        time: timeIn(6),
        weekdays: [0, 1, 2, 3, 4, 5, 6],
      },
      workspaceId: fixture.workspaceId,
    })

    const after = await rowOf(series.id)
    expect(after.nextRunAt?.getTime()).toBeGreaterThan(run.slot.getTime())
    expect(after.accountedThroughAt?.getTime()).toBeGreaterThanOrEqual(
      run.slot.getTime(),
    )
    expect(await claimOf(series.id)).toBeUndefined()
    expect(await ledgerOf(series.id)).toHaveLength(1)
  })

  test("a ledger row that already exists still moves the series past its slot", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const slot = series.nextRunAt
    if (!slot) {
      throw new Error("no next run")
    }
    await db.insert(socialPostRecurrenceOccurrenceModel).values({
      localSlot: slot.toISOString().slice(0, 16).replace("T", " "),
      occurrenceAt: slot,
      outcome: "prepared",
      recurrenceId: series.id,
      workspaceId: fixture.workspaceId,
    })
    const run = await claimedRun(series.id)

    expect(await settleClaim(run, fixture.workspaceId)).toBe(false)

    const after = await rowOf(series.id)
    expect(after.nextRunAt?.getTime()).toBe(slot.getTime() + 24 * HOUR_MS)
    expect(after.occurrenceCount).toBe(0)
    expect(await claimOf(series.id)).toBeUndefined()
  })

  // ---- M1: the fence only goes up --------------------------------------------------

  test.each([
    ["the topic", { topic: "A different topic" }],
    ["the schedule", { schedule: { kind: "daily", time: "03:00" } }],
  ])("a worker holding the old fence cannot settle after an edit of %s", async (_name, edit) => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const run = await claimedRun(series.id)

    await aiSeriesService.update({
      id: series.id,
      workspaceId: fixture.workspaceId,
      ...edit,
    })

    expect(await settleClaim(run, fixture.workspaceId)).toBe(false)
    expect(await ledgerOf(series.id)).toHaveLength(0)
    expect((await rowOf(series.id)).aiPrepareFence).toBeGreaterThan(run.fence)
  })

  test("pause, resume and end add to the fence too", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const ref = { id: series.id, workspaceId: fixture.workspaceId }
    const fences = [(await rowOf(series.id)).aiPrepareFence]

    for (const step of [
      () => aiSeriesService.pause(ref),
      () => aiSeriesService.resume(ref),
      () => aiSeriesService.end(ref),
    ]) {
      await step()
      fences.push((await rowOf(series.id)).aiPrepareFence)
    }

    expect(fences).toEqual([0, 1, 2, 3])
  })

  test("a topic edit while a claim is held keeps its lease and its retry count; releasing it lets the next scan claim at once", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const ref = { id: series.id, workspaceId: fixture.workspaceId }
    const run = await claimedRun(series.id)
    const held = await rowOf(series.id)

    await aiSeriesService.update({ ...ref, topic: "first edit" })
    await aiSeriesService.update({ ...ref, topic: "second edit" })

    const edited = await rowOf(series.id)
    expect(edited.aiPrepareAttempts).toBe(0)
    expect(edited.aiPrepareLeaseExpiresAt?.getTime()).toBe(
      held.aiPrepareLeaseExpiresAt?.getTime(),
    )
    expect(edited.aiPrepareFence).toBe(run.fence + 2)
    // Still protected: the old worker is still running.
    expect(await claimOf(series.id)).toBeUndefined()
    // Its settle fails on the fence, and it gives the claim up.
    expect(await settleClaim(run, fixture.workspaceId)).toBe(false)
    expect(
      await aiSeriesService.releaseClaim({
        leaseToken: run.leaseToken,
        recurrenceId: series.id,
        workspaceId: fixture.workspaceId,
      }),
    ).toBe(true)
    const retaken = await claimedRun(series.id)
    expect(retaken.attempt).toBe(run.attempt)
    expect(retaken.fence).toBe(run.fence + 3)
  })

  test("releasing a claim that is no longer this one's leaves the newer claim alone", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const first = await claimedRun(series.id)
    await db
      .update(socialPostRecurrenceModel)
      .set({ aiPrepareLeaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const second = await claimedRun(series.id)

    const released = await aiSeriesService.releaseClaim({
      leaseToken: first.leaseToken,
      recurrenceId: series.id,
      workspaceId: fixture.workspaceId,
    })

    expect(released).toBe(false)
    expect((await rowOf(series.id)).aiPrepareLeaseExpiresAt).not.toBeNull()
    expect(second.fence).toBe(first.fence + 1)
  })

  test("an edit that moves the slot clears the claim and starts the retries over", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    await claimedRun(series.id)

    await aiSeriesService.update({
      id: series.id,
      schedule: { kind: "daily", time: timeIn(8) },
      workspaceId: fixture.workspaceId,
    })

    const after = await rowOf(series.id)
    expect(after.aiPrepareAttempts).toBe(0)
    expect(after.aiPrepareLeaseExpiresAt).toBeNull()
  })

  // ---- M2 --------------------------------------------------------------------------

  test("a refused update leaves the destinations unchanged", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        channel: "messenger",
        name: "second page",
        sourceId: `page-second-${Date.now()}-${Math.random()}`,
        workspaceId: fixture.workspaceId,
      })
      .returning({ id: inboxModel.id })
    const [second] = await db
      .insert(publishDestinationModel)
      .values({
        inboxId: inbox.id,
        provider: "facebook",
        workspaceId: fixture.workspaceId,
      })
      .returning({ id: publishDestinationModel.id })

    await expect(
      aiSeriesService.update({
        destinationIds: [second.id],
        id: series.id,
        schedule: { dates: ["2020-01-01"], kind: "dates", time: "09:00" },
        workspaceId: fixture.workspaceId,
      }),
    ).rejects.toMatchObject({ field: "schedule" })

    const targets = await db
      .select({ destinationId: socialPostTargetModel.publishDestinationId })
      .from(socialPostTargetModel)
      .where(eq(socialPostTargetModel.socialPostId, series.socialPostId))
    expect(targets.map((target) => target.destinationId)).toEqual([
      fixture.destinationId,
    ])
  })

  // ---- M3: the template post is the series', not the seller's ----------------------

  test("the template is hidden from the list, the counts and the calendar, and cannot be edited, deleted or duplicated", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const ordinary = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "an ordinary post",
      workspaceId: fixture.workspaceId,
    })
    await db
      .update(socialPostTargetModel)
      .set({ scheduledAt: new Date(Date.now() + 2 * HOUR_MS) })
      .where(eq(socialPostTargetModel.workspaceId, fixture.workspaceId))
    const ref = { id: series.socialPostId, workspaceId: fixture.workspaceId }

    const list = await socialPostService.list({
      filters: {},
      workspaceId: fixture.workspaceId,
    })
    const calendar = await socialPostService.list({
      filters: {
        from: new Date(Date.now() - HOUR_MS),
        to: new Date(Date.now() + 5 * HOUR_MS),
      },
      workspaceId: fixture.workspaceId,
    })
    const counts = await socialPostService.countByBucket({
      filters: {},
      workspaceId: fixture.workspaceId,
    })

    expect(list.items.map((post) => post.id)).toEqual([ordinary.id])
    expect(calendar.items.map((post) => post.id)).toEqual([ordinary.id])
    expect(counts.all).toBe(1)
    expect(counts.drafts).toBe(1)
    for (const act of [
      () => socialPostService.update({ ...ref, text: "changed" }),
      () => socialPostService.delete(ref),
      () =>
        socialPostService.duplicate({
          createdById: null,
          createdVia: "api",
          ...ref,
        }),
    ]) {
      await expect(act()).rejects.toMatchObject({
        code: SOCIAL_POST_AI_SERIES_TEMPLATE_CODE,
        httpStatusCode: 409,
      })
    }
    // The series itself can still change its own destinations.
    await expect(
      aiSeriesService.update({
        destinationIds: [fixture.destinationId],
        id: series.id,
        workspaceId: fixture.workspaceId,
      }),
    ).resolves.toBeDefined()
    expect(await socialPostRepository.findForWorkspace(ref)).not.toBeNull()
  })

  // ---- M5: a post waiting for approval never schedules or publishes -------------------

  const awaiting = async (
    fixture: Fixture,
    state: "pending" | "expired" | "rejected",
  ) => {
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "weekly tip",
      workspaceId: fixture.workspaceId,
    })
    await db
      .update(socialPostModel)
      .set({
        approvalSlotAt: new Date(Date.now() + HOUR_MS),
        approvalState: state,
      })
      .where(eq(socialPostModel.id, post.id))
    return { id: post.id, workspaceId: fixture.workspaceId }
  }

  test.each([
    "pending",
    "expired",
    "rejected",
  ] as const)("a %s post cannot be scheduled, rescheduled or published, by anyone", async (state) => {
    const fixture = await makeFixture()
    const ref = await awaiting(fixture, state)
    const at = new Date(Date.now() + 6 * HOUR_MS)
    const refused = {
      code: NEEDS_HUMAN_APPROVAL_CODE,
      httpStatusCode: 403,
    }

    await expect(
      socialPostScheduleService.schedule({ ...ref, plan: { scheduledAt: at } }),
    ).rejects.toMatchObject(refused)
    await expect(
      socialPostScheduleService.reschedule({
        ...ref,
        change: { kind: "at", scheduledAt: at },
      }),
    ).rejects.toMatchObject(refused)
    await expect(
      socialPostPublishService.publishNow(ref),
    ).rejects.toMatchObject(refused)
    const targets = await db
      .select({ nextAttemptAt: socialPostTargetModel.nextAttemptAt })
      .from(socialPostTargetModel)
      .where(eq(socialPostTargetModel.socialPostId, ref.id))
    expect(targets.every((target) => target.nextAttemptAt === null)).toBe(true)
  })

  test("an approved post still schedules", async () => {
    const fixture = await makeFixture()
    const approved = await awaiting(fixture, "pending")
    await db
      .update(socialPostModel)
      .set({ approvalState: "approved" })
      .where(eq(socialPostModel.id, approved.id))

    // A person approved it, so only a member may move it now (a token is refused).
    const scheduled = await socialPostScheduleService.schedule({
      ...approved,
      caller: { kind: "member", userId: fixture.userId },
      plan: { scheduledAt: new Date(Date.now() + 6 * HOUR_MS) },
    })

    expect(scheduled.status).toBe("scheduled")
  })

  test("the publisher skips a due target of a post waiting for approval, and still takes an ordinary one", async () => {
    const fixture = await makeFixture()
    const waiting = await awaiting(fixture, "pending")
    const ordinary = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "weekly tip",
      workspaceId: fixture.workspaceId,
    })
    // Somehow both became due.
    const due = new Date(Date.now() - 60_000)
    await db
      .update(socialPostTargetModel)
      .set({ nextAttemptAt: due, scheduledAt: due })
      .where(eq(socialPostTargetModel.workspaceId, fixture.workspaceId))
    const targetOf = async (postId: string) => {
      const [row] = await db
        .select({ id: socialPostTargetModel.id })
        .from(socialPostTargetModel)
        .where(eq(socialPostTargetModel.socialPostId, postId))
      return row.id
    }
    const now = new Date()
    const window = {
      lateCutoff: new Date(now.getTime() - 5 * HOUR_MS),
      now,
    }
    const leaseUntil = new Date(now.getTime() + 600_000)

    const claimedIds = (
      await socialPostPublishRepository.claimDue({
        ...window,
        limit: 500,
        pushBackUntil: leaseUntil,
      })
    ).map((row) => row.id)
    const direct = await socialPostPublishRepository.claim({
      ...window,
      id: await targetOf(waiting.id),
      leaseUntil,
      workspaceId: fixture.workspaceId,
    })

    expect(claimedIds).toContain(await targetOf(ordinary.id))
    expect(claimedIds).not.toContain(await targetOf(waiting.id))
    expect(direct).toBeNull()
  })
  test("a frozen workspace's claim counts nothing and waits; once unfrozen the run is claimed at attempt 1 and settles", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const run = await claimedRun(series.id)
    expect(run.attempt).toBe(1)

    expect(
      await aiSeriesService.releaseClaim({
        ...run,
        hold: "frozen",
        workspaceId: fixture.workspaceId,
      }),
    ).toBe(true)

    const waiting = await rowOf(series.id)
    expect(waiting.aiPrepareAttempts).toBe(0)
    expect(waiting.aiPrepareLeaseExpiresAt?.getTime()).toBeGreaterThan(
      Date.now(),
    )
    // Left alone while it waits: a frozen run does not fill every scan.
    expect(await claimOf(series.id)).toBeUndefined()

    await db
      .update(socialPostRecurrenceModel)
      .set({ aiPrepareLeaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const retaken = await claimedRun(series.id)
    expect(retaken.attempt).toBe(1)
    expect(retaken.slot.getTime()).toBe(run.slot.getTime())
    expect(await settleClaim(retaken, fixture.workspaceId)).toBe(true)
  })

  test("a refund gives back the attempt a job counted, never below zero", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const claimed = await claimedRun(series.id)
    const run = await aiSeriesService.renewClaim(claimed, {
      countAttempt: true,
    })
    if (!run) {
      throw new Error("the claim was not renewed")
    }
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(1)

    await aiSeriesService.releaseClaim({ ...run, refundAttempt: true })
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(0)

    // A second refund of a lease that is gone changes nothing.
    await aiSeriesService.releaseClaim({ ...run, refundAttempt: true })
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(0)
  })

  test("a job that starts under a claim a later claim replaced counts nothing and cannot pay twice", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const stale = await claimedRun(series.id)
    await db
      .update(socialPostRecurrenceModel)
      .set({ aiPrepareLeaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(socialPostRecurrenceModel.id, series.id))
    const current = await claimedRun(series.id)

    expect(
      await aiSeriesService.renewClaim(stale, { countAttempt: true }),
    ).toBeNull()
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(0)

    const started = await aiSeriesService.renewClaim(current, {
      countAttempt: true,
    })
    expect(started?.attempt).toBe(1)
  })

  test("a job that starts within its lease renews it and counts one attempt; a rerun of the same claim counts none", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const claimed = await claimedRun(series.id)
    const before = (await rowOf(series.id)).aiPrepareLeaseExpiresAt

    const started = await aiSeriesService.renewClaim(claimed, {
      countAttempt: true,
    })
    const after = await rowOf(series.id)
    expect(started?.attempt).toBe(1)
    expect(after.aiPrepareAttempts).toBe(1)
    expect(after.aiPrepareLeaseExpiresAt?.getTime()).toBeGreaterThan(
      before?.getTime() ?? 0,
    )

    if (!started) {
      throw new Error("the claim was not renewed")
    }
    const again = await aiSeriesService.renewClaim(started, {
      countAttempt: false,
    })
    expect(again?.attempt).toBe(1)
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(1)
  })

  test("a job that starts after an edit of the series counts nothing", async () => {
    const fixture = await makeFixture()
    const series = await create(fixture)
    const claimed = await claimedRun(series.id)

    await aiSeriesService.update({
      id: series.id,
      topic: "edited",
      workspaceId: fixture.workspaceId,
    })

    expect(
      await aiSeriesService.renewClaim(claimed, { countAttempt: true }),
    ).toBeNull()
    expect((await rowOf(series.id)).aiPrepareAttempts).toBe(0)
  })
})
