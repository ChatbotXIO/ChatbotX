// @vitest-environment node

/**
 * Preparing a run of an AI series against a real Postgres, with a fake model
 * (no AI provider is called): one post per run however often it is tried, an
 * edit during the model call rolls the post back, a run already in the ledger
 * only moves the series on, and the run list derives `needsMedia` from the post
 * and its image job. Needs the migrations `add_social_post_ai_series` and
 * `add_social_post_occurrence_written_facts`. Slots are relative to the
 * database clock. Commits for real, so every test deletes its workspace.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  aiMediaJobRepository,
  socialPostRecurrenceRepository,
} from "@chatbotx.io/database/repositories"
import {
  aiMediaJobModel,
  inboxModel,
  publishDestinationModel,
  socialPostModel,
  socialPostRecurrenceModel,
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
vi.mock("../../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))
vi.mock("../../src/social-post/notify", () => ({
  announcePostAwaitingApproval: vi.fn().mockResolvedValue(undefined),
  emitSocialPostChanged: vi.fn().mockResolvedValue(undefined),
}))
// The guard is Redis-backed: run the model call directly, no key, no limit.
vi.mock("../../src/social-post-ai/service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/social-post-ai/service")
  >()),
  runGuardedAiCall: async (input: {
    prepare: (context: { paid: () => void }) => Promise<unknown>
    produce: (prepared: unknown, signal: AbortSignal) => Promise<unknown>
  }) =>
    await input.produce(
      await input.prepare({ paid: () => undefined }),
      new AbortController().signal,
    ),
}))

const { ChatbotXException } = await import("../../src/errors")
const { PostAiProviderFailure } = await import(
  "../../src/social-post-ai/service"
)
const { aiSeriesService } = await import(
  "../../src/social-post/ai-series.service"
)
const { socialPostAiSeriesRunService } = await import(
  "../../src/social-post-ai/series-run.service"
)
const { seriesRunKey } = await import(
  "../../src/social-post-ai/series-run.service"
)

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 3_600_000

type Fixture = { destinationId: string; userId: string; workspaceId: string }

const timeIn = (hours: number): string =>
  new Date(Date.now() + hours * HOUR_MS).toISOString().slice(11, 16)

const draft = {
  angle: "morning",
  missingFacts: [],
  opening: "Hello.",
  productId: null,
  variants: [{ provider: "facebook" as const, text: "Hello. A post." }],
}

describe.skipIf(!databaseUrl)(
  "preparing an AI series run on a real database",
  () => {
    const created: Fixture[] = []

    const makeFixture = async (): Promise<Fixture> => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await db
        .insert(userModel)
        .values({ email: `ai-series-run-${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: `ai-series-run-${suffix}`, ownerId: user.id })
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
      for (const { workspaceId, userId } of created.splice(0)) {
        await db
          .delete(socialPostRecurrenceOccurrenceModel)
          .where(
            eq(socialPostRecurrenceOccurrenceModel.workspaceId, workspaceId),
          )
        await db
          .delete(socialPostTargetModel)
          .where(eq(socialPostTargetModel.workspaceId, workspaceId))
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, workspaceId))
        await db.delete(userModel).where(eq(userModel.id, userId))
      }
    })

    const startSeries = async () => {
      const fixture = await makeFixture()
      const series = await aiSeriesService.create({
        createdById: fixture.userId,
        createdVia: "api",
        destinationIds: [fixture.destinationId],
        schedule: { kind: "daily", time: timeIn(6) },
        timezone: "UTC",
        topic: "Weekly coffee tips",
        workspaceId: fixture.workspaceId,
      })
      // Claimed by hand, never through `claimDuePreparations`: that call takes
      // every due series of the database, so a test file running at the same
      // time (the claim tests of the other file) would steal this run's claim.
      const [claimed] = await db
        .update(socialPostRecurrenceModel)
        .set({
          aiPrepareFence: sql`${socialPostRecurrenceModel.aiPrepareFence} + 1`,
          aiPrepareLeaseExpiresAt: sql`now() + interval '10 minutes'`,
        })
        .where(eq(socialPostRecurrenceModel.id, series.id))
        .returning({
          fence: socialPostRecurrenceModel.aiPrepareFence,
          leaseToken: sql<string>`${socialPostRecurrenceModel.aiPrepareLeaseExpiresAt}::text`,
          slot: socialPostRecurrenceModel.nextRunAt,
        })
      if (!claimed?.slot) {
        throw new Error("the run could not be claimed")
      }
      const claim = {
        attempt: 1,
        fence: claimed.fence,
        leaseToken: claimed.leaseToken,
        recurrenceId: series.id,
        slot: claimed.slot,
        workspaceId: fixture.workspaceId,
      }
      const started = await aiSeriesService.renewClaim(claim, {
        countAttempt: true,
      })
      if (!started) {
        throw new Error("the claim did not start")
      }
      return { claim: started, fixture, series }
    }

    const runWith = (
      claim: { recurrenceId: string },
      onWrite: () => Promise<void> = () => Promise.resolve(),
    ) => ({
      actorId: `series:${claim.recurrenceId}`,
      choice: null,
      idempotencyKey: "k",
      prepare: () =>
        Promise.resolve({
          writeSeriesRun: async () => {
            await onWrite()
            return draft
          },
        }),
    })

    const postsOf = async (workspaceId: string) =>
      await db
        .select()
        .from(socialPostModel)
        .where(eq(socialPostModel.workspaceId, workspaceId))

    const rowOf = async (id: string) => {
      const [row] = await db
        .select()
        .from(socialPostRecurrenceModel)
        .where(eq(socialPostRecurrenceModel.id, id))
      return row
    }

    test("prepares one draft: pending approval at the slot, never scheduled, the run in the ledger", async () => {
      const { claim, fixture, series } = await startSeries()

      await expect(
        socialPostAiSeriesRunService.prepare({
          claim,
          run: runWith(claim),
        }),
      ).resolves.toBe(true)

      const posts = (await postsOf(fixture.workspaceId)).filter(
        (post) => post.idempotencyKey === seriesRunKey(series.id, claim.slot),
      )
      expect(posts).toHaveLength(1)
      expect(posts[0]).toMatchObject({
        approvalState: "pending",
        createdVia: "aiSeries",
      })
      expect(posts[0]?.approvalSlotAt?.getTime()).toBe(claim.slot.getTime())
      const ledger = await db
        .select()
        .from(socialPostRecurrenceOccurrenceModel)
        .where(eq(socialPostRecurrenceOccurrenceModel.recurrenceId, series.id))
      expect(ledger).toHaveLength(1)
      expect(ledger[0]).toMatchObject({
        outcome: "prepared",
        socialPostId: posts[0]?.id,
      })
      expect((await rowOf(series.id)).nextRunAt?.getTime()).toBeGreaterThan(
        claim.slot.getTime(),
      )
    })

    test("an edit during the model call rolls the post back and gives the claim up", async () => {
      const { claim, fixture, series } = await startSeries()
      // The release's own answer is asserted, not the lease column: a global
      // claim from another test file may take the lease after it was released.
      const release = vi.spyOn(aiSeriesService, "releaseClaim")

      await expect(
        socialPostAiSeriesRunService.prepare({
          claim,
          run: runWith(claim, async () => {
            await aiSeriesService.update({
              id: series.id,
              topic: "edited during the call",
              workspaceId: fixture.workspaceId,
            })
          }),
        }),
      ).resolves.toBe(false)

      expect(
        (await postsOf(fixture.workspaceId)).filter(
          (post) => post.idempotencyKey === seriesRunKey(series.id, claim.slot),
        ),
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(socialPostRecurrenceOccurrenceModel)
          .where(
            eq(socialPostRecurrenceOccurrenceModel.recurrenceId, series.id),
          ),
      ).toHaveLength(0)
      const after = await rowOf(series.id)
      expect(after.nextRunAt?.getTime()).toBe(claim.slot.getTime())
      await expect(release.mock.results[0]?.value).resolves.toBe(true)
      release.mockRestore()
    })

    test("an AI call that fails with the rate limit leaves the claim the handler holds valid: the re-queued job renews it without counting, and the refund applies", async () => {
      const { claim, series } = await startSeries()
      expect((await rowOf(series.id)).aiPrepareAttempts).toBe(1)

      await expect(
        socialPostAiSeriesRunService.prepare({
          claim,
          run: runWith(claim, () =>
            Promise.reject(new ChatbotXException("slow", "aiRateLimited", 429)),
          ),
        }),
      ).rejects.toMatchObject({ code: "aiRateLimited" })

      // The delayed job of the same claim renews it (no second attempt) ...
      const requeued = await aiSeriesService.renewClaim(claim, {
        countAttempt: false,
      })
      expect(requeued).not.toBeNull()
      expect((await rowOf(series.id)).aiPrepareAttempts).toBe(1)
      if (!requeued) {
        throw new Error("the claim was superseded")
      }
      // ... and when the waits run out, the refund of the handler's release lands.
      expect(
        await aiSeriesService.releaseClaim({
          ...requeued,
          refundAttempt: true,
        }),
      ).toBe(true)
      expect((await rowOf(series.id)).aiPrepareAttempts).toBe(0)
    })

    test("a provider failure leaves a claim that releases, so the next scan can take the run", async () => {
      const { claim, series } = await startSeries()

      await expect(
        socialPostAiSeriesRunService.prepare({
          claim,
          run: runWith(claim, () =>
            Promise.reject(new PostAiProviderFailure("timeout")),
          ),
        }),
      ).rejects.toMatchObject({ code: "timeout" })

      expect(await aiSeriesService.releaseClaim(claim)).toBe(true)
      // Released: the lease it held is gone, so the same claim no longer renews.
      expect(
        await aiSeriesService.renewClaim(claim, { countAttempt: false }),
      ).toBeNull()
      expect((await rowOf(series.id)).aiPrepareAttempts).toBe(1)
    })

    test("two preparations of the same run at once make one post", async () => {
      const { claim, fixture, series } = await startSeries()

      const results = await Promise.all([
        socialPostAiSeriesRunService.prepare({ claim, run: runWith(claim) }),
        socialPostAiSeriesRunService.prepare({ claim, run: runWith(claim) }),
      ])

      expect(results.filter(Boolean)).toHaveLength(1)
      expect(
        (await postsOf(fixture.workspaceId)).filter(
          (post) => post.idempotencyKey === seriesRunKey(series.id, claim.slot),
        ),
      ).toHaveLength(1)
      expect(
        await db
          .select()
          .from(socialPostRecurrenceOccurrenceModel)
          .where(
            eq(socialPostRecurrenceOccurrenceModel.recurrenceId, series.id),
          ),
      ).toHaveLength(1)
    })

    test("a run already in the ledger only moves the series on: no post is made", async () => {
      const { claim, fixture, series } = await startSeries()
      await db.transaction(async (tx) => {
        await socialPostRecurrenceRepository.insertLedgerRow(
          {
            localSlot: claim.slot.toISOString().slice(0, 16).replace("T", " "),
            occurrenceAt: claim.slot,
            outcome: "prepared",
            recurrenceId: series.id,
            socialPostId: null,
            workspaceId: fixture.workspaceId,
          },
          tx,
        )
      })

      await expect(
        socialPostAiSeriesRunService.prepare({ claim, run: runWith(claim) }),
      ).resolves.toBe(false)

      expect(
        (await postsOf(fixture.workspaceId)).filter(
          (post) => post.idempotencyKey === seriesRunKey(series.id, claim.slot),
        ),
      ).toHaveLength(0)
      expect((await rowOf(series.id)).nextRunAt?.getTime()).toBeGreaterThan(
        claim.slot.getTime(),
      )
    })

    test("the run list shows needsMedia for a post with no picture and no image job on the way, and clears it while a job is queued", async () => {
      const { claim, fixture, series } = await startSeries()
      await socialPostAiSeriesRunService.prepare({ claim, run: runWith(claim) })
      const [post] = (await postsOf(fixture.workspaceId)).filter(
        (item) => item.idempotencyKey === seriesRunKey(series.id, claim.slot),
      )
      const needsMedia = async () =>
        (
          await aiSeriesService.listRuns({
            id: series.id,
            workspaceId: fixture.workspaceId,
          })
        ).items[0]?.needsMedia

      // No picture and no job (the image limit was reached, or no image AI).
      expect(await needsMedia()).toBe(true)

      const job = await aiMediaJobRepository.create({
        createdBy: null,
        input: { attachToSocialPostId: post?.id, kind: "image" },
        kind: "image",
        origin: "posts",
        total: 1,
        workspaceId: fixture.workspaceId,
      })
      // A queued job: the picture is on its way, whatever happened to the enqueue.
      expect(await needsMedia()).toBe(false)

      await db
        .update(aiMediaJobModel)
        .set({ status: "failed" })
        .where(eq(aiMediaJobModel.id, job.id))
      // The drawing failed later: the seller has to choose a picture.
      expect(await needsMedia()).toBe(true)
    })
  },
)
