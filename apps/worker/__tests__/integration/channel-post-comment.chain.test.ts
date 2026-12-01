import { createHmac } from "node:crypto"
import { channelPostSyncService } from "@chatbotx.io/business"
import { db } from "@chatbotx.io/database/client"
import { channelPostSyncRepository } from "@chatbotx.io/database/repositories"
import { integration as threadsIntegration } from "@chatbotx.io/integration-threads"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { lowQueue } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"
import { outboundHttp } from "./support/outbound-http"
import {
  type CaseWorld,
  newThumbUrl,
  PNG_1X1,
  type PostChannelCase,
  postChannelCases,
  TIKTOK_COMMENT_AND_VIDEO_SCOPES,
  threadsReplyBody,
  tiktokListUrl,
  tiktokRefreshed,
  tiktokRefreshRefused,
  tiktokRefreshTokenUrl,
  tiktokRefreshTransient,
  tiktokTokenRejected,
} from "./support/post-channel-cases"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import { numericId, seedTiktokChannel, seedWorkspace } from "./support/seed"

/**
 * End to end, per post channel: a comment webhook through the REAL integration
 * handler -> the worker's `receiveComment` -> `channelPostService` -> the
 * channel's handlers -> repositories -> real Postgres, plus the low-queue job
 * functions (`refreshChannelPost` enrich, `refreshChannelPostMetrics`,
 * `syncChannelPosts`) called directly. Only OUTBOUND HTTP is faked (msw); the
 * fixtures and their documentation status are in `support/post-channel-cases.ts`.
 */

const THREADS_CONFIG = {
  clientId: "e2e-threads-app",
  clientSecret: "e2e-client-secret",
  redirectUrl: "https://example.test/callback",
  verifyToken: "e2e-verify-token",
  version: "v1.0",
}

const S3_HOST = new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host

const loadJobs = async () => {
  const { receiveComment } = await import(
    "../../src/integration/handlers/received-message"
  )
  const { refreshChannelPost } = await import(
    "../../src/channel-post-sync/refresh-channel-post"
  )
  const { refreshChannelPostMetrics } = await import(
    "../../src/channel-post-sync/refresh-channel-post-metrics"
  )
  const { syncChannelPosts } = await import(
    "../../src/channel-post-sync/sync-channel-posts"
  )
  const { runChannelPostRefresh } = await import(
    "@chatbotx.io/channel-registry/channel-post-refresh"
  )
  return {
    receiveComment,
    refreshChannelPost,
    refreshChannelPostMetrics,
    runChannelPostRefresh,
    syncChannelPosts,
  }
}

const buildWorld = async (
  channelCase: PostChannelCase,
  options: { authBroken?: boolean } = {},
): Promise<CaseWorld> => {
  const { workspace } = await seedWorkspace()
  const accountId = numericId()
  const seed =
    options.authBroken && channelCase.seedAuthBroken
      ? channelCase.seedAuthBroken
      : channelCase.seed
  const seeded = await seed(workspace.id, accountId)
  // What connecting the inbox does in the same transaction (case g proves it).
  await channelPostSyncRepository.ensureRows({
    inboxes: [{ channel: channelCase.channel, id: seeded.inboxId }],
    now: new Date(),
    workspaceId: workspace.id,
  })
  return {
    accountId,
    inboxId: seeded.inboxId,
    postId: channelCase.newPostId(accountId),
    thumbUrl: newThumbUrl(),
    workspaceId: workspace.id,
  }
}

const newComment = (channelCase: PostChannelCase, world: CaseWorld) => ({
  commentId: channelCase.newPostId(world.accountId),
  commenterId: `viewer${numericId()}`,
  text: "Great post!",
})

/** Thumbnail CDN, the S3 endpoint and the comment-side lookups every scenario shares. */
const armCommon = (
  channelCase: PostChannelCase,
  world: CaseWorld,
  comment: { commentId: string; commenterId: string },
) => {
  outboundHttp.on(
    "GET",
    world.thumbUrl,
    () =>
      new Response(PNG_1X1, {
        headers: {
          "content-length": String(PNG_1X1.length),
          "content-type": "image/png",
        },
      }),
  )
  channelCase.incidental(world, comment)
}

const armDetail = (
  channelCase: PostChannelCase,
  world: CaseWorld,
  responder: (request: Request) => Response | Promise<Response>,
) => outboundHttp.on("GET", channelCase.detailUrl(world), responder)

const postRows = (world: CaseWorld) =>
  db.query.channelPostModel.findMany({
    where: { externalPostId: world.postId, workspaceId: world.workspaceId },
  })

const postRow = async (world: CaseWorld) => (await postRows(world))[0]

/**
 * Under vitest `lowQueue` is the package's in-memory `fakeQueue` (no Redis), so
 * the jobs the production code enqueues are observed on `add`, exactly as it
 * calls it (name, payload, options). BullMQ's own jobId de-duplication is NOT
 * exercised by this suite.
 */
type QueuedLowJob = {
  data: { data: Record<string, unknown>; type: string }
  opts: { attempts?: number; delay?: number; jobId?: string }
}
const queuedLowJobs = (): QueuedLowJob[] =>
  addSpy.mock.calls.map(([, data, opts]) => ({ data, opts }) as QueuedLowJob)

const enrichJobs = (channelPostId: string) =>
  queuedLowJobs().filter(
    (job) =>
      job.data.type === "refreshChannelPost" &&
      job.data.data.channelPostId === channelPostId,
  )

const metricsJobsFor = (channelPostId: string) =>
  queuedLowJobs().filter(
    (job) =>
      job.data.type === "refreshChannelPostMetrics" &&
      (job.data.data.channelPostIds as string[]).includes(channelPostId),
  )

type AddSpy = MockInstance<
  (
    name: string,
    data: QueuedLowJob["data"],
    opts: QueuedLowJob["opts"],
  ) => Promise<string>
>
// Created per test: the preset's `restoreMocks` removes a spy after each one.
let addSpy: AddSpy

const receiveOnce = async (
  channelCase: PostChannelCase,
  world: CaseWorld,
  comment = newComment(channelCase, world),
) => {
  const { receiveComment } = await loadJobs()
  armCommon(channelCase, world, comment)
  const jobs = await channelCase.deliver(world, comment)
  expect(jobs).toHaveLength(1)
  const [job] = jobs
  if (!job) {
    throw new Error("the webhook queued no incomingComment job")
  }
  await receiveComment(job)
  return { comment, job }
}

const expectNoUnfakedRequests = () =>
  expect(outboundHttp.unexpected()).toEqual([])

const enrichData = (world: CaseWorld, channelPostId: string) => ({
  channelPostId,
  purpose: "enrich" as const,
  workspaceId: world.workspaceId,
})

describe.skipIf(!hasThrowawayDatabase())(
  "post channels: comment webhook to ChannelPost (faked outbound HTTP only)",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
    })
    afterAll(async () => {
      outboundHttp.stop()
      await closeDatabase()
    })
    beforeEach(() => {
      addSpy = vi.spyOn(lowQueue as any, "add").mockResolvedValue("") as AddSpy
      outboundHttp.reset()
      // Thumbnail re-host writes to the configured S3 endpoint: never the real one.
      outboundHttp.onHost(
        "PUT",
        S3_HOST,
        () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
      )
    })
    afterEach(() => {
      expectNoUnfakedRequests()
    })

    describe.each(postChannelCases)("$label", (channelCase) => {
      // a) happy path
      test("a) comment saves the post with caption, permalink and thumbnail, and tracks the commenter", async () => {
        const world = await buildWorld(channelCase)
        armDetail(channelCase, world, (request) =>
          channelCase.ok(world, request),
        )

        await receiveOnce(channelCase, world)

        const row = await postRow(world)
        const expected = channelCase.expectedDescription(world)
        expect(row).toBeDefined()
        expect(row?.channel).toBe(channelCase.channel)
        expect(row?.sourceAccountId).toBe(world.accountId)
        expect(row?.inboxId).toBe(world.inboxId)
        expect(row?.caption).toBe(expected.caption)
        expect(row?.permalink).toBe(expected.permalink)
        expect(row?.publishedAt).not.toBeNull()
        expect(row?.metadataFetchedAt).not.toBeNull()
        expect(row?.thumbnail).toMatch(
          new RegExp(
            `^public/space/${world.workspaceId}/channel-posts/${row?.id}/`,
          ),
        )
        expect(
          outboundHttp.callsTo("GET", channelCase.detailUrl(world)),
        ).toHaveLength(1)

        const tracked = await db.query.contactInboxPostModel.findMany({
          where: { postId: row?.id ?? "", workspaceId: world.workspaceId },
        })
        expect(tracked).toHaveLength(1)

        // Post card / {{post.*}} data comes from the same stored row.
        const { channelPostService } = await import("@chatbotx.io/business")
        expect(
          await channelPostService.findCommentVariableValues({
            channelPostId: row?.id ?? "",
            workspaceId: world.workspaceId,
          }),
        ).toMatchObject({
          permalink: expected.permalink,
          text: expected.caption,
        })

        // Described at once: no background description fill is needed.
        expect(enrichJobs(row?.id ?? "")).toHaveLength(0)
        expect(metricsJobsFor(row?.id ?? "")).toHaveLength(
          channelCase.hasMetricsBatch ? 1 : 0,
        )
      })

      // b) transient read failure, then the enrich job fills it
      describe.each(channelCase.transient)("b) $label", (failure) => {
        test("saves the post undescribed, queues one enrich job, and the job fills it once the API answers", async () => {
          const world = await buildWorld(channelCase)
          armDetail(channelCase, world, failure.respond)
          const { refreshChannelPost } = await loadJobs()

          await receiveOnce(channelCase, world)

          const row = await postRow(world)
          expect(row?.metadataFetchedAt).toBeNull()
          expect(row?.metadataAttemptedAt).not.toBeNull()
          expect(row?.caption).toBeNull()
          expect(row?.permalink).toBeNull()
          const [job, ...others] = enrichJobs(row?.id ?? "")
          expect(others).toHaveLength(0)
          expect(job?.data).toEqual({
            data: enrichData(world, row?.id ?? ""),
            type: "refreshChannelPost",
          })
          expect(job?.opts).toMatchObject({
            attempts: 4,
            delay: 120_000,
            jobId: `enrich-channel-post-${row?.id}`,
          })

          // Still failing: the job throws a plain Error so BullMQ retries it.
          const failure1 = await refreshChannelPost(
            enrichData(world, row?.id ?? ""),
          ).catch((err: unknown) => err)
          expect(failure1).toBeInstanceOf(Error)
          expect(failure1).not.toBeInstanceOf(UnrecoverableError)
          expect((await postRow(world))?.metadataFetchedAt).toBeNull()

          // The API recovers: the same job fills the description and the counts.
          armDetail(channelCase, world, (request) =>
            channelCase.ok(world, request),
          )
          await refreshChannelPost(enrichData(world, row?.id ?? ""))

          const filled = await postRow(world)
          const expected = channelCase.expectedDescription(world)
          expect(filled?.caption).toBe(expected.caption)
          expect(filled?.permalink).toBe(expected.permalink)
          expect(filled?.metadataFetchedAt).not.toBeNull()
          expect(filled?.thumbnail).not.toBeNull()
          expect(filled?.commentsCount).toBe(
            channelCase.countsAfterRead.comments,
          )
        })
      })

      // c) "does not exist / missing permission"
      describe.each(channelCase.unreadable)("c) $label", (failure) => {
        test("never removes the post and the enrich job retries instead of giving up", async () => {
          const world = await buildWorld(channelCase)
          armDetail(channelCase, world, failure.respond)
          const { refreshChannelPost } = await loadJobs()

          await receiveOnce(channelCase, world)

          const row = await postRow(world)
          expect(row?.metadataFetchedAt).toBeNull()
          expect(row?.permalink).toBe(channelCase.partialPermalink(world))
          expect(enrichJobs(row?.id ?? "")).toHaveLength(1)

          // The category the read surfaces (what the sync stores and the Posts
          // UI reads): never a permanent rejection, so the retry is right.
          const { resolvePostIntegration } = await import(
            "@chatbotx.io/channel-registry/channel-post-refresh"
          )
          const { ctx, integration } = await resolvePostIntegration({
            channel: channelCase.channel,
            inboxId: world.inboxId,
            workspaceId: world.workspaceId,
          })
          const error = await integration
            .runChannelHandler("post", "getPost", {
              ctx,
              data: { postId: world.postId },
            })
            .catch((err: unknown) => err)
          expect(error).toBeInstanceOf(ChannelError)
          expect((error as ChannelError).category).toBe(
            failure.category ?? ChannelErrorCategory.UNKNOWN,
          )

          const outcome = await refreshChannelPost(
            enrichData(world, row?.id ?? ""),
          ).catch((err: unknown) => err)
          expect(outcome).toBeInstanceOf(Error)
          expect(outcome).not.toBeInstanceOf(UnrecoverableError)
          const after = await postRow(world)
          expect(after?.removedAt).toBeNull()
          expect(after?.metadataFetchedAt).toBeNull()
        })
      })

      // d) authorization failure
      test("d) an auth failure ends the enrich job for good, fails the sync as auth_failed and asks the inbox to reconnect", async () => {
        const world = await buildWorld(channelCase, { authBroken: true })
        if (channelCase.auth.isNetwork) {
          armDetail(channelCase, world, channelCase.auth.failure.respond)
          for (const url of channelCase.listUrls(world)) {
            outboundHttp.on("GET", url, channelCase.auth.failure.respond)
          }
        }
        const { refreshChannelPost, syncChannelPosts } = await loadJobs()

        await receiveOnce(channelCase, world)
        const row = await postRow(world)
        expect(row?.metadataFetchedAt).toBeNull()
        expect(row?.permalink).toBe(channelCase.partialPermalink(world))

        await expect(
          refreshChannelPost(enrichData(world, row?.id ?? "")),
        ).rejects.toBeInstanceOf(UnrecoverableError)

        await channelPostSyncService.request({
          inboxIds: [world.inboxId],
          workspaceId: world.workspaceId,
        })
        await syncChannelPosts({
          inboxId: world.inboxId,
          workspaceId: world.workspaceId,
        })
        const sync = await db.query.channelPostSyncModel.findFirst({
          where: { inboxId: world.inboxId },
        })
        expect(sync?.status).toBe("failed")
        expect(sync?.lastErrorCategory).toBe("auth_failed")

        const { items } = await channelPostSyncService.listConnections({
          workspaceId: world.workspaceId,
        })
        const group = items.find((item) => item.channel === channelCase.channel)
        const listed = group?.inboxes.find(
          (inbox) => inbox.id === world.inboxId,
        )
        expect(listed?.state).toBe("needsReauthorization")
        // The reconnect target of the Connect tab: the integration row behind the inbox.
        expect(typeof listed?.integrationId).toBe("string")
      })

      // e) which counts the Posts UI shows as known
      test("e) metricsKnown is right before and after the counts are read", async () => {
        const world = await buildWorld(channelCase)
        armDetail(channelCase, world, (request) =>
          channelCase.ok(world, request),
        )
        channelCase.armMetrics?.(world)
        const { refreshChannelPostMetrics, runChannelPostRefresh } =
          await loadJobs()
        const { channelPostManagementService } = await import(
          "@chatbotx.io/business"
        )

        await receiveOnce(channelCase, world)
        const row = await postRow(world)
        const id = row?.id ?? ""
        const known = async () =>
          (
            await channelPostManagementService.get({
              id,
              workspaceId: world.workspaceId,
            })
          ).metricsKnown

        expect(await known()).toEqual(channelCase.countsKnownBeforeRead)

        if (channelCase.hasMetricsBatch) {
          await refreshChannelPostMetrics({
            channelPostIds: [id],
            inboxId: world.inboxId,
            workspaceId: world.workspaceId,
          })
        } else {
          expect(
            await runChannelPostRefresh({
              channelPostId: id,
              workspaceId: world.workspaceId,
            }),
          ).toBe("refreshed")
        }

        expect(await known()).toEqual(channelCase.countsKnownAfterRead)
        const after = await postRow(world)
        expect({
          comments: after?.commentsCount,
          reactions: after?.reactionsCount,
          shares: after?.sharesCount,
        }).toEqual(channelCase.countsAfterRead)
      })

      // f) duplicate delivery
      test("f) the same comment delivered twice at once makes one post, one comment and one fetch", async () => {
        const world = await buildWorld(channelCase)
        armDetail(channelCase, world, (request) =>
          channelCase.ok(world, request),
        )
        const { receiveComment } = await loadJobs()
        const comment = newComment(channelCase, world)
        armCommon(channelCase, world, comment)
        const [job] = await channelCase.deliver(world, comment)
        if (!job) {
          throw new Error("no job")
        }

        const results = await Promise.allSettled([
          receiveComment(job),
          receiveComment(job),
        ])

        expect(results.map((result) => result.status)).toEqual([
          "fulfilled",
          "fulfilled",
        ])
        expect(await postRows(world)).toHaveLength(1)
        expect(
          await db.query.messageModel.findMany({
            where: {
              sourceId: comment.commentId,
              workspaceId: world.workspaceId,
            },
          }),
        ).toHaveLength(1)
        expect(
          outboundHttp.callsTo("GET", channelCase.detailUrl(world)),
        ).toHaveLength(1)
      })

      test("f) a duplicate delivery while the post cannot be read queues ONE enrich job and reads once", async () => {
        const world = await buildWorld(channelCase)
        const failure = channelCase.unreadable[0]
        if (!failure) {
          throw new Error("no unreadable failure")
        }
        armDetail(channelCase, world, failure.respond)
        const { receiveComment } = await loadJobs()
        const comment = newComment(channelCase, world)
        armCommon(channelCase, world, comment)
        const [job] = await channelCase.deliver(world, comment)
        if (!job) {
          throw new Error("no job")
        }

        await Promise.all([receiveComment(job), receiveComment(job)])

        const rows = await postRows(world)
        expect(rows).toHaveLength(1)
        const id = rows[0]?.id ?? ""
        const enrich = enrichJobs(id)
        expect(enrich).toHaveLength(1)
        expect(enrich[0]?.opts.jobId).toBe(`enrich-channel-post-${id}`)
        expect(
          outboundHttp.callsTo("GET", channelCase.detailUrl(world)),
        ).toHaveLength(1)
      })

      // h) the channel answers about another post
      test("h) an answer about another post describes nothing: the post stays undescribed, no other post is created, and the enrich job retries", async () => {
        const world = await buildWorld(channelCase)
        const otherId = channelCase.newPostId(world.accountId)
        const transient = channelCase.transient[0]
        if (!transient) {
          throw new Error("no transient failure")
        }
        // The comment saves the post undescribed (the read failed), then the
        // channel answers the enrich job's read with another post.
        armDetail(channelCase, world, transient.respond)
        const { refreshChannelPost } = await loadJobs()

        await receiveOnce(channelCase, world)
        armDetail(channelCase, world, async (request) => {
          const answer = channelCase.ok(world, request)
          const text = await answer.text()
          return new Response(text.replaceAll(world.postId, otherId), {
            headers: answer.headers,
            status: answer.status,
          })
        })

        const row = await postRow(world)
        expect(row?.metadataFetchedAt).toBeNull()
        const outcome = await refreshChannelPost(
          enrichData(world, row?.id ?? ""),
        ).catch((err: unknown) => err)
        expect(outcome).toBeInstanceOf(Error)
        expect(outcome).not.toBeInstanceOf(UnrecoverableError)
        expect((await postRow(world))?.metadataFetchedAt).toBeNull()
        expect(
          await db.query.channelPostModel.findMany({
            where: { externalPostId: otherId, workspaceId: world.workspaceId },
          }),
        ).toHaveLength(0)
      })

      // g) connect
      test("g) connecting a new inbox creates its ChannelPostSync row in the same transaction", async () => {
        const { inboxService } = await import("@chatbotx.io/business")
        const { owner, workspace } = await seedWorkspace()
        const data = {
          channel: channelCase.channel,
          name: "Connected inbox",
          sourceId: numericId(),
          workspaceId: workspace.id,
        }
        const rollback = new Error("rollback on purpose")

        // Same transaction: rolling it back leaves neither the inbox nor its sync row.
        await expect(
          db.transaction(async (tx) => {
            await inboxService.create({
              data,
              ownerId: owner.id,
              skipQuota: true,
              tx,
            })
            throw rollback
          }),
        ).rejects.toBe(rollback)
        expect(
          await db.query.inboxModel.findMany({
            where: { workspaceId: workspace.id },
          }),
        ).toHaveLength(0)

        const { inbox, wasCreated } = await inboxService.create({
          data,
          ownerId: owner.id,
          skipQuota: true,
        })
        expect(wasCreated).toBe(true)
        const sync = await db.query.channelPostSyncModel.findFirst({
          where: { inboxId: inbox.id },
        })
        expect(sync).toMatchObject({
          channel: channelCase.channel,
          status: "idle",
          workspaceId: workspace.id,
        })
      })
    })

    // The SDK refreshes the token and retries once on a rejected token, so the
    // handler's error must NOT be a ChannelError (it would skip the refresh); once
    // the refresh was tried the sync must still say "reconnect".
    describe("tiktok: access token rejected", () => {
      const syncAndRead = async (workspaceId: string, inboxId: string) => {
        const { syncChannelPosts } = await loadJobs()
        await channelPostSyncService.request({
          inboxIds: [inboxId],
          workspaceId,
        })
        await syncChannelPosts({ inboxId, workspaceId })
        const sync = await db.query.channelPostSyncModel.findFirst({
          where: { inboxId },
        })
        const { items } = await channelPostSyncService.listConnections({
          workspaceId,
        })
        const state = items
          .find((item) => item.channel === "tiktok")
          ?.inboxes.find((inbox) => inbox.id === inboxId)?.state
        return { state, sync }
      }

      test("refresh works but the token is rejected again: the read is retried once, then the sync fails as auth_failed and the inbox needs reauthorization", async () => {
        const { workspace } = await seedWorkspace()
        const openId = numericId()
        const seeded = await seedTiktokChannel(
          workspace.id,
          openId,
          TIKTOK_COMMENT_AND_VIDEO_SCOPES,
          { refreshToken: "refresh-1" },
        )
        await channelPostSyncRepository.ensureRows({
          inboxes: [{ channel: "tiktok", id: seeded.inboxId }],
          now: new Date(),
          workspaceId: workspace.id,
        })
        outboundHttp.on("GET", tiktokListUrl, tiktokTokenRejected)
        outboundHttp.on("POST", tiktokRefreshTokenUrl, tiktokRefreshed)

        const { state, sync } = await syncAndRead(workspace.id, seeded.inboxId)

        expect(
          outboundHttp.callsTo("POST", tiktokRefreshTokenUrl),
        ).toHaveLength(1)
        expect(outboundHttp.callsTo("GET", tiktokListUrl)).toHaveLength(2)
        expect(sync?.status).toBe("failed")
        expect(sync?.lastErrorCategory).toBe("auth_failed")
        expect(state).toBe("needsReauthorization")
      })

      const seedRefreshRefused = async () => {
        const { workspace } = await seedWorkspace()
        const openId = numericId()
        const seeded = await seedTiktokChannel(
          workspace.id,
          openId,
          TIKTOK_COMMENT_AND_VIDEO_SCOPES,
          { refreshToken: "refresh-1" },
        )
        await channelPostSyncRepository.ensureRows({
          inboxes: [{ channel: "tiktok", id: seeded.inboxId }],
          now: new Date(),
          workspaceId: workspace.id,
        })
        outboundHttp.on("GET", tiktokListUrl, tiktokTokenRejected)
        outboundHttp.on("POST", tiktokRefreshTokenUrl, tiktokRefreshRefused)
        return { openId, seeded, workspace }
      }

      // The refresh fails with a TiktokAPIException (not an AuthException) that
      // the connection reads as revoked: the SDK's terminal verdict must win.
      test("the refresh token is refused for good: the sync fails as auth_failed and the SDK takes the inbox offline", async () => {
        const { seeded, workspace } = await seedRefreshRefused()

        const { state, sync } = await syncAndRead(workspace.id, seeded.inboxId)

        expect(sync?.status).toBe("failed")
        expect(sync?.lastErrorCategory).toBe("auth_failed")
        // A terminal refresh failure marks the integration offline (SDK
        // `markOffline`), which the Connect tab shows as disconnected.
        expect(state).toBe("disconnected")
      })

      test("the refresh token is refused for good: the enrich job ends for good", async () => {
        const { openId, seeded, workspace } = await seedRefreshRefused()
        const tiktokCase = postChannelCases.find(
          (candidate) => candidate.channel === "tiktok",
        )
        if (!tiktokCase) {
          throw new Error("no tiktok case")
        }
        const world: CaseWorld = {
          accountId: openId,
          inboxId: seeded.inboxId,
          postId: tiktokCase.newPostId(openId),
          thumbUrl: newThumbUrl(),
          workspaceId: workspace.id,
        }
        const { refreshChannelPost } = await loadJobs()

        await receiveOnce(tiktokCase, world)
        const row = await postRow(world)
        expect(row?.metadataFetchedAt).toBeNull()

        await expect(
          refreshChannelPost(enrichData(world, row?.id ?? "")),
        ).rejects.toBeInstanceOf(UnrecoverableError)
      })

      // A refresh answer the connection does NOT read as revoked (Business API
      // code 50000, "System error"): after the SDK exhausts its retries nothing
      // says "reconnect".
      test("the refresh fails transiently: the inbox stays online, the sync stays retryable and the enrich job throws an ordinary Error", async () => {
        const { openId, seeded, workspace } = await seedRefreshRefused()
        outboundHttp.on("POST", tiktokRefreshTokenUrl, tiktokRefreshTransient)
        const tiktokCase = postChannelCases.find(
          (candidate) => candidate.channel === "tiktok",
        )
        if (!tiktokCase) {
          throw new Error("no tiktok case")
        }
        const world: CaseWorld = {
          accountId: openId,
          inboxId: seeded.inboxId,
          postId: tiktokCase.newPostId(openId),
          thumbUrl: newThumbUrl(),
          workspaceId: workspace.id,
        }
        const { refreshChannelPost } = await loadJobs()

        await receiveOnce(tiktokCase, world)
        const row = await postRow(world)
        const outcome = await refreshChannelPost(
          enrichData(world, row?.id ?? ""),
        ).catch((err: unknown) => err)
        expect(outcome).toBeInstanceOf(Error)
        expect(outcome).not.toBeInstanceOf(UnrecoverableError)

        const { state, sync } = await syncAndRead(workspace.id, seeded.inboxId)

        expect(sync?.status).not.toBe("failed")
        expect(sync?.lastErrorCategory).not.toBe("auth_failed")
        expect(state).toBe("connected")
        const inbox = await db.query.inboxModel.findFirst({
          where: { id: seeded.inboxId },
        })
        expect(inbox?.status).toBe("connected")
      })
    })

    test("a channel without a post list gets no ChannelPostSync row on connect", async () => {
      const { inboxService } = await import("@chatbotx.io/business")
      const { owner, workspace } = await seedWorkspace()
      const { inbox } = await inboxService.create({
        data: {
          channel: "whatsapp",
          name: "WA",
          sourceId: numericId(),
          workspaceId: workspace.id,
        },
        ownerId: owner.id,
        skipQuota: true,
      })
      expect(
        await db.query.channelPostSyncModel.findMany({
          where: { inboxId: inbox.id },
        }),
      ).toHaveLength(0)
    })

    // The wire form of `values` is an array in production traffic and an object in
    // the docs: both must reach the worker.
    test("threads: `values` sent as an array (production wire form) is accepted too", async () => {
      const channelCase = postChannelCases.find(
        (candidate) => candidate.channel === "threads",
      )
      if (!channelCase) {
        throw new Error("no threads case")
      }
      const world = await buildWorld(channelCase)
      const body = threadsReplyBody(
        world,
        newComment(channelCase, world),
        "array",
      )
      const queued: unknown[] = []
      await threadsIntegration.handleRequest({
        config: THREADS_CONFIG,
        queue: { add: (_name: string, job: unknown) => queued.push(job) },
        req: new Request(
          "https://example.test/api/integrations/threads/webhook",
          {
            body,
            headers: {
              "x-hub-signature-256": `sha256=${createHmac("sha256", THREADS_CONFIG.clientSecret).update(body).digest("hex")}`,
            },
            method: "POST",
          },
        ),
      } as never)
      expect(queued).toHaveLength(1)
    })
  },
)
