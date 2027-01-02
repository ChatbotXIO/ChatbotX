// @vitest-environment node

/**
 * The scan's durable batch (`CoexistSyncRun.progressCheckpoint`) and counters on
 * a real Postgres: a new scan counts from 0, a coexist run does not, the page-end
 * write empties the batch and ends the run from the persisted counters, and
 * every terminal path (finish, cancel, fail, max-attempts sweep) clears it.
 * Skipped unless `DATABASE_URL` is reachable; run with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { createId } from "@chatbotx.io/utils"
import { eq } from "drizzle-orm"
import { afterAll, describe, expect, test } from "vitest"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("scan checkpoint and counters", async () => {
  const { db } = await import("../../src/client")
  const { coexistSyncRunRepository: repository } = await import(
    "../../src/repositories/coexist-sync-run/repository"
  )
  const { coexistSyncRunModel } = await import("../../src/schema")

  const workspaceId = createId()
  const LIMITED = "limitedCoverage"

  const checkpoint = {
    v: 1 as const,
    discoveryRequests: 12,
    batch: {
      pageNumber: 3,
      nextCursor: "next",
      oldestUpdatedAt: null,
      stopAll: false,
      imported: true,
      items: [
        {
          conversationId: "conv-1",
          sourceId: "src-1",
          updatedAt: "2026-12-01T00:00:00.000Z",
          done: false,
        },
      ],
    },
  }

  const readRun = async (id: string) => {
    const [row] = await db
      .select()
      .from(coexistSyncRunModel)
      .where(eq(coexistSyncRunModel.id, id))
    return row
  }

  /** A claimed scan holding a batch, with the counters it should end from. */
  const runningScan = async (
    limitedCoverageCount = 0,
    currentError: string | null = null,
  ) => {
    const run = await repository.createContactScanRun({
      workspaceId,
      integrationId: createId(),
      channel: "messenger",
      requestedByUserId: null,
      scanFromAt: new Date(Date.now() - 3_600_000),
      triggerSource: "test",
    })
    if (!run) {
      throw new Error("scan not created")
    }
    const claimed = await repository.claimContactScanRun({ runId: run.id })
    const expect = {
      status: "running" as const,
      claimToken: claimed?.claimToken,
    }
    await repository.enableContactScanDiscovery({ runId: run.id, expect })
    await repository.incrementProgress({
      runId: run.id,
      increments: { limitedCoverageCount },
      fields: {
        progressCheckpoint: checkpoint,
        resumeCursor: "cursor",
        currentError,
      },
      expect,
    })
    return { runId: run.id, expect }
  }

  afterAll(async () => {
    await db
      .delete(coexistSyncRunModel)
      .where(eq(coexistSyncRunModel.workspaceId, workspaceId))
  })

  test("a new scan has NULL counters until a worker turns discovery on, and no batch", async () => {
    const run = await repository.createContactScanRun({
      workspaceId,
      integrationId: createId(),
      channel: "messenger",
      requestedByUserId: null,
      scanFromAt: new Date(),
      triggerSource: "test",
    })

    const row = await readRun(run?.id as string)
    expect(row).toMatchObject({
      phoneFilledCount: null,
      emailFilledCount: null,
      limitedCoverageCount: null,
      progressCheckpoint: null,
    })
  })

  describe("enableContactScanDiscovery", () => {
    /** A claimed scan that has not started, with NULL counters (as created). */
    const claimedScan = async () => {
      const run = await repository.createContactScanRun({
        workspaceId,
        integrationId: createId(),
        channel: "messenger",
        requestedByUserId: null,
        scanFromAt: new Date(),
        triggerSource: "test",
      })
      const runId = run?.id as string
      const claimed = await repository.claimContactScanRun({ runId })
      return {
        runId,
        expect: {
          status: "running" as const,
          claimToken: claimed?.claimToken,
        },
      }
    }

    test("sets the three counters to 0 for a run that has not started", async () => {
      const { runId, expect: guard } = await claimedScan()

      expect(
        await repository.enableContactScanDiscovery({ runId, expect: guard }),
      ).toBe(1)

      expect(await readRun(runId)).toMatchObject({
        phoneFilledCount: 0,
        emailFilledCount: 0,
        limitedCoverageCount: 0,
      })
    })

    test("does it once: counters already set are left alone", async () => {
      const { runId, expect: guard } = await claimedScan()
      await repository.enableContactScanDiscovery({ runId, expect: guard })
      await repository.incrementProgress({
        runId,
        increments: { phoneFilledCount: 3 },
        expect: guard,
      })

      expect(
        await repository.enableContactScanDiscovery({ runId, expect: guard }),
      ).toBe(0)
      expect((await readRun(runId)).phoneFilledCount).toBe(3)
    })

    test.each([
      ["a page was walked", { currentPageNumber: 2 }],
      ["a resume cursor is stored", { resumeCursor: "cursor" }],
      ["a checkpoint is stored", { progressCheckpoint: checkpoint }],
    ])("leaves the counters NULL when %s (an older worker started the run)", async (_name, fields) => {
      const { runId, expect: guard } = await claimedScan()
      await repository.updateProgress({ runId, fields, expect: guard })

      expect(
        await repository.enableContactScanDiscovery({ runId, expect: guard }),
      ).toBe(0)

      expect(await readRun(runId)).toMatchObject({
        phoneFilledCount: null,
        emailFilledCount: null,
        limitedCoverageCount: null,
      })
    })

    test("writes nothing when the claim is no longer the caller's", async () => {
      const { runId } = await claimedScan()

      expect(
        await repository.enableContactScanDiscovery({
          runId,
          expect: { status: "running", claimToken: "another-worker" },
        }),
      ).toBe(0)

      expect((await readRun(runId)).phoneFilledCount).toBeNull()
    })
  })

  test("a coexist run does not count: its counters are NULL, not 0", async () => {
    const run = await repository.createRun({
      workspaceId,
      integrationId: createId(),
      channel: "messenger",
      triggerSource: "manual",
    })

    const row = await readRun(run.id)
    expect(row).toMatchObject({
      phoneFilledCount: null,
      emailFilledCount: null,
      limitedCoverageCount: null,
      progressCheckpoint: null,
    })
  })

  test("the checkpoint round-trips as stored", async () => {
    const { runId } = await runningScan()

    expect((await readRun(runId)).progressCheckpoint).toEqual(checkpoint)
  })

  test("a live page end keeps the run-wide budget, empties the batch and moves the cursor", async () => {
    const { runId, expect: guard } = await runningScan()

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: "page-4",
      lastSyncedAt: new Date("2026-11-01T00:00:00Z"),
      currentPageNumber: 4,
      terminal: false,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("running")
    const row = await readRun(runId)
    expect(row.progressCheckpoint).toEqual({
      v: 1,
      discoveryRequests: 12,
      batch: null,
    })
    expect(row).toMatchObject({
      resumeCursor: "page-4",
      currentPageNumber: 4,
      attempts: 1,
      status: "running",
    })
    expect(row.lastSyncedAt).toEqual(new Date("2026-11-01T00:00:00Z"))
  })

  test("a page end on a run with no checkpoint yet still starts the budget at 0", async () => {
    const run = await repository.createContactScanRun({
      workspaceId,
      integrationId: createId(),
      channel: "messenger",
      requestedByUserId: null,
      scanFromAt: new Date(),
      triggerSource: "test",
    })
    const claimed = await repository.claimContactScanRun({
      runId: run?.id as string,
    })

    await repository.completeContactScanPage({
      runId: run?.id as string,
      expect: { status: "running", claimToken: claimed?.claimToken },
      resumeCursor: "c",
      currentPageNumber: 1,
      terminal: false,
      limitedCoverageError: LIMITED,
    })

    expect((await readRun(run?.id as string)).progressCheckpoint).toEqual({
      v: 1,
      discoveryRequests: 0,
      batch: null,
    })
  })

  test("a terminal page end with no limited conversation succeeds and clears everything", async () => {
    const { runId, expect: guard } = await runningScan(0)

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: null,
      currentPageNumber: 5,
      terminal: true,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("succeeded")
    const row = await readRun(runId)
    expect(row).toMatchObject({
      status: "succeeded",
      currentError: null,
      resumeCursor: null,
      progressCheckpoint: null,
    })
    expect(row.finishedAt).not.toBeNull()
  })

  test("a terminal page end with a limited conversation is partial with the sentinel", async () => {
    const { runId, expect: guard } = await runningScan(2)

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: null,
      currentPageNumber: 5,
      terminal: true,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("partial")
    expect(await readRun(runId)).toMatchObject({
      status: "partial",
      currentError: LIMITED,
      progressCheckpoint: null,
    })
  })

  test("a terminal page end clears a transient error left by an earlier failed read", async () => {
    const { runId, expect: guard } = await runningScan(0, "providerRetryable")

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: null,
      currentPageNumber: 5,
      terminal: true,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("succeeded")
    expect(await readRun(runId)).toMatchObject({
      status: "succeeded",
      currentError: null,
    })
  })

  test("a terminal page end with limited coverage replaces a transient error with the sentinel", async () => {
    const { runId, expect: guard } = await runningScan(1, "providerRetryable")

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: null,
      currentPageNumber: 5,
      terminal: true,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("partial")
    expect(await readRun(runId)).toMatchObject({
      status: "partial",
      currentError: LIMITED,
    })
  })

  test("a non-terminal page end clears a transient error and keeps the run going", async () => {
    const { runId, expect: guard } = await runningScan(0, "providerRetryable")

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: "next",
      currentPageNumber: 2,
      terminal: false,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBe("running")
    expect(await readRun(runId)).toMatchObject({
      status: "running",
      currentError: null,
    })
  })

  test("a page end from a taken-over claim or a cancelled run writes nothing", async () => {
    const { runId, expect: guard } = await runningScan()
    await repository.cancelActiveContactScanRuns({
      channel: "messenger",
      integrationId: (await readRun(runId)).integrationId,
      currentError: "cancelled",
    })

    const status = await repository.completeContactScanPage({
      runId,
      expect: guard,
      resumeCursor: "late",
      currentPageNumber: 9,
      terminal: true,
      limitedCoverageError: LIMITED,
    })

    expect(status).toBeNull()
    expect(await readRun(runId)).toMatchObject({
      status: "partial",
      currentError: "cancelled",
      currentPageNumber: 0,
    })
  })

  test("lockContactScanRun answers only the claim holder", async () => {
    const { runId, expect: guard } = await runningScan()

    const held = await db.transaction((tx) =>
      repository.lockContactScanRun({ runId, expect: guard, tx }),
    )
    const stranger = await db.transaction((tx) =>
      repository.lockContactScanRun({
        runId,
        expect: { status: "running", claimToken: "someone-else" },
        tx,
      }),
    )

    expect(held?.progressCheckpoint).toEqual(checkpoint)
    expect(stranger).toBeNull()
  })

  test("lockContactScanRun never returns a coexist run", async () => {
    const coexist = await repository.createRun({
      workspaceId,
      integrationId: createId(),
      channel: "messenger",
      triggerSource: "manual",
    })

    const locked = await db.transaction((tx) =>
      repository.lockContactScanRun({
        runId: coexist.id,
        expect: { status: "init" },
        tx,
      }),
    )

    expect(locked).toBeNull()
  })

  describe("every terminal path clears the batch", () => {
    test.each([
      ["markSucceeded", "succeeded"],
      ["markPartial", "partial"],
      ["markFailed", "failed"],
    ] as const)("%s", async (method, status) => {
      const { runId, expect: guard } = await runningScan()

      await repository[method]({
        runId,
        currentError: "x",
        expect: guard,
      })

      expect(await readRun(runId)).toMatchObject({
        status,
        progressCheckpoint: null,
        resumeCursor: null,
      })
    })

    test("a cancel (and the disconnect teardown that uses it)", async () => {
      const { runId } = await runningScan()

      await repository.cancelActiveContactScanRuns({
        channel: "messenger",
        integrationId: (await readRun(runId)).integrationId,
        currentError: "cancelled",
      })

      expect(await readRun(runId)).toMatchObject({
        status: "partial",
        progressCheckpoint: null,
      })
    })

    test("the retry that has no attempt left", async () => {
      const { runId, expect: guard } = await runningScan()
      await repository.updateProgress({
        runId,
        fields: { attempts: 5 },
        expect: guard,
      })

      const outcome = await repository.retryOrFailContactScanRun({
        runId,
        maxAttempts: 5,
        retryError: "retry",
        exhaustedError: "maxAttempts",
        expect: guard,
      })

      expect(outcome).toBe("failed")
      expect((await readRun(runId)).progressCheckpoint).toBeNull()
    })

    test("a retry that still has attempts keeps the batch", async () => {
      const { runId, expect: guard } = await runningScan()

      const outcome = await repository.retryOrFailContactScanRun({
        runId,
        maxAttempts: 5,
        retryError: "retry",
        exhaustedError: "maxAttempts",
        expect: guard,
      })

      expect(outcome).toBe("retry")
      expect((await readRun(runId)).progressCheckpoint).toEqual(checkpoint)
    })

    test("the max-attempts sweep", async () => {
      const { runId } = await runningScan()
      await db
        .update(coexistSyncRunModel)
        .set({ attempts: 9, lastHeartbeatAt: new Date(Date.now() - 3_600_000) })
        .where(eq(coexistSyncRunModel.id, runId))

      await repository.markMaxAttemptsFailed({
        type: "contact_scan",
        maxAttempts: 5,
      })

      expect(await readRun(runId)).toMatchObject({
        status: "failed",
        progressCheckpoint: null,
      })
    })
  })
})
