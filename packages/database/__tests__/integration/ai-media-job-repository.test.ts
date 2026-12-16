// @vitest-environment node

/**
 * AI media jobs against a real database: the claim and its fence, a canceled
 * job that nothing overwrites, `cancel` racing `finish`, and the sweeper's
 * conditional writes (two sweepers never act on one row twice).
 *
 * Runs only against an explicitly configured local database after the approved
 * migrations were applied (`add_ai_media_job`):
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  AI_MEDIA_JOB_LEASE_MS,
  AI_MEDIA_JOB_QUEUED_GRACE_MS,
  AI_MEDIA_JOB_RESULT_UNKNOWN,
} from "../../src/partials/ai-media-job"
import { relations } from "../../src/relations"
import { aiMediaJobRepository as repository } from "../../src/repositories/ai-media-job"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("AiMediaJob", () => {
  let client: Client
  // A second connection: queries on one `pg.Client` queue, so races need two.
  let secondClient: Client
  let userId: string
  let workspaceId: string
  let otherWorkspaceId: string
  const database = (connection: Client = client) =>
    drizzle({ client: connection, relations, schema })
  const create = (kind: "image" | "video" = "video") =>
    repository.create(
      {
        workspaceId,
        createdBy: userId,
        origin: "posts",
        kind,
        input: { prompt: "x" },
        total: 3,
      },
      database(),
    )
  const read = async (id: string) =>
    (
      await client.query(
        `SELECT "status", "attempt", "leaseExpiresAt", "errorCode", "resultFileIds", "providerTaskId", "progress" FROM "AiMediaJob" WHERE id = $1`,
        [id],
      )
    ).rows[0]
  // Makes a row overdue without waiting for its lease.
  const expireLease = (id: string) =>
    client.query(
      `UPDATE "AiMediaJob" SET "leaseExpiresAt" = now() - interval '1 minute' WHERE id = $1`,
      [id],
    )

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    secondClient = new Client({ connectionString: databaseUrl as string })
    await secondClient.connect()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await database()
      .insert(schema.userModel)
      .values({ email: `amj-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const workspaces = await database()
      .insert(schema.workspaceModel)
      .values([
        { name: `amj-${suffix}`, ownerId: user.id },
        { name: `amj-other-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    userId = user.id
    workspaceId = workspaces[0].id
    otherWorkspaceId = workspaces[1].id
  })

  afterAll(async () => {
    await client.query(`DELETE FROM "Workspace" WHERE "ownerId" = $1`, [userId])
    await client.query(`DELETE FROM "User" WHERE id = $1`, [userId])
    await client.end()
    await secondClient.end()
  })

  test("a new row is queued, never claimed, and due for the sweeper after the grace period", async () => {
    const before = Date.now()

    const job = await create()

    expect(job.status).toBe("queued")
    expect(job.attempt).toBe(0)
    expect(job.progress).toEqual({ done: 0, total: 3 })
    expect(job.resultFileIds).toEqual([])
    const lease = job.leaseExpiresAt?.getTime() ?? 0
    expect(lease).toBeGreaterThanOrEqual(before + AI_MEDIA_JOB_QUEUED_GRACE_MS)
  })

  test("findById is scoped to the workspace", async () => {
    const job = await create()

    expect(
      await repository.findById({ id: job.id, workspaceId }, database()),
    ).not.toBeNull()
    expect(
      await repository.findById(
        { id: job.id, workspaceId: otherWorkspaceId },
        database(),
      ),
    ).toBeNull()
  })

  test("claim succeeds once, and only inside the workspace", async () => {
    const job = await create()

    expect(
      await repository.claim(
        { id: job.id, workspaceId: otherWorkspaceId },
        database(),
      ),
    ).toBeNull()
    const [first, second] = await Promise.all([
      repository.claim({ id: job.id, workspaceId }, database()),
      repository.claim({ id: job.id, workspaceId }, database(secondClient)),
    ])

    expect([first, second].filter(Boolean)).toEqual([{ attempt: 1 }])
    const row = await read(job.id)
    expect(row.status).toBe("running")
    const lease = new Date(row.leaseExpiresAt).getTime()
    expect(lease).toBeGreaterThan(Date.now() + AI_MEDIA_JOB_LEASE_MS - 5000)
  })

  test("a job that waited longer than any worker may take is not claimed: its replacement may run", async () => {
    const job = await create()
    await client.query(
      `UPDATE "AiMediaJob" SET "queuedAt" = now() - interval '16 minutes' WHERE id = $1`,
      [job.id],
    )

    expect(
      await repository.claim({ id: job.id, workspaceId }, database()),
    ).toBeNull()
    expect((await read(job.id)).status).toBe("queued")
  })

  test("a finish from a claim that is no longer the latest writes nothing", async () => {
    const job = await create()
    await repository.claim({ id: job.id, workspaceId }, database())
    await expireLease(job.id)
    // The sweeper gives it back and a second worker claims it.
    expect(
      await repository.requeueStale(
        { id: job.id, now: new Date(), attempt: 1, status: "running" },
        database(),
      ),
    ).toBe(true)
    expect(
      await repository.claim({ id: job.id, workspaceId }, database()),
    ).toEqual({ attempt: 2 })

    const oldWorkerFinished = await repository.finish(
      { id: job.id, attempt: 1, resultFileIds: ["old"] },
      database(),
    )
    const oldWorkerProgress = await repository.setProgress(
      { id: job.id, attempt: 1, progress: { done: 2, total: 3 } },
      database(),
    )

    expect(oldWorkerFinished).toBe(false)
    expect(oldWorkerProgress).toBe(false)
    expect((await read(job.id)).resultFileIds).toEqual([])
    expect(
      await repository.finish(
        { id: job.id, attempt: 2, resultFileIds: ["new"] },
        database(),
      ),
    ).toBe(true)
  })

  test("progress renews the lease and keeps the files and the provider task so far", async () => {
    const job = await create()
    const claim = await repository.claim(
      { id: job.id, workspaceId },
      database(),
    )
    await expireLease(job.id)

    const written = await repository.setProgress(
      {
        id: job.id,
        attempt: claim?.attempt ?? 0,
        progress: { done: 1, total: 3 },
        resultFileIds: ["f1"],
        providerTaskId: "task-1",
      },
      database(),
    )

    expect(written).toBe(true)
    const row = await read(job.id)
    expect(row.progress).toEqual({ done: 1, total: 3 })
    expect(row.resultFileIds).toEqual(["f1"])
    expect(row.providerTaskId).toBe("task-1")
    expect(new Date(row.leaseExpiresAt).getTime()).toBeGreaterThan(Date.now())
    // A later report without them leaves them alone.
    await repository.setProgress(
      { id: job.id, attempt: 1, progress: { done: 2, total: 3 } },
      database(),
    )
    const after = await read(job.id)
    expect(after.resultFileIds).toEqual(["f1"])
    expect(after.providerTaskId).toBe("task-1")
  })

  test("a canceled job is not overwritten by finish, fail or progress", async () => {
    const job = await create()
    const claim = await repository.claim(
      { id: job.id, workspaceId },
      database(),
    )
    const attempt = claim?.attempt ?? 0

    const canceled = await repository.cancel(
      { id: job.id, workspaceId },
      database(),
    )
    const finished = await repository.finish(
      { id: job.id, attempt, resultFileIds: ["f"] },
      database(),
    )
    const failed = await repository.fail(
      { id: job.id, attempt, errorCode: "x" },
      database(),
    )
    const progressed = await repository.setProgress(
      { id: job.id, attempt, progress: { done: 1, total: 3 } },
      database(),
    )

    expect(canceled?.canceled).toBe(true)
    expect([finished, failed, progressed]).toEqual([false, false, false])
    const row = await read(job.id)
    expect(row.status).toBe("canceled")
    expect(row.resultFileIds).toEqual([])
  })

  test("cancel on a job that is ready changes nothing and returns it as ready", async () => {
    const job = await create()
    const claim = await repository.claim(
      { id: job.id, workspaceId },
      database(),
    )
    await repository.finish(
      { id: job.id, attempt: claim?.attempt ?? 0, resultFileIds: ["f"] },
      database(),
    )

    const result = await repository.cancel(
      { id: job.id, workspaceId },
      database(),
    )

    expect(result?.canceled).toBe(false)
    expect(result?.job.status).toBe("ready")
    expect(result?.job.resultFileIds).toEqual(["f"])
    expect(
      await repository.cancel(
        { id: job.id, workspaceId: otherWorkspaceId },
        database(),
      ),
    ).toBeNull()
  })

  test("cancel racing finish: exactly one wins", async () => {
    for (let round = 0; round < 10; round += 1) {
      const job = await create()
      const claim = await repository.claim(
        { id: job.id, workspaceId },
        database(),
      )

      const [finished, canceled] = await Promise.all([
        repository.finish(
          { id: job.id, attempt: claim?.attempt ?? 0, resultFileIds: ["f"] },
          database(),
        ),
        repository.cancel({ id: job.id, workspaceId }, database(secondClient)),
      ])

      expect(finished).toBe(!canceled?.canceled)
      expect((await read(job.id)).status).toBe(finished ? "ready" : "canceled")
      expect(canceled?.job.status).toBe(finished ? "ready" : "canceled")
    }
  })

  test("findStale returns overdue queued and running rows, oldest lease first, bounded", async () => {
    const running = await create()
    await repository.claim({ id: running.id, workspaceId }, database())
    const queued = await create()
    const fresh = await create()
    await client.query(
      `UPDATE "AiMediaJob" SET "leaseExpiresAt" = now() - interval '3 minute' WHERE id = $1`,
      [queued.id],
    )
    await client.query(
      `UPDATE "AiMediaJob" SET "leaseExpiresAt" = now() - interval '2 minute' WHERE id = $1`,
      [running.id],
    )

    const stale = await repository.findStale(
      { now: new Date(), limit: 1000 },
      database(),
    )
    const ours = stale.filter((job) =>
      [running.id, queued.id, fresh.id].includes(job.id),
    )
    const bounded = await repository.findStale(
      { now: new Date(), limit: 1 },
      database(),
    )

    expect(ours.map((job) => job.id)).toEqual([queued.id, running.id])
    // The sweeper reads `input.importedFileIds` from it to delete what the call imported.
    expect(ours[0]?.input).toEqual({ prompt: "x" })
    expect(bounded).toHaveLength(1)
  })

  test("two sweepers requeue one overdue row once, and a renewed lease is left alone", async () => {
    const job = await create()
    await repository.claim({ id: job.id, workspaceId }, database())
    await expireLease(job.id)
    const fence = {
      id: job.id,
      now: new Date(),
      attempt: 1,
      status: "running" as const,
    }

    const [first, second] = await Promise.all([
      repository.requeueStale(fence, database()),
      repository.requeueStale(fence, database(secondClient)),
    ])

    expect([first, second].filter(Boolean)).toHaveLength(1)
    expect((await read(job.id)).status).toBe("queued")

    const alive = await create()
    await repository.claim({ id: alive.id, workspaceId }, database())
    expect(
      await repository.requeueStale(
        { id: alive.id, now: new Date(), attempt: 1, status: "running" },
        database(),
      ),
    ).toBe(false)
    expect((await read(alive.id)).status).toBe("running")
  })

  test("failStale writes the code only while the row is still overdue and unchanged", async () => {
    const job = await create()
    await repository.claim({ id: job.id, workspaceId }, database())
    await expireLease(job.id)

    const wrongAttempt = await repository.failStale(
      {
        id: job.id,
        now: new Date(),
        attempt: 9,
        status: "running",
        errorCode: "resultUnknown",
      },
      database(),
    )
    const failed = await repository.failStale(
      {
        id: job.id,
        now: new Date(),
        attempt: 1,
        status: "running",
        errorCode: "resultUnknown",
      },
      database(),
    )

    expect([wrongAttempt, failed]).toEqual([false, true])
    const row = await read(job.id)
    expect(row.status).toBe("failed")
    expect(row.errorCode).toBe("resultUnknown")
    expect(row.leaseExpiresAt).toBeNull()
  })

  test("queuedAt moves when a lost run re-enters the queue, not when a queued row is only enqueued again", async () => {
    const job = await create()
    await client.query(
      `UPDATE "AiMediaJob" SET "queuedAt" = now() - interval '10 minute', "leaseExpiresAt" = now() - interval '1 minute' WHERE id = $1`,
      [job.id],
    )
    const queuedAtOf = async () =>
      new Date(
        (
          await client.query(
            `SELECT "queuedAt" FROM "AiMediaJob" WHERE id = $1`,
            [job.id],
          )
        ).rows[0].queuedAt,
      ).getTime()
    const original = await queuedAtOf()

    await repository.requeueStale(
      { id: job.id, now: new Date(), attempt: 0, status: "queued" },
      database(),
    )
    expect(await queuedAtOf()).toBe(original)

    await repository.claim({ id: job.id, workspaceId }, database())
    await expireLease(job.id)
    const now = new Date()
    await repository.requeueStale(
      { id: job.id, now, attempt: 1, status: "running" },
      database(),
    )
    expect(await queuedAtOf()).toBe(now.getTime())
  })

  describe("createWithinLimit", () => {
    // A workspace of its own: the other tests leave queued rows behind.
    const freshWorkspace = async () => {
      const [row] = await database()
        .insert(schema.workspaceModel)
        .values({
          name: `amj-limit-${Date.now()}-${Math.random()}`,
          ownerId: userId,
        })
        .returning({ id: schema.workspaceModel.id })
      return row.id
    }
    const input = (
      workspace: string,
      overrides: {
        kind?: "image" | "video"
        maxActive?: number
        key?: string
        body?: Record<string, unknown>
      } = {},
    ) => ({
      workspaceId: workspace,
      createdBy: userId,
      origin: "posts",
      kind: overrides.kind ?? ("video" as const),
      input: overrides.body ?? { voice: false },
      total: 3,
      maxActive: overrides.maxActive ?? 1,
      // Every call is its own call unless a test repeats the key.
      idempotencyKey: overrides.key ?? `k-${Math.random()}`,
    })

    test("two simultaneous creates of a one-at-a-time kind: exactly one is accepted", async () => {
      const workspace = await freshWorkspace()

      const results = await Promise.all([
        repository.createWithinLimit(input(workspace), database(client)),
        repository.createWithinLimit(input(workspace), database(secondClient)),
      ])

      expect(results.map((result) => result.outcome).sort()).toEqual([
        "created",
        "limitReached",
      ])
    })

    test("rows created before the day started and jobs of other kinds do not count against the daily limit", async () => {
      const workspace = await freshWorkspace()
      const since = new Date(Date.now() - 60 * 60_000)
      const aiVideo = (key: string) => ({
        ...input(workspace, { key, maxActive: 100 }),
        dailyLimit: { max: 2, since },
        kind: "aiVideo" as const,
      })
      await repository.createWithinLimit(aiVideo("old"), database())
      await client.query(
        `UPDATE "AiMediaJob" SET "createdAt" = now() - interval '3 hours', "status" = 'ready' WHERE "workspaceId" = $1`,
        [workspace],
      )
      await repository.createWithinLimit(
        input(workspace, { kind: "image", maxActive: 3 }),
        database(),
      )

      const outcomes = [
        await repository.createWithinLimit(aiVideo("a"), database()),
        await repository.createWithinLimit(aiVideo("b"), database()),
        await repository.createWithinLimit(aiVideo("c"), database()),
      ].map((result) => result.outcome)

      expect(outcomes).toEqual(["created", "created", "dailyLimitReached"])
    })

    test("an AI video that failed before the provider took it (no task id) uses up no daily slot; one the provider took does", async () => {
      const workspace = await freshWorkspace()
      const since = new Date(Date.now() - 60 * 60_000)
      const aiVideo = (key: string) => ({
        ...input(workspace, { key, maxActive: 100 }),
        dailyLimit: { max: 1, since },
        kind: "aiVideo" as const,
      })
      const refused = await repository.createWithinLimit(
        aiVideo("refused"),
        database(),
      )
      if (refused.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'failed', "leaseExpiresAt" = NULL WHERE id = $1`,
        [refused.job.id],
      )

      const second = await repository.createWithinLimit(
        aiVideo("second"),
        database(),
      )
      if (second.outcome !== "created") {
        throw new Error("a refused submit must not use up the day")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'failed', "providerTaskId" = 'task-1', "leaseExpiresAt" = NULL WHERE id = $1`,
        [second.job.id],
      )
      const third = await repository.createWithinLimit(
        aiVideo("third"),
        database(),
      )

      expect(third.outcome).toBe("dailyLimitReached")
    })

    test("an AI video that failed with resultUnknown (no task id, the provider may have charged it) still uses up its daily slot", async () => {
      const workspace = await freshWorkspace()
      const since = new Date(Date.now() - 60 * 60_000)
      const aiVideo = (key: string) => ({
        ...input(workspace, { key, maxActive: 100 }),
        dailyLimit: { max: 1, since },
        kind: "aiVideo" as const,
      })
      const lost = await repository.createWithinLimit(
        aiVideo("lost"),
        database(),
      )
      if (lost.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'failed', "errorCode" = $2, "leaseExpiresAt" = NULL WHERE id = $1`,
        [lost.job.id, AI_MEDIA_JOB_RESULT_UNKNOWN],
      )

      const second = await repository.createWithinLimit(
        aiVideo("second"),
        database(),
      )

      expect(second.outcome).toBe("dailyLimitReached")
    })

    test("a lease pushed past the wait before the next poll keeps the AI video counted as active, and a plain renewal never shortens it", async () => {
      const workspace = await freshWorkspace()
      const aiVideo = (key: string) => ({
        ...input(workspace, { key, maxActive: 1 }),
        kind: "aiVideo" as const,
      })
      const first = await repository.createWithinLimit(
        aiVideo("lease-1"),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("expected the first AI video to be created")
      }
      const id = first.job.id
      const claim = await repository.claim({ id, workspaceId: workspace })
      await expireLease(id)
      const attempt = claim?.attempt ?? 0

      // The poll is 60 s away and the queue is busy: the lease covers it.
      const until = new Date(Date.now() + 3 * 60_000)
      expect(await repository.renewLease({ attempt, id, until })).toBe(true)
      const leaseOf = async () =>
        new Date(
          (
            await client.query(
              `SELECT "leaseExpiresAt" FROM "AiMediaJob" WHERE id = $1`,
              [id],
            )
          ).rows[0].leaseExpiresAt,
        ).getTime()
      expect(await leaseOf()).toBeGreaterThanOrEqual(until.getTime() - 1000)

      // A second paid video is still refused while the first waits.
      const second = await repository.createWithinLimit(
        aiVideo("lease-2"),
        database(),
      )
      expect(second.outcome).toBe("limitReached")

      // A heartbeat (a plain renewal) fires after: the lease is not shortened.
      expect(await repository.renewLease({ attempt, id })).toBe(true)
      expect(await leaseOf()).toBeGreaterThanOrEqual(until.getTime() - 1000)

      // The job is claimed a second time: a renewal from the first claim
      // (a late poll of the old chain) writes nothing.
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'queued' WHERE id = $1`,
        [id],
      )
      const reclaimed = await repository.claim({ id, workspaceId: workspace })
      expect(reclaimed?.attempt).toBe(attempt + 1)
      const leaseBefore = await leaseOf()
      const farFuture = new Date(Date.now() + 60 * 60_000)
      expect(
        await repository.renewLease({ attempt, id, until: farFuture }),
      ).toBe(false)
      expect(await leaseOf()).toBe(leaseBefore)
      expect(await repository.renewLease({ attempt: attempt + 1, id })).toBe(
        true,
      )
    })

    test("at exactly 9 of 10 two simultaneous AI videos: one created, one dailyLimitReached", async () => {
      const workspace = await freshWorkspace()
      const since = new Date(Date.now() - 60 * 60_000)
      const aiVideo = (key: string) => ({
        ...input(workspace, { key, maxActive: 100 }),
        dailyLimit: { max: 10, since },
        kind: "aiVideo" as const,
      })
      for (let index = 0; index < 9; index++) {
        await repository.createWithinLimit(aiVideo(`seed-${index}`), database())
      }

      const results = await Promise.all([
        repository.createWithinLimit(aiVideo("race-1"), database(client)),
        repository.createWithinLimit(aiVideo("race-2"), database(secondClient)),
      ])

      expect(results.map((result) => result.outcome).sort()).toEqual([
        "created",
        "dailyLimitReached",
      ])
    })

    test("a limit of three accepts three and refuses the fourth; kinds are counted apart", async () => {
      const workspace = await freshWorkspace()
      const image = () =>
        repository.createWithinLimit(
          input(workspace, { kind: "image", maxActive: 3 }),
          database(),
        )

      const outcomes = [
        await image(),
        await image(),
        await image(),
        await image(),
      ]

      expect(outcomes.map((result) => result.outcome)).toEqual([
        "created",
        "created",
        "created",
        "limitReached",
      ])
      expect(
        (await repository.createWithinLimit(input(workspace), database()))
          .outcome,
      ).toBe("created")
    })

    test("a finished, canceled or abandoned job does not count", async () => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      // Abandoned: queued for longer than the maximum wait.
      await client.query(
        `UPDATE "AiMediaJob" SET "queuedAt" = now() - interval '20 minute' WHERE id = $1`,
        [first.job.id],
      )
      expect(
        (await repository.createWithinLimit(input(workspace), database()))
          .outcome,
      ).toBe("created")
    })

    test("the same key and request returns the job made; a different request is a reused key", async () => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k1", body: { voice: true, scenes: [1, 2] } }),
        database(),
      )
      // Same request with the keys in another order, and a limit that is full.
      const replay = await repository.createWithinLimit(
        input(workspace, { key: "k1", body: { scenes: [1, 2], voice: true } }),
        database(),
      )
      const reused = await repository.createWithinLimit(
        input(workspace, { key: "k1", body: { voice: false } }),
        database(),
      )

      expect(first.outcome).toBe("created")
      expect(replay.outcome).toBe("replayed")
      expect(
        "job" in replay && "job" in first && replay.job.id === first.job.id,
      ).toBe(true)
      expect(reused.outcome).toBe("keyReused")
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM "AiMediaJob" WHERE "workspaceId" = $1`,
        [workspace],
      )
      expect(rows[0].n).toBe(1)
    })

    test.each([
      ["canceled", `"status" = 'canceled', "leaseExpiresAt" = NULL`],
      ["failed", `"status" = 'failed', "leaseExpiresAt" = NULL`],
      ["abandoned", `"queuedAt" = now() - interval '20 minute'`],
    ])("a %s job is not replayed: the same call makes a new job", async (_label, set) => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k3" }),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(`UPDATE "AiMediaJob" SET ${set} WHERE id = $1`, [
        first.job.id,
      ])

      // A different request on the same key is not "reused" either.
      const again = await repository.createWithinLimit(
        input(workspace, { key: "k3", body: { voice: true } }),
        database(),
      )

      expect(again.outcome).toBe("created")
      expect("job" in again && again.job.id !== first.job.id).toBe(true)
    })

    test("a ready job is replayed", async () => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k4" }),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'ready', "leaseExpiresAt" = NULL WHERE id = $1`,
        [first.job.id],
      )

      const again = await repository.createWithinLimit(
        input(workspace, { key: "k4" }),
        database(),
      )

      expect(again.outcome).toBe("replayed")
    })

    test("two simultaneous creates of one request that named urls make one job: the second is a replay, not a reused key", async () => {
      const workspace = await freshWorkspace()
      // Each call imported its own library files: the stored scenes differ,
      // what was asked (the hash) is the same.
      const call = (fileId: string) =>
        input(workspace, {
          body: { askedHash: "same-ask", scenes: [{ mediaFileId: fileId }] },
          key: "k-urls",
        })

      const results = await Promise.all([
        repository.createWithinLimit(call("f-1"), database(client)),
        repository.createWithinLimit(call("f-2"), database(secondClient)),
      ])

      expect(results.map((result) => result.outcome).sort()).toEqual([
        "created",
        "replayed",
      ])
      const [created, replayed] = [
        results.find((result) => result.outcome === "created"),
        results.find((result) => result.outcome === "replayed"),
      ]
      expect(
        created && replayed && "job" in created && "job" in replayed
          ? created.job.id === replayed.job.id
          : false,
      ).toBe(true)
    })

    test("the same ask replays even when the server-added speech changed since", async () => {
      const workspace = await freshWorkspace()
      const call = (model: string) =>
        input(workspace, {
          body: {
            askedHash: "same-ask",
            speech: { model, provider: "elevenlabs", voice: "v1" },
            voice: true,
          },
          key: "k-speech",
        })
      const first = await repository.createWithinLimit(
        call("eleven_flash_v2_5"),
        database(),
      )

      const again = await repository.createWithinLimit(
        call("eleven_v3"),
        database(),
      )

      expect(again).toMatchObject({
        outcome: "replayed",
        job: { id: "job" in first ? first.job.id : "" },
      })
    })

    test("the same key with another asked hash is a reused key", async () => {
      const workspace = await freshWorkspace()
      await repository.createWithinLimit(
        input(workspace, { body: { askedHash: "a" }, key: "k-h" }),
        database(),
      )

      const other = await repository.createWithinLimit(
        input(workspace, { body: { askedHash: "b" }, key: "k-h" }),
        database(),
      )

      expect(other.outcome).toBe("keyReused")
    })

    test.each([
      ["failed", `"status" = 'failed'`],
      ["canceled", `"status" = 'canceled'`],
    ])("a key the caller chose returns its %s job; a derived key starts a new one", async (_label, set) => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k-own" }),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET ${set}, "leaseExpiresAt" = NULL WHERE id = $1`,
        [first.job.id],
      )

      const chosen = await repository.createWithinLimit(
        { ...input(workspace, { key: "k-own" }), replayAnyStatus: true },
        database(),
      )
      const derived = await repository.createWithinLimit(
        input(workspace, { key: "k-own" }),
        database(),
      )

      expect(chosen.outcome).toBe("replayed")
      expect("job" in chosen && chosen.job.id === first.job.id).toBe(true)
      expect(derived.outcome).toBe("created")
    })

    test("findReplayable answers what a repeated key would return, and nothing for a failed, old or other-workspace job", async () => {
      const workspace = await freshWorkspace()
      const other = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k3" }),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }

      const found = await repository.findReplayable(
        { idempotencyKey: "k3", workspaceId: workspace },
        database(),
      )
      const elsewhere = await repository.findReplayable(
        { idempotencyKey: "k3", workspaceId: other },
        database(),
      )
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'failed', "leaseExpiresAt" = NULL WHERE id = $1`,
        [first.job.id],
      )
      const failed = await repository.findReplayable(
        { idempotencyKey: "k3", workspaceId: workspace },
        database(),
      )

      expect(found?.id).toBe(first.job.id)
      expect(elsewhere).toBeNull()
      expect(failed).toBeNull()
    })

    test("a key the caller chose replays its job after the replay window too; findReplayable agrees", async () => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        { ...input(workspace, { key: "k-own-old" }), replayAnyStatus: true },
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'failed', "leaseExpiresAt" = NULL, "createdAt" = now() - interval '2 days' WHERE id = $1`,
        [first.job.id],
      )

      const again = await repository.createWithinLimit(
        { ...input(workspace, { key: "k-own-old" }), replayAnyStatus: true },
        database(),
      )
      const found = await repository.findReplayable(
        {
          idempotencyKey: "k-own-old",
          replayAnyStatus: true,
          workspaceId: workspace,
        },
        database(),
      )

      expect(again.outcome).toBe("replayed")
      expect("job" in again && again.job.id === first.job.id).toBe(true)
      expect(found?.id).toBe(first.job.id)
    })

    test("after the replay window the same key and request make a new job", async () => {
      const workspace = await freshWorkspace()
      const first = await repository.createWithinLimit(
        input(workspace, { key: "k2" }),
        database(),
      )
      if (first.outcome !== "created") {
        throw new Error("the first create must be accepted")
      }
      await client.query(
        `UPDATE "AiMediaJob" SET "status" = 'ready', "leaseExpiresAt" = NULL, "createdAt" = now() - interval '11 minute' WHERE id = $1`,
        [first.job.id],
      )

      const again = await repository.createWithinLimit(
        input(workspace, { key: "k2" }),
        database(),
      )

      expect(again.outcome).toBe("created")
      expect("job" in again && again.job.id !== first.job.id).toBe(true)
    })
  })
})
