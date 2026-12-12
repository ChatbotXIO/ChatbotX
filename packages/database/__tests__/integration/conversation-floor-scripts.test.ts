// @vitest-environment node

/**
 * The floor backfill / verify scripts against a REAL scratch
 * TimescaleDB database (shard migrations applied). The configured database is
 * never touched. Skipped unless `DATABASE_URL` points at a reachable server
 * whose user may create databases and the TimescaleDB extension.
 */

import { sql } from "drizzle-orm"
import { Pool } from "pg"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest"
import {
  backfillConversationFloors,
  FLOOR_BACKFILL_CHECKPOINT_KEY,
  type FloorBackfillOptions,
} from "../../scripts/conversation-floor/backfill"
import {
  COMPRESSION_PAUSED_KEY,
  CompressionResumeError,
  listMessageChunks,
  readShardMeta,
  resumeCompressionUnderLock,
  resumeRecordedCompression,
  withCompressionPaused,
  withFloorMaintenanceLock,
  writeShardMeta,
} from "../../scripts/conversation-floor/database"
import {
  clearConversationFloorMarker,
  type FloorVerifyChunkProgress,
  verifyConversationFloors,
} from "../../scripts/conversation-floor/verify"
import { createMessageShardClient } from "../../src/sharding/message/client"
import {
  CONVERSATION_FLOOR_MARKER_KEY,
  CONVERSATION_FLOOR_VERSION,
  planBatchConversationFloors,
} from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import { realDatabaseUrl } from "./database-url"
import {
  createScratchMessageDatabase,
  floorOf,
  insertMessage,
  installFailureInjection,
  type ScratchMessageDatabase,
  setFailureInjection,
} from "./scratch-message-database"

const RESUME_COMPRESSION_HINT = /--mode=resume-compression/

const ANOTHER_RUN = /Another floor maintenance run/
const FLOOR_TRIGGER = /floor trigger/
const STILL_RUNNING = /still running/
const databaseUrl = realDatabaseUrl()
const W = "9001"
const NOW = Date.now()
const DAY = 24 * 60 * 60 * 1000
const at = (daysAgo: number, micros = 0): string =>
  `${new Date(NOW - daysAgo * DAY).toISOString().slice(0, -1)}${String(micros).padStart(3, "0")}Z`

const backfillOptions: FloorBackfillOptions = {
  restart: false,
  sliceHours: 24 as number | null,
  statementTimeout: "60000ms",
}
const verifyOptions = {
  statementTimeout: "60000ms" as const,
}

describe.skipIf(!databaseUrl)("conversation floor scripts", () => {
  let scratch: ScratchMessageDatabase

  beforeAll(async () => {
    scratch = await createScratchMessageDatabase("floor_scripts")
    await installFailureInjection(scratch.pool)
  }, 120_000)
  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  beforeEach(async () => {
    await scratch.client.execute(sql`DELETE FROM "Message"`)
    await scratch.client.execute(sql`DELETE FROM "ConversationMessageFloor"`)
    await scratch.client.execute(
      sql`DELETE FROM "_shard_meta" WHERE "key" LIKE 'conversationMessageFloor%' OR "key" = ${COMPRESSION_PAUSED_KEY}`,
    )
    await setTrigger("O")
  })

  /** ALTER TABLE ... DISABLE TRIGGER is refused on a columnstore hypertable; a superuser can set the catalog flag. */
  const setTrigger = (state: "D" | "O") =>
    scratch.client.execute(
      sql`UPDATE pg_trigger SET tgenabled = ${state} WHERE tgname = 'Message_conversation_message_floor_trigger'`,
    )

  const seed = async (rows: { c: string; at: string }[]) => {
    for (const row of [...rows].sort((a, b) => (a.at < b.at ? -1 : 1))) {
      await insertMessage(scratch.client, {
        at: row.at,
        conversationId: row.c,
        workspaceId: W,
      })
    }
  }
  /** The marker a passing verify writes now: the version bound to the parent trigger row's xmin. */
  const currentMarker = async (): Promise<string> =>
    `${CONVERSATION_FLOOR_VERSION}:${
      (
        await scratch.client.execute<{ xmin: string }>(sql`
          SELECT xmin::text AS xmin FROM pg_trigger
          WHERE tgrelid = '"Message"'::regclass
            AND tgname = 'Message_conversation_message_floor_trigger'`)
      ).rows[0]?.xmin
    }`
  const isTrusted = async (): Promise<boolean> =>
    // Trusted floors: a conversation without a floor row has no scan.
    (
      await planBatchConversationFloors({
        readable: [{ client: scratch.client, shard: { id: "local" } as never }],
        workspaces: [{ conversationIds: ["999999999999"], workspaceId: W }],
      })
    ).scans.length === 0
  const dropFloors = () =>
    scratch.client.execute(sql`DELETE FROM "ConversationMessageFloor"`)
  const marker = () =>
    readShardMeta(scratch.client, CONVERSATION_FLOOR_MARKER_KEY)
  const floorCount = async (): Promise<number> =>
    (
      await scratch.client.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM "ConversationMessageFloor"`,
      )
    ).rows[0]?.n ?? 0

  const messageJobScheduled = async (): Promise<boolean[]> =>
    (
      await scratch.client.execute<{ scheduled: boolean }>(sql`
        SELECT scheduled FROM timescaledb_information.jobs
        WHERE hypertable_name = 'Message' AND proc_name = 'policy_compression'`)
    ).rows.map((row) => row.scheduled)

  describe("compression jobs", () => {
    const jobId = async (): Promise<number> =>
      (
        await scratch.client.execute<{ id: number }>(sql`
          SELECT job_id AS id FROM timescaledb_information.jobs
          WHERE hypertable_name = 'Message' AND proc_name = 'policy_compression'`)
      ).rows[0]?.id ?? 0

    beforeEach(async () => {
      // Starts far in the future: the job exists but never runs during a test.
      await scratch.pool.query(
        `SELECT add_compression_policy('"Message"', INTERVAL '30 days', initial_start => now() + INTERVAL '1 day')`,
      )
      await seed([{ c: "1", at: at(10) }])
    })
    afterEach(async () => {
      await scratch.pool.query(
        `SELECT remove_compression_policy('"Message"', if_exists => true)`,
      )
    })

    test("is paused while verify runs and scheduled again after it", async () => {
      const during: boolean[][] = []
      await verifyConversationFloors(scratch.client, {
        ...verifyOptions,
        afterChunk: async () => {
          during.push(await messageJobScheduled())
        },
      })
      expect(during).toEqual([[false]])
      expect(await messageJobScheduled()).toEqual([true])
    })

    test("is scheduled again after a run that throws midway", async () => {
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          afterChunk: () => {
            throw new Error("forced failure")
          },
        }),
      ).rejects.toThrow("forced failure")
      expect(await messageJobScheduled()).toEqual([true])
    })

    test("jobs paused by a run that died are resumed by the next run, and the key is gone", async () => {
      const id = await jobId()
      await scratch.pool.query(`SELECT alter_job(${id}, scheduled => false)`)
      await writeShardMeta(
        scratch.client,
        COMPRESSION_PAUSED_KEY,
        JSON.stringify([id]),
      )
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await messageJobScheduled()).toEqual([true])
      expect(await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)).toBe(
        null,
      )
    })

    test("a dead lock connection still gets its jobs resumed, through the pool", async () => {
      await withFloorMaintenanceLock(scratch.client, (locked) =>
        withCompressionPaused(locked, scratch.client, async () => {
          const pid = (
            await locked.execute<{ pid: number }>(
              sql`SELECT pg_backend_pid() AS pid`,
            )
          ).rows[0]?.pid
          expect(await messageJobScheduled()).toEqual([false])
          await scratch.pool.query(`SELECT pg_terminate_backend(${pid})`)
        }),
      ).catch(() => undefined)
      expect(await messageJobScheduled()).toEqual([true])
      expect(await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)).toBe(
        null,
      )
    })

    test("the key lists the paused ids while the run works", async () => {
      const id = await jobId()
      let during: string | null = null
      await verifyConversationFloors(scratch.client, {
        ...verifyOptions,
        afterChunk: async () => {
          during = await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)
        },
      })
      expect(during).toBe(JSON.stringify([id]))
    })

    test("a run that fails its trigger check pauses nothing", async () => {
      await setTrigger("D")
      await expect(
        verifyConversationFloors(scratch.client, verifyOptions),
      ).rejects.toThrow(FLOOR_TRIGGER)
      expect(await messageJobScheduled()).toEqual([true])
      expect(await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)).toBe(
        null,
      )
    })

    test("a running compression job that outlasts the wait fails the run and re-enables the jobs", async () => {
      // job_stats reports Running while a backend carries the job's
      // application_name and is active; a real job cannot be held running
      // deterministically, so a session wears that name and sleeps.
      const runner = await scratch.pool.connect()
      try {
        const name = (
          await scratch.pool.query<{ name: string }>(
            `SELECT application_name AS name FROM _timescaledb_catalog.bgw_job WHERE id = ${await jobId()}`,
          )
        ).rows[0]?.name
        await runner.query(`SET application_name = '${name}'`)
        const sleeping = runner.query("SELECT pg_sleep(1)")
        await expect(
          withCompressionPaused(
            scratch.client,
            scratch.client,
            () => Promise.resolve(),
            { pollIntervalMs: 20, waitTimeoutMs: 200 },
          ),
        ).rejects.toThrow(STILL_RUNNING)
        expect(await messageJobScheduled()).toEqual([true])
        expect(
          await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY),
        ).toBeNull()
        await sleeping
      } finally {
        // Back to the pool without the job's name (removing the policy cancels such backends).
        await runner.query("RESET application_name")
        runner.release()
      }
    })

    /** Delegates to the scratch client; once `breakIt()` is called every statement fails, like a dead connection. */
    const brokenAfter = () => {
      let broken = false
      const client = {
        execute: (query: Parameters<typeof scratch.client.execute>[0]) =>
          broken
            ? Promise.reject(new Error("connection lost"))
            : scratch.client.execute(query),
      } as unknown as typeof scratch.client
      return {
        breakIt: () => {
          broken = true
        },
        client,
      }
    }
    /** Delegates to the scratch client but fails every re-enable (`scheduled => true`). */
    const failingResume = {
      execute: (query: Parameters<typeof scratch.client.execute>[0]) =>
        JSON.stringify(query).includes("scheduled => true")
          ? Promise.reject(new Error("resume refused"))
          : scratch.client.execute(query),
    } as unknown as typeof scratch.client

    test("a job that cannot be resumed keeps the key and throws", async () => {
      const id = await jobId()
      await writeShardMeta(
        scratch.client,
        COMPRESSION_PAUSED_KEY,
        JSON.stringify([id]),
      )
      await expect(resumeRecordedCompression(failingResume)).rejects.toThrow(
        CompressionResumeError,
      )
      expect(await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)).toBe(
        JSON.stringify([id]),
      )
    })

    test("a corrupt key fails the run before anything is paused", async () => {
      await writeShardMeta(scratch.client, COMPRESSION_PAUSED_KEY, "not json")
      await expect(
        verifyConversationFloors(scratch.client, verifyOptions),
      ).rejects.toThrow("is corrupt")
      expect(await messageJobScheduled()).toEqual([true])
      expect(await marker()).toBeNull()
    })

    test("when the work and the cleanup both fail, both errors surface", async () => {
      const error: unknown = await withFloorMaintenanceLock(
        scratch.client,
        (locked) =>
          withCompressionPaused(
            locked,
            scratch.client,
            async () => {
              await writeShardMeta(locked, COMPRESSION_PAUSED_KEY, "not json")
              throw new Error("work failed")
            },
            { recoveryLockWaitMs: 100 },
          ),
      ).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AggregateError)
      expect((error as AggregateError).errors).toHaveLength(2)
      expect((error as AggregateError).errors[0]).toMatchObject({
        message: "work failed",
      })
      await scratch.client.execute(
        sql`DELETE FROM "_shard_meta" WHERE "key" = ${COMPRESSION_PAUSED_KEY}`,
      )
      await scratch.pool.query(
        `SELECT alter_job(${await jobId()}, scheduled => true)`,
      )
    })

    test("recovery through the pool leaves another run's jobs and key alone while it holds the lock", async () => {
      const id = await jobId()
      await withFloorMaintenanceLock(scratch.client, async () => {
        // The pool path cannot take the lock the outer run holds.
        const stub = brokenAfter()
        // The run must fail (never report success while jobs may be paused)
        // and leave the jobs and the key to the lock holder.
        await expect(
          withCompressionPaused(
            stub.client,
            scratch.client,
            () => Promise.resolve(stub.breakIt()),
            { recoveryLockWaitMs: 150 },
          ),
        ).rejects.toThrow(RESUME_COMPRESSION_HINT)
        expect(await messageJobScheduled()).toEqual([false])
        expect(
          await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY),
        ).toBe(JSON.stringify([id]))
      })
      expect(await resumeCompressionUnderLock(scratch.client)).toEqual([id])
      expect(await messageJobScheduled()).toEqual([true])
    })

    test("resume-compression is a no-op without a key and resumes the listed jobs with one", async () => {
      expect(await resumeCompressionUnderLock(scratch.client)).toEqual([])
      const id = await jobId()
      await scratch.pool.query(`SELECT alter_job(${id}, scheduled => false)`)
      await writeShardMeta(
        scratch.client,
        COMPRESSION_PAUSED_KEY,
        JSON.stringify([id]),
      )
      expect(await resumeCompressionUnderLock(scratch.client)).toEqual([id])
      expect(await messageJobScheduled()).toEqual([true])
      expect(await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY)).toBe(
        null,
      )
    })

    test("a dead lock connection on a pool of one connection is destroyed first, so the recovery gets a slot", async () => {
      const single = new Pool({ ...scratch.pool.options, max: 1 })
      try {
        const client = createMessageShardClient(single)
        await withFloorMaintenanceLock(client, (locked) =>
          withCompressionPaused(locked, client, async () => {
            const pid = (
              await locked.execute<{ pid: number }>(
                sql`SELECT pg_backend_pid() AS pid`,
              )
            ).rows[0]?.pid
            await scratch.pool.query(`SELECT pg_terminate_backend(${pid})`)
          }),
        ).catch(() => undefined)
        expect(await messageJobScheduled()).toEqual([true])
        expect(
          await readShardMeta(scratch.client, COMPRESSION_PAUSED_KEY),
        ).toBeNull()
      } finally {
        await single.end()
      }
    }, 20_000)

    test("a verify that fails while waiting for a running job leaves no marker", async () => {
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await marker()).not.toBeNull()
      const runner = await scratch.pool.connect()
      const abort = new AbortController()
      try {
        const name = (
          await scratch.pool.query<{ name: string }>(
            `SELECT application_name AS name FROM _timescaledb_catalog.bgw_job WHERE id = ${await jobId()}`,
          )
        ).rows[0]?.name
        await runner.query(`SET application_name = '${name}'`)
        const sleeping = runner.query("SELECT pg_sleep(1)")
        setTimeout(() => abort.abort(), 100)
        await expect(
          verifyConversationFloors(scratch.client, {
            ...verifyOptions,
            abortSignal: abort.signal,
          }),
        ).rejects.toThrow("Stopped while waiting")
        expect(await marker()).toBeNull()
        expect(await messageJobScheduled()).toEqual([true])
        await sleeping
      } finally {
        await runner.query("RESET application_name")
        runner.release()
      }
    })

    test("a verify cancelled before its first chunk leaves no marker", async () => {
      await verifyConversationFloors(scratch.client, verifyOptions)
      const abort = new AbortController()
      abort.abort()
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          abortSignal: abort.signal,
        }),
      ).rejects.toThrow()
      expect(await marker()).toBeNull()
      expect(await messageJobScheduled()).toEqual([true])
    })

    test("a job an operator paused stays paused", async () => {
      await scratch.pool.query(
        `SELECT alter_job(${await jobId()}, scheduled => false)`,
      )
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await messageJobScheduled()).toEqual([false])
    })
  })

  describe("backfill", () => {
    test("fills every floor, is idempotent, and never raises a floor", async () => {
      await seed([
        { c: "1", at: at(10) },
        { c: "1", at: at(3) },
        { c: "2", at: at(5) },
      ])
      await dropFloors()
      const first = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      expect(first.completed).toBe(true)
      expect(first.rowsWritten).toBe(2)
      expect(await floorOf(scratch.client, W, "1")).toBe(at(10))
      expect(await floorOf(scratch.client, W, "2")).toBe(at(5))
      const second = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      expect(second.rowsWritten).toBe(0)
      expect(
        await readShardMeta(scratch.client, FLOOR_BACKFILL_CHECKPOINT_KEY),
      ).toBeNull()
    })

    test("resumes from the checkpoint after an interruption", async () => {
      await seed(
        [1, 2, 3, 4, 5].map((day) => ({ c: String(day), at: at(day) })),
      )
      await dropFloors()
      const abort = new AbortController()
      let seen = 0
      const interrupted = await backfillConversationFloors(scratch.client, {
        ...backfillOptions,
        abortSignal: abort.signal,
        onSlice: (slice) => {
          seen += slice.rows > 0 ? 1 : 0
          if (seen === 2) {
            abort.abort()
          }
        },
      })
      expect(interrupted.completed).toBe(false)
      const checkpoint = await readShardMeta(
        scratch.client,
        FLOOR_BACKFILL_CHECKPOINT_KEY,
      )
      expect(checkpoint).not.toBeNull()
      const partial = await floorCount()
      expect(partial).toBeGreaterThan(0)
      expect(partial).toBeLessThan(5)

      const resumed = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      expect(resumed.completed).toBe(true)
      expect(await floorCount()).toBe(5)
      expect(
        await readShardMeta(scratch.client, FLOOR_BACKFILL_CHECKPOINT_KEY),
      ).toBeNull()
    })

    test("back-dated live inserts during the backfill never leave a floor above a row", async () => {
      await seed([
        { c: "1", at: at(6) },
        { c: "2", at: at(2) },
        { c: "3", at: at(4) },
      ])
      await dropFloors()
      let slices = 0
      await backfillConversationFloors(scratch.client, {
        ...backfillOptions,
        onSlice: async () => {
          slices += 1
          if (slices === 1) {
            // behind the checkpoint (already processed) and ahead of it (not yet)
            await insertMessage(scratch.client, {
              at: at(20),
              conversationId: "1",
              workspaceId: W,
            })
            await insertMessage(scratch.client, {
              at: at(1.5),
              conversationId: "2",
              workspaceId: W,
            })
            await insertMessage(scratch.client, {
              at: at(9),
              conversationId: "3",
              workspaceId: W,
            })
          }
        },
      })
      expect(await floorOf(scratch.client, W, "1")).toBe(at(20))
      expect(await floorOf(scratch.client, W, "2")).toBe(at(2))
      expect(await floorOf(scratch.client, W, "3")).toBe(at(9))
    })
  })

  describe("compressed chunks, chunk edges and pre-1970 chunks", () => {
    const compressAll = () =>
      scratch.client.execute(
        sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
      )

    test("a compressed chunk is read as one slice, and backfill and verify work on it", async () => {
      await seed([
        { c: "1", at: at(40) },
        { c: "2", at: at(41) },
        { c: "2", at: at(5) },
      ])
      await compressAll()
      const chunks = await listMessageChunks(scratch.client)
      expect(chunks.every((chunk) => chunk.isCompressed)).toBe(true)
      await dropFloors()
      const chunkTimings: number[] = []
      const result = await backfillConversationFloors(scratch.client, {
        ...backfillOptions,
        onChunk: (chunk) => {
          chunkTimings.push(chunk.slices)
        },
        sliceHours: null,
      })
      expect(result.completed).toBe(true)
      expect(chunkTimings.every((slices) => slices === 1)).toBe(true)
      expect(await floorOf(scratch.client, W, "2")).toBe(at(41))
      const verified = await verifyConversationFloors(
        scratch.client,
        verifyOptions,
      )
      expect(verified).toMatchObject({ markerWritten: true, missingFloor: 0 })
    })

    test("rows at the first microsecond of a chunk and the last one before its end are covered", async () => {
      await seed([{ c: "1", at: at(10) }])
      const [chunk] = await listMessageChunks(scratch.client)
      const first = (chunk?.rangeStart as Date)
        .toISOString()
        .replace("Z", "000Z")
      const lastMs = (chunk?.rangeEnd as Date).getTime() - 1
      const last = `${new Date(lastMs).toISOString().slice(0, -1)}999Z`
      await seed([
        { c: "7", at: first },
        { c: "8", at: last },
      ])
      await dropFloors()
      await backfillConversationFloors(scratch.client, backfillOptions)
      expect(await floorOf(scratch.client, W, "7")).toBe(first)
      expect(await floorOf(scratch.client, W, "8")).toBe(last)
      expect(
        await verifyConversationFloors(scratch.client, verifyOptions),
      ).toMatchObject({ markerWritten: true, missingFloor: 0 })
    })

    test("a chunk before 1970 is backfilled and verified", async () => {
      const early = "1969-06-01T12:00:00.000000Z"
      await seed([
        { c: "9", at: early },
        { c: "1", at: at(3) },
      ])
      await dropFloors()
      await backfillConversationFloors(scratch.client, backfillOptions)
      expect(await floorOf(scratch.client, W, "9")).toBe(early)
      expect(
        await verifyConversationFloors(scratch.client, verifyOptions),
      ).toMatchObject({ markerWritten: true, missingFloor: 0 })
    })
  })

  describe("failure injection (deterministic deadlocks)", () => {
    const seedThreeDays = async () => {
      await seed([
        { c: "1", at: at(10) },
        { c: "2", at: at(6) },
        { c: "3", at: at(2) },
      ])
      await dropFloors()
    }

    test("a backfill slice that deadlocks once is retried and the run completes", async () => {
      await seedThreeDays()
      await setFailureInjection(scratch.client, { failures: 1, skip: 0 })
      const result = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      expect(result.completed).toBe(true)
      expect(await floorCount()).toBe(3)
    })

    test("with the retries exhausted the backfill stops cleanly: checkpoint untouched by the failed slice, a re-run completes", async () => {
      await seedThreeDays()
      await setFailureInjection(scratch.client, { failures: 100, skip: 1 })
      await expect(
        backfillConversationFloors(scratch.client, backfillOptions),
      ).rejects.toThrow()
      expect(await floorCount()).toBe(1)
      const checkpoint = await readShardMeta(
        scratch.client,
        FLOOR_BACKFILL_CHECKPOINT_KEY,
      )
      expect(checkpoint).not.toBeNull()
      await setFailureInjection(scratch.client, { failures: 0, skip: 0 })
      const resumed = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      expect(resumed.completed).toBe(true)
      expect(await floorCount()).toBe(3)
      expect(
        await readShardMeta(scratch.client, FLOOR_BACKFILL_CHECKPOINT_KEY),
      ).toBeNull()
    })
  })

  describe("verify", () => {
    test("passes and writes the marker only when every conversation has a floor at or below its oldest row", async () => {
      await seed([
        { c: "1", at: at(10) },
        { c: "2", at: at(5) },
      ])
      const result = await verifyConversationFloors(
        scratch.client,
        verifyOptions,
      )
      expect(result).toMatchObject({
        checked: 2,
        floorTooHigh: 0,
        markerWritten: true,
        missingFloor: 0,
      })
      expect(await marker()).toBe(await currentMarker())
    })

    test("fails on a missing floor row and writes no marker", async () => {
      await seed([
        { c: "1", at: at(10) },
        { c: "2", at: at(5) },
      ])
      await scratch.client.execute(
        sql`DELETE FROM "ConversationMessageFloor" WHERE "conversationId" = 2`,
      )
      const result = await verifyConversationFloors(
        scratch.client,
        verifyOptions,
      )
      expect(result).toMatchObject({
        markerWritten: false,
        missingFloor: 1,
        samples: [`${W}:2`],
      })
      expect(await marker()).toBeNull()
    })

    test("fails on a floor above the oldest row and writes no marker", async () => {
      await seed([{ c: "1", at: at(10) }])
      await scratch.client.execute(
        sql`UPDATE "ConversationMessageFloor" SET "oldestMessageAt" = ${at(2)}::timestamptz`,
      )
      const result = await verifyConversationFloors(
        scratch.client,
        verifyOptions,
      )
      expect(result).toMatchObject({ floorTooHigh: 1, markerWritten: false })
      expect(await marker()).toBeNull()
    })

    test("on a database that was not backfilled it reports the missing floors per chunk", async () => {
      await seed([
        { c: "1", at: at(40) },
        { c: "2", at: at(5) },
      ])
      await dropFloors()
      const progress: FloorVerifyChunkProgress[] = []
      const result = await verifyConversationFloors(scratch.client, {
        ...verifyOptions,
        onChunk: (chunk) => progress.push(chunk),
      })
      expect(result).toMatchObject({ markerWritten: false, missingFloor: 2 })
      // Each chunk reports its own counts (not cumulative) and its own time.
      expect(progress.length).toBeGreaterThan(1)
      expect(progress.reduce((sum, chunk) => sum + chunk.missingFloor, 0)).toBe(
        2,
      )
      expect(progress.filter((chunk) => chunk.missingFloor > 0)).toHaveLength(2)
      expect(progress.every((chunk) => chunk.floorTooHigh === 0)).toBe(true)
      expect(progress.every((chunk) => chunk.milliseconds >= 0)).toBe(true)
      expect(progress.at(-1)?.checked).toBe(2)
    })

    test("an early violation followed by an error on a later chunk leaves no marker, even when one was current", async () => {
      await seed([
        { c: "1", at: at(40) },
        { c: "2", at: at(5) },
      ])
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await marker()).toBe(await currentMarker())
      await scratch.client.execute(
        sql`UPDATE "ConversationMessageFloor" SET "oldestMessageAt" = ${at(2)}::timestamptz WHERE "conversationId" = 1`,
      )
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          afterChunk: (index) => {
            if (index === 1) {
              throw new Error("forced failure on a later chunk")
            }
          },
        }),
      ).rejects.toThrow("forced failure")
      expect(await marker()).toBeNull()
    })

    test("a trigger changed while the run is going leaves no marker", async () => {
      await seed([
        { c: "1", at: at(40) },
        { c: "2", at: at(5) },
      ])
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          afterChunk: async (index) => {
            if (index === 0) {
              await setTrigger("D")
              await setTrigger("O")
            }
          },
        }),
      ).rejects.toThrow(FLOOR_TRIGGER)
      expect(await marker()).toBeNull()
    })

    test("a run whose lock connection is lost before the marker write fails and writes no marker", async () => {
      await seed([{ c: "1", at: at(10) }])
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          afterChunk: async () => {
            await scratch.pool.query(
              `SELECT pg_terminate_backend(pid) FROM pg_locks
               WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()`,
            )
          },
        }),
      ).rejects.toThrow()
      expect(await marker()).toBeNull()
    })

    test("a failed trigger check deletes a marker that was current", async () => {
      await seed([{ c: "1", at: at(10) }])
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await marker()).not.toBeNull()
      await setTrigger("D")
      await expect(
        verifyConversationFloors(scratch.client, verifyOptions),
      ).rejects.toThrow(FLOOR_TRIGGER)
      expect(await marker()).toBeNull()
    })

    test("the marker is trusted after verify and stops being trusted when the trigger is disabled and enabled again", async () => {
      await seed([{ c: "1", at: at(10) }])
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await marker()).toMatch(
        new RegExp(`^${CONVERSATION_FLOOR_VERSION}:\\d+$`),
      )
      expect(await isTrusted()).toBe(true)
      // ALTER TABLE ... DISABLE/ENABLE TRIGGER is refused on a columnstore
      // hypertable; the catalog update rewrites the same row, as ALTER does.
      await setTrigger("D")
      await setTrigger("O")
      expect(await isTrusted()).toBe(false)
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await isTrusted()).toBe(true)
    })

    test("a marker in the old format (the bare version) is not trusted", async () => {
      await writeShardMeta(
        scratch.client,
        CONVERSATION_FLOOR_MARKER_KEY,
        CONVERSATION_FLOOR_VERSION,
      )
      expect(await isTrusted()).toBe(false)
    })

    test("refuses when the trigger is disabled", async () => {
      await seed([{ c: "1", at: at(10) }])
      await setTrigger("D")
      await expect(
        verifyConversationFloors(scratch.client, verifyOptions),
      ).rejects.toThrow(FLOOR_TRIGGER)
      expect(await marker()).toBeNull()
    })

    test("verify and clear-marker run on the one locked connection, so a pool of one connection is enough", async () => {
      await seed([{ c: "1", at: at(10) }])
      // A policy exists, so the pause and resume path runs on that one connection.
      await scratch.pool.query(
        `SELECT add_compression_policy('"Message"', INTERVAL '30 days', initial_start => now() + INTERVAL '1 day')`,
      )
      const single = new Pool({ ...scratch.pool.options, max: 1 })
      try {
        const client = createMessageShardClient(single)
        expect(
          await verifyConversationFloors(client, verifyOptions),
        ).toMatchObject({ markerWritten: true })
        expect(await clearConversationFloorMarker(client)).toBe(true)
        expect(await marker()).toBeNull()
        expect(await messageJobScheduled()).toEqual([true])
      } finally {
        await scratch.pool.query(
          `SELECT remove_compression_policy('"Message"', if_exists => true)`,
        )
        await single.end()
      }
    }, 20_000)

    test("clear-marker removes the marker", async () => {
      await seed([{ c: "1", at: at(10) }])
      await verifyConversationFloors(scratch.client, verifyOptions)
      expect(await clearConversationFloorMarker(scratch.client)).toBe(true)
      expect(await marker()).toBeNull()
      expect(await clearConversationFloorMarker(scratch.client)).toBe(false)
    })
  })

  describe("maintenance lock and chunk compression", () => {
    test("a run holding the maintenance lock refuses verify, clear-marker and backfill, and they run again once it is released", async () => {
      await seed([{ c: "1", at: at(5) }])
      await withFloorMaintenanceLock(scratch.client, async () => {
        await expect(
          verifyConversationFloors(scratch.client, verifyOptions),
        ).rejects.toThrow(ANOTHER_RUN)
        await expect(
          clearConversationFloorMarker(scratch.client),
        ).rejects.toThrow(ANOTHER_RUN)
        await expect(
          backfillConversationFloors(scratch.client, backfillOptions),
        ).rejects.toThrow(ANOTHER_RUN)
      })
      expect(
        await verifyConversationFloors(scratch.client, verifyOptions),
      ).toMatchObject({ markerWritten: true })
    })

    test("a chunk compressed between two chunk checks is still verified correctly", async () => {
      await seed([
        { c: "1", at: at(40) },
        { c: "2", at: at(5) },
      ])
      await scratch.client.execute(
        sql`UPDATE "ConversationMessageFloor" SET "oldestMessageAt" = ${at(1)}::timestamptz WHERE "conversationId" = 2`,
      )
      const result = await verifyConversationFloors(scratch.client, {
        ...verifyOptions,
        afterChunk: async (index) => {
          if (index === 0) {
            await scratch.pool.query(
              `SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('"Message"') c`,
            )
          }
        },
      })
      expect(result).toMatchObject({
        checked: 2,
        floorTooHigh: 1,
        markerWritten: false,
        missingFloor: 0,
      })
      expect(await marker()).toBeNull()
    })
  })
})

describe.skipIf(!databaseUrl)(
  "conversation floor scripts on an empty database",
  () => {
    let scratch: ScratchMessageDatabase

    beforeAll(async () => {
      scratch = await createScratchMessageDatabase("floor_scripts_empty")
    }, 120_000)
    afterAll(async () => {
      await scratch?.drop()
    }, 60_000)

    test("a newly initialized database has no chunk: backfill completes with no floors and verify writes the marker", async () => {
      expect(await listMessageChunks(scratch.client)).toEqual([])

      const backfill = await backfillConversationFloors(
        scratch.client,
        backfillOptions,
      )
      const verify = await verifyConversationFloors(
        scratch.client,
        verifyOptions,
      )

      expect(backfill).toMatchObject({ completed: true, rowsWritten: 0 })
      expect(verify).toMatchObject({ chunks: 0, markerWritten: true })
      expect(
        await readShardMeta(scratch.client, CONVERSATION_FLOOR_MARKER_KEY),
      ).toMatch(new RegExp(`^${CONVERSATION_FLOOR_VERSION}:\\d+$`))
    })

    test("an aborted verify of a database without chunks writes no marker", async () => {
      await scratch.client.execute(
        sql`DELETE FROM "_shard_meta" WHERE "key" = ${CONVERSATION_FLOOR_MARKER_KEY}`,
      )
      const abort = new AbortController()
      abort.abort()
      await expect(
        verifyConversationFloors(scratch.client, {
          ...verifyOptions,
          abortSignal: abort.signal,
        }),
      ).rejects.toThrow()
      expect(
        await readShardMeta(scratch.client, CONVERSATION_FLOOR_MARKER_KEY),
      ).toBeNull()
    })
  },
)
