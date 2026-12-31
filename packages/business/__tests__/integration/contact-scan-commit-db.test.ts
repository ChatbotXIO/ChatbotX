// @vitest-environment node

/**
 * `contactScanService.commitScanItem` / `markScanItemsDone` / `completePage` on a
 * real Postgres: the contact fill, the counters and the batch move together or
 * not at all, and only the claim holder of a live scan can write. Commits for
 * real; each test deletes what it made. Skipped unless `DATABASE_URL` points at
 * a reachable database.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  coexistSyncRunModel,
  contactInboxModel,
  contactModel,
  inboxModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

vi.hoisted(() => {
  process.env.DATABASE_POOL_MAX ??= "2"
})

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

const { contactScanService } = await import("../../src/contact-scan/service")
const { coexistSyncRunRepository } = await import(
  "@chatbotx.io/database/repositories"
)

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("scan item commit", () => {
  const suffix = `${Date.now()}-${Math.random()}`
  let userId: string
  let workspaceId: string
  let inboxId: string
  let otherInboxId: string
  let otherWorkspaceId: string
  let otherUserId: string

  const newInbox = async (workspace: string, name: string) => {
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        name,
        channel: "messenger",
        sourceId: `${name}-${suffix}`,
        workspaceId: workspace,
      })
      .returning({ id: inboxModel.id })
    return inbox.id
  }

  const newContactInbox = async (
    workspace: string,
    inbox: string,
    contact: Partial<typeof contactModel.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace, ...contact })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        originalContactId: row.id,
        contactId: row.id,
        inboxId: inbox,
        channel: "messenger",
        source: "messenger",
        sourceId: `src-${row.id}`,
      })
      .returning({ id: contactInboxModel.id })
    return { contactId: row.id, contactInboxId: contactInbox.id }
  }

  const contactOf = async (id: string) =>
    await db.query.contactModel.findFirst({
      where: { id },
      columns: { phoneNumber: true, email: true },
    })

  const runOf = async (id: string) => {
    const [row] = await db
      .select()
      .from(coexistSyncRunModel)
      .where(eq(coexistSyncRunModel.id, id))
    return row
  }

  /** The participant a batch item stands for (the contact inbox's `sourceId`). */
  const sourceOf = (runId: string, conversationId: string) =>
    `src-${runId}-${conversationId}`

  /** A claimed scan holding a batch of the given conversations. */
  const runningScan = async (conversationIds: string[]) => {
    const run = await coexistSyncRunRepository.createContactScanRun({
      workspaceId,
      integrationId: `${Math.floor(Math.random() * 1e12)}`,
      channel: "messenger",
      requestedByUserId: null,
      scanFromAt: new Date(Date.now() - 3_600_000),
      triggerSource: "test",
    })
    const runId = run?.id as string
    const claimed = await coexistSyncRunRepository.claimContactScanRun({
      runId,
    })
    const expectGuard = {
      status: "running" as const,
      claimToken: claimed?.claimToken,
    }
    await coexistSyncRunRepository.enableContactScanDiscovery({
      runId,
      expect: expectGuard,
    })
    await coexistSyncRunRepository.updateProgress({
      runId,
      fields: {
        progressCheckpoint: {
          v: 1,
          discoveryRequests: 3,
          batch: {
            pageNumber: 1,
            nextCursor: "next",
            oldestUpdatedAt: null,
            stopAll: false,
            imported: true,
            items: conversationIds.map((conversationId) => ({
              conversationId,
              sourceId: sourceOf(runId, conversationId),
              updatedAt: "2026-12-01T00:00:00.000Z",
              contact: {
                sourceId: sourceOf(runId, conversationId),
                firstName: "Name",
              },
              contactInboxId: `ci-${conversationId}`,
              messageCursor: "m2",
              seenCursors: ["m2"],
              done: false,
            })),
          },
        },
      },
      expect: expectGuard,
    })
    return { runId, expect: expectGuard }
  }

  const commit = async (
    scan: {
      runId: string
      expect: { status: "running"; claimToken?: string | null }
    },
    contactInboxId: string,
    conversationId: string,
    overrides: {
      found?: { phoneNumber?: string; email?: string }
      coverageLimited?: boolean
      discoveryRequests?: number
      /** Leave the contact inbox as it is: another participant than the item's. */
      otherParticipant?: boolean
    } = {},
  ) => {
    if (!overrides.otherParticipant) {
      // The contact inbox is the participant of this conversation.
      await db
        .update(contactInboxModel)
        .set({ sourceId: sourceOf(scan.runId, conversationId) })
        .where(eq(contactInboxModel.id, contactInboxId))
    }
    return await contactScanService.commitScanItem({
      runId: scan.runId,
      expect: scan.expect,
      workspaceId,
      inboxId,
      contactInboxId,
      conversationId,
      found: overrides.found ?? {
        phoneNumber: "+84912345678",
        email: "a@b.co",
      },
      coverageLimited: overrides.coverageLimited ?? false,
      discoveryRequests: overrides.discoveryRequests ?? 0,
    })
  }

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `scan-commit-${suffix}@example.test` })
      .returning({ id: userModel.id })
    userId = owner.id
    const [other] = await db
      .insert(userModel)
      .values({ email: `scan-commit-other-${suffix}@example.test` })
      .returning({ id: userModel.id })
    otherUserId = other.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "scan-commit", ownerId: userId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [otherWorkspace] = await db
      .insert(workspaceModel)
      .values({ name: "scan-commit-other", ownerId: otherUserId })
      .returning({ id: workspaceModel.id })
    otherWorkspaceId = otherWorkspace.id
    inboxId = await newInbox(workspaceId, "scan-a")
    otherInboxId = await newInbox(workspaceId, "scan-b")
  })

  afterAll(async () => {
    await db
      .delete(coexistSyncRunModel)
      .where(eq(coexistSyncRunModel.workspaceId, workspaceId))
    await db.execute(
      sql`DELETE FROM "ContactInfoCapture" WHERE "workspaceId" IN (${workspaceId}::bigint, ${otherWorkspaceId}::bigint)`,
    )
    for (const id of [workspaceId, otherWorkspaceId]) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
    }
    for (const id of [userId, otherUserId]) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  test("fills the empty contact, counts it and marks the item done in one commit", async () => {
    const scan = await runningScan(["c1", "c2"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )

    const result = await commit(scan, contactInboxId, "c1")

    expect(result).toBe(true)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: "+84912345678",
      email: "a@b.co",
    })
    const run = await runOf(scan.runId)
    expect(run).toMatchObject({
      currentScan: 1,
      phoneFilledCount: 1,
      emailFilledCount: 1,
      limitedCoverageCount: 0,
      attempts: 1,
    })
    expect(run.progressCheckpoint?.batch?.items.map((i) => i.done)).toEqual([
      true,
      false,
    ])
    expect(run.progressCheckpoint?.discoveryRequests).toBe(3)
  })

  test("through the real stored checkpoint, the other items keep their contact and contact inbox, the finished one keeps only its identity, and the request count is stored", async () => {
    const scan = await runningScan(["c1", "c2"])
    const { contactInboxId } = await newContactInbox(workspaceId, inboxId)

    await commit(scan, contactInboxId, "c1", { discoveryRequests: 11 })

    const stored = (await runOf(scan.runId)).progressCheckpoint
    expect(stored?.discoveryRequests).toBe(11)
    const [finished, open] = stored?.batch?.items ?? []
    expect(finished).toEqual({
      conversationId: "c1",
      sourceId: sourceOf(scan.runId, "c1"),
      updatedAt: "2026-12-01T00:00:00.000Z",
      done: true,
    })
    expect(open).toMatchObject({
      conversationId: "c2",
      contact: { sourceId: sourceOf(scan.runId, "c2"), firstName: "Name" },
      contactInboxId: "ci-c2",
      messageCursor: "m2",
      seenCursors: ["m2"],
      done: false,
    })
  })

  test("marking items done keeps the open items' contact and contact inbox in the stored checkpoint", async () => {
    const scan = await runningScan(["c1", "c2"])

    await contactScanService.markScanItemsDone({
      runId: scan.runId,
      expect: scan.expect,
      conversationIds: ["c1"],
    })

    const items =
      (await runOf(scan.runId)).progressCheckpoint?.batch?.items ?? []
    expect(items[0]).toEqual({
      conversationId: "c1",
      sourceId: sourceOf(scan.runId, "c1"),
      updatedAt: "2026-12-01T00:00:00.000Z",
      done: true,
    })
    expect(items[1]).toMatchObject({
      contact: { firstName: "Name" },
      contactInboxId: "ci-c2",
    })
  })

  test("a replayed item counts once", async () => {
    const scan = await runningScan(["c1"])
    const { contactInboxId } = await newContactInbox(workspaceId, inboxId)

    await commit(scan, contactInboxId, "c1")
    const replay = await commit(scan, contactInboxId, "c1")

    expect(replay).toBe(true)
    expect(await runOf(scan.runId)).toMatchObject({
      currentScan: 1,
      phoneFilledCount: 1,
      emailFilledCount: 1,
    })
  })

  test("a cleared phone is not filled but the email still is, and counts say so", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
      {
        phoneNumberClearedAt: new Date(),
      },
    )

    const result = await commit(scan, contactInboxId, "c1")

    expect(result).toBe(true)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: "a@b.co",
    })
    expect(await runOf(scan.runId)).toMatchObject({
      phoneFilledCount: 0,
      emailFilledCount: 1,
    })
  })

  test("a limited conversation is counted once, even with nothing found", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )

    const result = await commit(scan, contactInboxId, "c1", {
      found: {},
      coverageLimited: true,
    })

    expect(result).toBe(true)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    expect(await runOf(scan.runId)).toMatchObject({
      currentScan: 1,
      limitedCoverageCount: 1,
    })
  })

  test("a contact inbox of the same inbox but another participant writes no contact", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )

    const result = await commit(scan, contactInboxId, "c1", {
      otherParticipant: true,
    })

    expect(result).toBe(true)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    expect(await runOf(scan.runId)).toMatchObject({
      phoneFilledCount: 0,
      emailFilledCount: 0,
    })
  })

  test("a contact inbox of another inbox writes no contact", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      otherInboxId,
    )

    const result = await commit(scan, contactInboxId, "c1")

    expect(result).toBe(true)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    expect(await runOf(scan.runId)).toMatchObject({
      phoneFilledCount: 0,
      emailFilledCount: 0,
    })
  })

  test("a contact of another workspace writes no contact", async () => {
    const scan = await runningScan(["c1"])
    const foreignInbox = await newInbox(otherWorkspaceId, "scan-foreign")
    const { contactId, contactInboxId } = await newContactInbox(
      otherWorkspaceId,
      foreignInbox,
    )

    await commit(scan, contactInboxId, "c1")

    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
  })

  test("a taken-over claim writes nothing: no contact, no counters, no item", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )
    // Another worker claims the run: the token changes.
    await db
      .update(coexistSyncRunModel)
      .set({ claimToken: "another-worker" })
      .where(eq(coexistSyncRunModel.id, scan.runId))

    const result = await commit(scan, contactInboxId, "c1")

    expect(result).toBe(false)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    const run = await runOf(scan.runId)
    expect(run).toMatchObject({ currentScan: 0, phoneFilledCount: 0 })
    expect(run.progressCheckpoint?.batch?.items[0]?.done).toBe(false)
  })

  test("a cancelled run writes nothing", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )
    await coexistSyncRunRepository.cancelActiveContactScanRuns({
      channel: "messenger",
      integrationId: (await runOf(scan.runId)).integrationId,
      currentError: "cancelled",
    })

    const result = await commit(scan, contactInboxId, "c1")

    expect(result).toBe(false)
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    expect(await runOf(scan.runId)).toMatchObject({
      status: "partial",
      currentScan: 0,
      progressCheckpoint: null,
    })
  })

  test("a failure after the real contact update rolls back the contact, the counters and the item; a retry fills and counts exactly once", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )
    // The run write comes AFTER the contact update inside the commit
    // transaction: failing it once leaves the update to be rolled back.
    const realIncrement = coexistSyncRunRepository.incrementProgress.bind(
      coexistSyncRunRepository,
    )
    const failing = vi
      .spyOn(coexistSyncRunRepository, "incrementProgress")
      .mockImplementationOnce(() => Promise.reject(new Error("db down")))

    await expect(commit(scan, contactInboxId, "c1")).rejects.toThrow("db down")

    expect(failing).toHaveBeenCalledOnce()
    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    const rolledBack = await runOf(scan.runId)
    expect(rolledBack).toMatchObject({
      currentScan: 0,
      phoneFilledCount: 0,
      emailFilledCount: 0,
      limitedCoverageCount: 0,
    })
    expect(rolledBack.progressCheckpoint?.batch?.items[0]?.done).toBe(false)

    failing.mockImplementation(realIncrement)
    expect(await commit(scan, contactInboxId, "c1")).toBe(true)

    expect(await contactOf(contactId)).toEqual({
      phoneNumber: "+84912345678",
      email: "a@b.co",
    })
    const retried = await runOf(scan.runId)
    expect(retried).toMatchObject({
      currentScan: 1,
      phoneFilledCount: 1,
      emailFilledCount: 1,
    })
    expect(retried.progressCheckpoint?.batch?.items[0]?.done).toBe(true)
    failing.mockRestore()
  })

  test("a conversation outside the batch is refused before any contact write", async () => {
    const scan = await runningScan(["c1"])
    const { contactId, contactInboxId } = await newContactInbox(
      workspaceId,
      inboxId,
    )

    await expect(
      commit(scan, contactInboxId, "not-in-batch"),
    ).rejects.toMatchObject({ code: "contactScanItemUnknown" })

    expect(await contactOf(contactId)).toEqual({
      phoneNumber: null,
      email: null,
    })
    expect(await runOf(scan.runId)).toMatchObject({ currentScan: 0 })
  })

  test("items marked done as not read count toward limited coverage, once each", async () => {
    const scan = await runningScan(["c1", "c2"])

    for (const conversationIds of [["c1", "c2"], ["c2"]]) {
      await contactScanService.markScanItemsDone({
        runId: scan.runId,
        expect: scan.expect,
        conversationIds,
        coverageLimited: true,
      })
    }

    expect(await runOf(scan.runId)).toMatchObject({
      currentScan: 2,
      limitedCoverageCount: 2,
    })
  })

  test("items with nothing to fill are marked done in one write, each counted once", async () => {
    const scan = await runningScan(["c1", "c2", "c3"])

    expect(
      await contactScanService.markScanItemsDone({
        runId: scan.runId,
        expect: scan.expect,
        conversationIds: ["c1", "c2"],
      }),
    ).toBe(true)
    expect(
      await contactScanService.markScanItemsDone({
        runId: scan.runId,
        expect: scan.expect,
        conversationIds: ["c2", "c3"],
      }),
    ).toBe(true)

    const run = await runOf(scan.runId)
    expect(run.currentScan).toBe(3)
    expect(run.progressCheckpoint?.batch?.items.every((i) => i.done)).toBe(true)
  })

  test("marking done from a taken-over claim writes nothing", async () => {
    const scan = await runningScan(["c1"])
    await db
      .update(coexistSyncRunModel)
      .set({ claimToken: "another-worker" })
      .where(eq(coexistSyncRunModel.id, scan.runId))

    expect(
      await contactScanService.markScanItemsDone({
        runId: scan.runId,
        expect: scan.expect,
        conversationIds: ["c1"],
      }),
    ).toBe(false)
    expect(await runOf(scan.runId)).toMatchObject({ currentScan: 0 })
  })

  test("the page end ends the run from the counters: partial when any thread was limited", async () => {
    const scan = await runningScan(["c1"])
    const { contactInboxId } = await newContactInbox(workspaceId, inboxId)
    await commit(scan, contactInboxId, "c1", { coverageLimited: true })

    const status = await contactScanService.completePage({
      runId: scan.runId,
      expect: scan.expect,
      resumeCursor: null,
      currentPageNumber: 1,
      terminal: true,
    })

    expect(status).toBe("partial")
    expect(await runOf(scan.runId)).toMatchObject({
      status: "partial",
      currentError: "limitedCoverage",
      progressCheckpoint: null,
    })
  })

  test("the page end succeeds a run with no limited conversation", async () => {
    const scan = await runningScan(["c1"])
    const { contactInboxId } = await newContactInbox(workspaceId, inboxId)
    await commit(scan, contactInboxId, "c1")

    const status = await contactScanService.completePage({
      runId: scan.runId,
      expect: scan.expect,
      resumeCursor: null,
      currentPageNumber: 1,
      terminal: true,
    })

    expect(status).toBe("succeeded")
  })
})
