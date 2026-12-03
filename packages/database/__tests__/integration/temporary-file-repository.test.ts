// @vitest-environment node

/**
 * `temporaryFileRepository` against a real Postgres: the compare-and-
 * set transitions, the unique `(workspaceId, purpose, destinationScopeKey, destinationName)` index, the
 * admission counts, the bounded keyset sweeps, the storage-clean delete guard
 * and the workspace / inbox cascade. Needs the
 * `temporary_file_and_thread_recovery` migration applied.
 *
 * Every test seeds its own fixture inside a transaction that is always rolled
 * back. A statement that must fail runs in a nested transaction (savepoint) so
 * the outer transaction stays usable.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { temporaryFileRepository as repository } from "../../src/repositories/temporary-file"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import type { TemporaryFileModel } from "../../src/types"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const UNIQUE_VIOLATION = "23505"
const CHECK_VIOLATION = "23514"
const PURPOSE = "metaBusinessAgentKnowledge"
const HOUR_MS = 60 * 60 * 1000
const NOW = new Date("2026-12-01T12:00:00.000Z")
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS)

/** Thrown at the end of a fixture transaction so it never commits. */
class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

type Fixture = {
  workspaceId: string
  otherWorkspaceId: string
  inboxId: string
  otherInboxId: string
  foreignInboxId: string
}

let sequence = 0

const seedWorkspace = async (tx: DatabaseClient, inboxSuffixes: string[]) => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `eafu-${Date.now()}-${++sequence}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "eafu", ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  const inboxes = await tx
    .insert(schema.inboxModel)
    .values(
      inboxSuffixes.map((suffix) => ({
        name: `eafu-inbox-${suffix}`,
        channel: "whatsapp" as const,
        sourceId: `eafu-phone-${Date.now()}-${++sequence}`,
        workspaceId: workspace.id,
      })),
    )
    .returning({ id: schema.inboxModel.id })
  return { workspaceId: workspace.id, inboxIds: inboxes.map((row) => row.id) }
}

const seedFixture = async (tx: DatabaseClient): Promise<Fixture> => {
  const main = await seedWorkspace(tx, ["a", "b"])
  const other = await seedWorkspace(tx, ["c"])
  return {
    workspaceId: main.workspaceId,
    otherWorkspaceId: other.workspaceId,
    inboxId: main.inboxIds[0],
    otherInboxId: main.inboxIds[1],
    foreignInboxId: other.inboxIds[0],
  }
}

const insertAwaiting = (
  tx: DatabaseClient,
  fixture: Fixture,
  overrides: Partial<{
    inboxId: string | null
    workspaceId: string
    destinationScopeKey: string | null
    destinationName: string | null
    storagePath: string
    presignExpiresAt: Date
    nextActionAt: Date
  }> = {},
) => {
  const workspaceId = overrides.workspaceId ?? fixture.workspaceId
  const hasName = overrides.destinationName !== null
  return repository.insertAwaiting(
    {
      workspaceId,
      inboxId:
        overrides.inboxId === null
          ? null
          : (overrides.inboxId ?? fixture.inboxId),
      createdByUserId: null,
      purpose: PURPOSE,
      storagePath:
        overrides.storagePath ??
        `temporary-files/${workspaceId}/${PURPOSE}/${++sequence}`,
      originalFileName: "Price list.pdf",
      mimeType: "application/pdf",
      sizeBytes: "1024",
      presignExpiresAt: overrides.presignExpiresAt ?? hoursAgo(-1),
      storageFinalizeAfter: overrides.presignExpiresAt ?? hoursAgo(-1),
      nextActionAt: overrides.nextActionAt ?? hoursAgo(-2),
      destinationScopeKey: hasName
        ? (overrides.destinationScopeKey ?? "phone-1")
        : null,
      destinationName: hasName
        ? (overrides.destinationName ?? `price-list-${++sequence}.pdf`)
        : null,
    },
    tx,
  )
}

/** Writes columns the repository does not expose (timestamps, deletion marks). */
const patchRow = async (
  tx: DatabaseClient,
  id: string,
  values: Partial<typeof schema.temporaryFileModel.$inferInsert>,
) => {
  await tx
    .update(schema.temporaryFileModel)
    .set(values)
    .where(eq(schema.temporaryFileModel.id, id))
}

const ids = (rows: TemporaryFileModel[]) => rows.map((row) => row.id)

describe.skipIf(!databaseUrl)(
  "temporaryFileRepository against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (fn: (tx: DatabaseClient, fixture: Fixture) => Promise<void>) =>
      withRolledBackTransaction(createDatabase(client), async (tx) => {
        await fn(tx, await seedFixture(tx))
      })

    test("insertAwaiting starts at awaitingUpload, revision 0, generation 0 with an empty metadata", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        expect(row).toMatchObject({
          status: "awaitingUpload",
          revision: 0,
          enqueueGeneration: 0,
          purpose: PURPOSE,
          sizeBytes: "1024",
          storageETag: null,
          externalId: null,
          storageDeletedAt: null,
          deleteAfterAt: null,
          metadata: {},
        })
      }))

    test("the column defaults hold in the database, not only in the schema", () =>
      run(async (tx, fixture) => {
        const [row] = await tx
          .insert(schema.temporaryFileModel)
          .values({
            workspaceId: fixture.workspaceId,
            purpose: PURPOSE,
            storagePath: `temporary-files/defaults/${++sequence}`,
            originalFileName: "a.pdf",
            mimeType: "application/pdf",
            sizeBytes: "1",
            presignExpiresAt: NOW,
            storageFinalizeAfter: NOW,
          })
          .returning()

        expect(row).toMatchObject({
          status: "awaitingUpload",
          revision: 0,
          enqueueGeneration: 0,
          metadata: {},
        })
      }))

    test("a second file with the same workspace, purpose, scope and name violates the unique index, whatever its inbox", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture, { destinationName: "same.pdf" })

        await expect(
          tx.transaction((nested) =>
            insertAwaiting(nested, fixture, {
              inboxId: fixture.otherInboxId,
              destinationName: "same.pdf",
            }),
          ),
        ).rejects.toMatchObject({ cause: { code: UNIQUE_VIOLATION } })
        // Another scope (another number) is a different key.
        await expect(
          insertAwaiting(tx, fixture, {
            destinationScopeKey: "phone-2",
            destinationName: "same.pdf",
          }),
        ).resolves.toMatchObject({ status: "awaitingUpload" })
      }))

    test("the storage path is unique", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture, {
          storagePath: "temporary-files/x/1",
        })

        await expect(
          tx.transaction((nested) =>
            insertAwaiting(nested, fixture, {
              storagePath: "temporary-files/x/1",
            }),
          ),
        ).rejects.toMatchObject({ cause: { code: UNIQUE_VIOLATION } })
      }))

    test("a file without a destination name is outside the unique index; a scope without a name is refused", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture, { destinationName: null })
        await expect(
          insertAwaiting(tx, fixture, { destinationName: null }),
        ).resolves.toMatchObject({ destinationName: null })

        await expect(
          tx.transaction((nested) =>
            nested.insert(schema.temporaryFileModel).values({
              workspaceId: fixture.workspaceId,
              purpose: PURPOSE,
              storagePath: `temporary-files/pair/${++sequence}`,
              originalFileName: "a.pdf",
              mimeType: "application/pdf",
              sizeBytes: "1",
              presignExpiresAt: NOW,
              storageFinalizeAfter: NOW,
              destinationScopeKey: "phone-1",
            }),
          ),
        ).rejects.toMatchObject({ cause: { code: CHECK_VIOLATION } })
      }))

    test("negative sizes, revisions and generations are refused", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        for (const values of [
          { sizeBytes: "-1" },
          { revision: -1 },
          { enqueueGeneration: -1 },
        ]) {
          await expect(
            tx.transaction((nested) =>
              nested
                .update(schema.temporaryFileModel)
                .set(values)
                .where(eq(schema.temporaryFileModel.id, row.id)),
            ),
          ).rejects.toMatchObject({ cause: { code: CHECK_VIOLATION } })
        }
      }))

    test("findByExternalId finds the upload of a destination file, scoped to the workspace and inbox", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        await patchRow(tx, row.id, { externalId: "file-1" })
        const scope = {
          purpose: PURPOSE,
          workspaceId: fixture.workspaceId,
          inboxId: fixture.inboxId,
          externalId: "file-1",
        }

        await expect(
          repository.findByExternalId(scope, tx),
        ).resolves.toMatchObject({ id: row.id })
        await expect(
          repository.findByExternalId(
            { ...scope, inboxId: fixture.otherInboxId },
            tx,
          ),
        ).resolves.toBeNull()
        await expect(
          repository.findByExternalId(
            { ...scope, workspaceId: fixture.otherWorkspaceId },
            tx,
          ),
        ).resolves.toBeNull()
        await expect(
          repository.findByExternalId({ ...scope, externalId: "x" }, tx),
        ).resolves.toBeNull()
      }))

    test("findById is scoped to the workspace and the inbox", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const scope = {
          id: row.id,
          workspaceId: fixture.workspaceId,
          inboxId: fixture.inboxId,
        }

        expect((await repository.findById(scope, tx))?.id).toBe(row.id)
        expect(
          await repository.findById(
            { ...scope, workspaceId: fixture.otherWorkspaceId },
            tx,
          ),
        ).toBeNull()
        expect(
          await repository.findById(
            { ...scope, inboxId: fixture.otherInboxId },
            tx,
          ),
        ).toBeNull()
      }))

    test("findById without an inbox finds a workspace-scoped file by workspace and id", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture, { inboxId: null })

        expect(
          (
            await repository.findById(
              { id: row.id, workspaceId: fixture.workspaceId },
              tx,
            )
          )?.id,
        ).toBe(row.id)
        expect(
          await repository.findById(
            { id: row.id, workspaceId: fixture.otherWorkspaceId },
            tx,
          ),
        ).toBeNull()
        expect(
          await repository.findById(
            {
              id: row.id,
              workspaceId: fixture.workspaceId,
              inboxId: fixture.inboxId,
            },
            tx,
          ),
        ).toBeNull()
      }))

    test("transition applies the patch to the winner and returns null to the loser", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        const winner = await repository.transition(
          {
            from: row,
            patch: {
              status: "queued",
              revision: 1,
              storageETag: "etag-1",
            },
          },
          tx,
        )
        const loser = await repository.transition(
          { from: row, patch: { status: "failed", revision: 1 } },
          tx,
        )

        expect(winner).toMatchObject({
          status: "queued",
          revision: 1,
          storageETag: "etag-1",
        })
        expect(loser).toBeNull()
      }))

    test("transition rejects a stale revision even when the status matches", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        await repository.transition(
          {
            from: row,
            patch: { status: "awaitingUpload", revision: 1 },
          },
          tx,
        )

        const stale = await repository.transition(
          { from: row, patch: { status: "queued", revision: 1 } },
          tx,
        )

        expect(stale).toBeNull()
      }))

    test("transition rejects the wrong status even when the revision matches", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        const wrongStatus = await repository.transition(
          {
            from: { ...row, status: "queued" },
            patch: { status: "processing", revision: 1 },
          },
          tx,
        )

        expect(wrongStatus).toBeNull()
      }))

    test("transition keeps fields the patch leaves undefined", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const queued = await repository.transition(
          {
            from: row,
            patch: {
              status: "queued",
              revision: 1,
              storageETag: "etag-1",
            },
          },
          tx,
        )

        const claimed = await repository.transition(
          {
            from: queued as TemporaryFileModel,
            patch: {
              status: "processing",
              revision: 2,
              leaseExpiresAt: hoursAgo(-1),
            },
          },
          tx,
        )

        expect(claimed).toMatchObject({
          status: "processing",
          storageETag: "etag-1",
        })
        expect(claimed?.leaseExpiresAt).toEqual(hoursAgo(-1))
      }))

    test("bumpEnqueueGeneration adds one only at the expected version", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        const nextActionAt = hoursAgo(-3)

        const bumped = await repository.bumpEnqueueGeneration(
          { from: row, nextActionAt },
          tx,
        )
        const stale = await repository.bumpEnqueueGeneration(
          { from: { ...row, revision: 9 }, nextActionAt },
          tx,
        )

        const secondFromSameSnapshot = await repository.bumpEnqueueGeneration(
          { from: row, nextActionAt },
          tx,
        )

        expect(secondFromSameSnapshot).toBeNull()
        expect(bumped).toMatchObject({
          enqueueGeneration: 1,
          revision: 0,
          status: "awaitingUpload",
          nextActionAt,
        })
        expect(stale).toBeNull()
      }))

    test("a claim and a failure from the same version cannot both win", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const queued = (await repository.transition(
          { from: row, patch: { status: "queued", revision: 1 } },
          tx,
        )) as TemporaryFileModel

        const [claimed, failed] = await Promise.all([
          repository.transition(
            { from: queued, patch: { status: "processing", revision: 2 } },
            tx,
          ),
          repository.transition(
            { from: queued, patch: { status: "failed", revision: 2 } },
            tx,
          ),
        ])

        expect(
          [claimed, failed].filter((entry) => entry !== null),
        ).toHaveLength(1)
      }))

    test("a recovery snapshot taken before a retry's requeue cannot bump the generation", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const snapshot = (await repository.transition(
          { from: row, patch: { status: "queued", revision: 1 } },
          tx,
        )) as TemporaryFileModel
        const processing = (await repository.transition(
          { from: snapshot, patch: { status: "processing", revision: 2 } },
          tx,
        )) as TemporaryFileModel
        const requeued = await repository.transition(
          { from: processing, patch: { status: "queued", revision: 3 } },
          tx,
        )

        const bumped = await repository.bumpEnqueueGeneration(
          { from: snapshot, nextActionAt: hoursAgo(-1) },
          tx,
        )

        expect(requeued?.status).toBe("queued")
        expect(bumped).toBeNull()
        expect(requeued?.enqueueGeneration).toBe(0)
      }))

    test("a postpone from a version a claim has since moved on loses; the claim wins", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const queued = (await repository.transition(
          { from: row, patch: { status: "queued", revision: 1 } },
          tx,
        )) as TemporaryFileModel

        const claimed = await repository.transition(
          { from: queued, patch: { status: "processing", revision: 2 } },
          tx,
        )
        const postponed = await repository.postponeNextAction(
          { from: queued, nextActionAt: hoursAgo(-1) },
          tx,
        )

        expect(claimed?.status).toBe("processing")
        expect(postponed).toBe(false)
      }))

    test("a postpone does not take the version a job holds: the claim from that version still wins", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        const queued = (await repository.transition(
          { from: row, patch: { status: "queued", revision: 1 } },
          tx,
        )) as TemporaryFileModel

        await repository.postponeNextAction(
          { from: queued, nextActionAt: hoursAgo(-1) },
          tx,
        )
        const claimed = await repository.transition(
          { from: queued, patch: { status: "processing", revision: 2 } },
          tx,
        )

        expect(claimed?.status).toBe("processing")
      }))

    test("countUnfinished counts only unfinished rows, per inbox and per workspace", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture)
        const queued = await insertAwaiting(tx, fixture)
        const done = await insertAwaiting(tx, fixture)
        const otherInbox = await insertAwaiting(tx, fixture, {
          inboxId: fixture.otherInboxId,
        })
        await insertAwaiting(tx, fixture, {
          workspaceId: fixture.otherWorkspaceId,
          inboxId: fixture.foreignInboxId,
        })
        await patchRow(tx, queued.id, { status: "queued" })
        await patchRow(tx, done.id, { status: "succeeded" })
        await patchRow(tx, otherInbox.id, { status: "processing" })

        expect(
          await repository.countUnfinished(
            {
              purpose: PURPOSE,
              workspaceId: fixture.workspaceId,
              inboxId: fixture.inboxId,
            },
            tx,
          ),
        ).toEqual({ inbox: 2, workspace: 3 })
      }))

    test("listDue returns one bounded page in (deadline, id) order and continues by the cursor", () =>
      run(async (tx, fixture) => {
        const rows: TemporaryFileModel[] = []
        for (const minutesAgo of [50, 40, 30, 20]) {
          rows.push(
            await insertAwaiting(tx, fixture, {
              nextActionAt: new Date(NOW.getTime() - minutesAgo * 60_000),
            }),
          )
        }
        await insertAwaiting(tx, fixture, {
          nextActionAt: new Date(NOW.getTime() + 60_000),
        })
        const own = (list: TemporaryFileModel[]) =>
          list.filter((row) => row.workspaceId === fixture.workspaceId)

        const first = await repository.listDue({ now: NOW, limit: 3 }, tx)
        const second = await repository.listDue(
          { now: NOW, limit: 3, after: first.next },
          tx,
        )

        expect(first.rows.length).toBeLessThanOrEqual(3)
        expect(first.next).toBeDefined()
        // Only this fixture's rows are due in the rolled-back transaction, plus any
        // other due rows of the database: assert order and non-overlap instead.
        expect(
          [...first.rows, ...second.rows].every(
            (row, index, all) =>
              index === 0 ||
              (all[index - 1].nextActionAt as Date) <=
                (row.nextActionAt as Date),
          ),
        ).toBe(true)
        expect(new Set([...ids(first.rows), ...ids(second.rows)]).size).toBe(
          first.rows.length + second.rows.length,
        )
        expect(
          own(first.rows).length + own(second.rows).length,
        ).toBeGreaterThan(0)
      }))

    test("listDue pages by (deadline, id) visit every row once and terminate, even when every row shares one deadline", () =>
      run(async (tx, fixture) => {
        const sharedDeadline = hoursAgo(5)
        const rows: TemporaryFileModel[] = []
        for (let index = 0; index < 4; index++) {
          rows.push(
            await insertAwaiting(tx, fixture, { nextActionAt: sharedDeadline }),
          )
        }
        const seen: string[] = []
        let after: Awaited<ReturnType<typeof repository.listDue>>["next"]
        for (let page = 0; page < 500; page++) {
          const result = await repository.listDue(
            { now: NOW, limit: 1, after },
            tx,
          )
          seen.push(...ids(result.rows))
          if (!result.next) {
            break
          }
          after = result.next
        }

        const own = seen.filter((id) => ids(rows).includes(id))
        expect(own).toEqual(ids(rows))
        expect(new Set(seen).size).toBe(seen.length)
      }))

    test("listDue returns only unfinished rows whose next action is due", () =>
      run(async (tx, fixture) => {
        const due = await insertAwaiting(tx, fixture, {
          nextActionAt: hoursAgo(1),
        })
        const later = await insertAwaiting(tx, fixture, {
          nextActionAt: hoursAgo(-1),
        })
        const ended = await insertAwaiting(tx, fixture, {
          nextActionAt: hoursAgo(1),
        })
        await patchRow(tx, ended.id, { status: "failed" })

        const result = await repository.listDue({ now: NOW, limit: 1000 }, tx)

        expect(ids(result.rows)).toContain(due.id)
        expect(ids(result.rows)).not.toContain(later.id)
        expect(ids(result.rows)).not.toContain(ended.id)
      }))

    test("postponeNextAction moves the due time without changing the version, and only for the version it was given", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture, {
          nextActionAt: hoursAgo(1),
        })
        const later = hoursAgo(-1)

        const moved = await repository.postponeNextAction(
          { from: row, nextActionAt: later },
          tx,
        )
        const stale = await repository.postponeNextAction(
          { from: { ...row, revision: 9 }, nextActionAt: hoursAgo(-5) },
          tx,
        )

        expect(moved).toBe(true)
        expect(stale).toBe(false)
        const stored = await repository.findById(
          { id: row.id, workspaceId: row.workspaceId },
          tx,
        )
        expect(stored).toMatchObject({
          revision: row.revision,
          status: row.status,
          nextActionAt: later,
        })
        // A row moved past `now` no longer heads the sweep.
        const due = await repository.listDue({ now: NOW, limit: 1000 }, tx)
        expect(ids(due.rows)).not.toContain(row.id)
      }))

    test("listOrphaned returns finished rows of the purposes whose inbox is gone and that have no deadline, in id order", () =>
      run(async (tx, fixture) => {
        const orphanSucceeded = await insertAwaiting(tx, fixture, {
          inboxId: null,
        })
        const orphanUnknown = await insertAwaiting(tx, fixture, {
          inboxId: null,
        })
        const orphanFailed = await insertAwaiting(tx, fixture, {
          inboxId: null,
        })
        const orphanWithDeadline = await insertAwaiting(tx, fixture, {
          inboxId: null,
        })
        const orphanRunning = await insertAwaiting(tx, fixture, {
          inboxId: null,
        })
        const inboxed = await insertAwaiting(tx, fixture)
        await patchRow(tx, orphanSucceeded.id, { status: "succeeded" })
        await patchRow(tx, orphanUnknown.id, { status: "outcomeUnknown" })
        await patchRow(tx, orphanFailed.id, {
          status: "failed",
          deleteAfterAt: hoursAgo(-1),
        })
        await patchRow(tx, orphanWithDeadline.id, {
          status: "succeeded",
          deleteAfterAt: hoursAgo(-1),
        })
        await patchRow(tx, orphanRunning.id, { status: "processing" })
        await patchRow(tx, inboxed.id, { status: "succeeded" })

        const found = await repository.listOrphaned(
          { purposes: [PURPOSE], limit: 1000 },
          tx,
        )
        const none = await repository.listOrphaned(
          { purposes: [], limit: 1000 },
          tx,
        )

        const own = found.rows.filter((row) =>
          [
            orphanSucceeded,
            orphanUnknown,
            orphanFailed,
            orphanWithDeadline,
            orphanRunning,
            inboxed,
          ].some((candidate) => candidate.id === row.id),
        )
        expect(ids(own)).toEqual([orphanSucceeded.id, orphanUnknown.id])
        expect(none.rows).toEqual([])
      }))

    test("listOrphaned pages by id and a row given a deadline leaves the list", () =>
      run(async (tx, fixture) => {
        const rows: TemporaryFileModel[] = []
        for (let index = 0; index < 3; index++) {
          const row = await insertAwaiting(tx, fixture, { inboxId: null })
          await patchRow(tx, row.id, { status: "succeeded" })
          rows.push(row)
        }

        const first = await repository.listOrphaned(
          { purposes: [PURPOSE], limit: 1000 },
          tx,
        )
        const firstOwn = ids(first.rows).filter((id) => ids(rows).includes(id))
        await repository.markRemoved(
          {
            id: rows[0].id,
            workspaceId: fixture.workspaceId,
            deleteAfterAt: NOW,
          },
          tx,
        )
        const after = await repository.listOrphaned(
          { purposes: [PURPOSE], limit: 1000 },
          tx,
        )

        expect(firstOwn).toEqual(ids(rows))
        expect(ids(after.rows)).not.toContain(rows[0].id)
        expect(ids(after.rows)).toContain(rows[1].id)
      }))

    test("countUnfinished without an inbox counts the workspace only", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture, { inboxId: null })
        await insertAwaiting(tx, fixture)

        expect(
          await repository.countUnfinished(
            { purpose: PURPOSE, workspaceId: fixture.workspaceId },
            tx,
          ),
        ).toEqual({ inbox: 0, workspace: 2 })
      }))

    test("listPendingStorageCleanup returns rows whose delete is due and whose object is not deleted", () =>
      run(async (tx, fixture) => {
        const due = await insertAwaiting(tx, fixture)
        const notDue = await insertAwaiting(tx, fixture)
        const cleaned = await insertAwaiting(tx, fixture)
        const unscheduled = await insertAwaiting(tx, fixture)
        await patchRow(tx, due.id, { storageCleanupAt: hoursAgo(1) })
        await patchRow(tx, notDue.id, { storageCleanupAt: hoursAgo(-1) })
        await patchRow(tx, cleaned.id, {
          storageCleanupAt: hoursAgo(1),
          storageDeletedAt: hoursAgo(1),
        })

        const result = await repository.listPendingStorageCleanup(
          { now: NOW, limit: 1000 },
          tx,
        )

        expect(ids(result.rows)).toContain(due.id)
        for (const excluded of [notDue, cleaned, unscheduled]) {
          expect(ids(result.rows)).not.toContain(excluded.id)
        }
      }))

    test("listDeletable returns rows whose storage is clean and whose retention has passed", () =>
      run(async (tx, fixture) => {
        const clean = { storageDeletedAt: hoursAgo(1000) }
        const expired = await insertAwaiting(tx, fixture)
        const kept = await insertAwaiting(tx, fixture)
        const notYet = await insertAwaiting(tx, fixture)
        const dirty = await insertAwaiting(tx, fixture)
        await patchRow(tx, expired.id, {
          status: "failed",
          deleteAfterAt: hoursAgo(2),
          ...clean,
        })
        // No deadline: a file still at the destination, or an unknown outcome.
        await patchRow(tx, kept.id, { status: "succeeded", ...clean })
        await patchRow(tx, notYet.id, {
          status: "failed",
          deleteAfterAt: hoursAgo(-2),
          ...clean,
        })
        await patchRow(tx, dirty.id, {
          status: "failed",
          deleteAfterAt: hoursAgo(2),
        })

        const result = await repository.listDeletable(
          { now: NOW, limit: 1000 },
          tx,
        )

        expect(ids(result.rows)).toContain(expired.id)
        for (const excluded of [kept, notYet, dirty]) {
          expect(ids(result.rows)).not.toContain(excluded.id)
        }
      }))

    test("scheduleStorageCleanup moves the next delete and does nothing once the object is gone", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        await repository.scheduleStorageCleanup({ id: row.id, at: NOW }, tx)
        await repository.markStorageDeleted({ id: row.id, deletedAt: NOW }, tx)
        await repository.scheduleStorageCleanup(
          { id: row.id, at: hoursAgo(-9) },
          tx,
        )

        const stored = await tx.query.temporaryFileModel.findFirst({
          where: { id: row.id },
        })
        expect(stored).toMatchObject({
          storageDeletedAt: NOW,
          storageCleanupAt: null,
        })
      }))

    test("markStorageDeleted keeps the first timestamp", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        await repository.markStorageDeleted({ id: row.id, deletedAt: NOW }, tx)
        await repository.markStorageDeleted(
          { id: row.id, deletedAt: hoursAgo(-5) },
          tx,
        )

        const stored = await repository.findById(
          {
            id: row.id,
            workspaceId: row.workspaceId,
            inboxId: row.inboxId as string,
          },
          tx,
        )
        expect(stored?.storageDeletedAt).toEqual(NOW)
      }))

    test("markRemoved is workspace-scoped, never moves the deadline later and merges the metadata", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)
        await patchRow(tx, row.id, { metadata: { version: 1, kept: true } })

        await repository.markRemoved(
          {
            id: row.id,
            workspaceId: fixture.otherWorkspaceId,
            deleteAfterAt: NOW,
          },
          tx,
        )
        await repository.markRemoved(
          {
            id: row.id,
            workspaceId: fixture.workspaceId,
            deleteAfterAt: NOW,
            metadata: { dismissedAt: "2026-12-01T12:00:00.000Z" },
          },
          tx,
        )
        await repository.markRemoved(
          {
            id: row.id,
            workspaceId: fixture.workspaceId,
            deleteAfterAt: hoursAgo(-5),
          },
          tx,
        )

        const stored = await tx.query.temporaryFileModel.findFirst({
          where: { id: row.id },
        })
        expect(stored?.deleteAfterAt).toEqual(NOW)
        expect(stored?.metadata).toEqual({
          version: 1,
          kept: true,
          dismissedAt: "2026-12-01T12:00:00.000Z",
        })
      }))

    test("deleteStorageCleaned refuses a row whose storage is not clean", () =>
      run(async (tx, fixture) => {
        const row = await insertAwaiting(tx, fixture)

        expect(await repository.deleteStorageCleaned(row.id, tx)).toBe(false)

        await repository.markStorageDeleted({ id: row.id, deletedAt: NOW }, tx)

        expect(await repository.deleteStorageCleaned(row.id, tx)).toBe(true)
        expect(await repository.deleteStorageCleaned(row.id, tx)).toBe(false)
      }))

    test("listByInbox is capped, newest first, and scoped to the inbox", () =>
      run(async (tx, fixture) => {
        const first = await insertAwaiting(tx, fixture)
        const second = await insertAwaiting(tx, fixture)
        await insertAwaiting(tx, fixture, { inboxId: fixture.otherInboxId })
        await patchRow(tx, first.id, { createdAt: hoursAgo(2) })
        await patchRow(tx, second.id, { createdAt: hoursAgo(1) })

        const rows = await repository.listByInbox(
          {
            purpose: PURPOSE,
            workspaceId: fixture.workspaceId,
            inboxId: fixture.inboxId,
            limit: 1,
          },
          tx,
        )

        expect(ids(rows)).toEqual([second.id])
      }))

    test("the workspace purge drain returns bounded batches of one workspace and empties it", () =>
      run(async (tx, fixture) => {
        for (let index = 0; index < 5; index++) {
          await insertAwaiting(tx, fixture)
        }
        await insertAwaiting(tx, fixture, {
          workspaceId: fixture.otherWorkspaceId,
          inboxId: fixture.foreignInboxId,
        })
        const batchSize = 2
        let drained = 0

        for (;;) {
          const batch = await repository.listWorkspaceBatch(
            { workspaceId: fixture.workspaceId, limit: batchSize },
            tx,
          )
          expect(batch.length).toBeLessThanOrEqual(batchSize)
          for (const row of batch) {
            await repository.deleteById(row.id, tx)
          }
          drained += batch.length
          if (batch.length < batchSize) {
            break
          }
        }

        expect(drained).toBe(5)
        expect(
          await repository.listWorkspaceBatch(
            { workspaceId: fixture.workspaceId, limit: 10 },
            tx,
          ),
        ).toEqual([])
      }))

    test("deleting the inbox keeps its files for the storage cleanup, with the inbox unset", () =>
      run(async (tx, fixture) => {
        const orphaned = await insertAwaiting(tx, fixture)
        const other = await insertAwaiting(tx, fixture, {
          inboxId: fixture.otherInboxId,
        })

        await tx
          .delete(schema.inboxModel)
          .where(eq(schema.inboxModel.id, fixture.inboxId))

        const remaining = await tx.query.temporaryFileModel.findMany({
          where: { workspaceId: fixture.workspaceId },
        })
        expect(ids(remaining).sort()).toEqual([orphaned.id, other.id].sort())
        expect(
          remaining.find((row) => row.id === orphaned.id)?.inboxId,
        ).toBeNull()
        expect(remaining.find((row) => row.id === other.id)?.inboxId).toBe(
          fixture.otherInboxId,
        )
      }))

    test("deleting the uploader unsets createdByUserId and keeps the file", () =>
      run(async (tx, fixture) => {
        const [uploader] = await tx
          .insert(schema.userModel)
          .values({ email: `eafu-up-${Date.now()}-${++sequence}@example.test` })
          .returning({ id: schema.userModel.id })
        const row = await insertAwaiting(tx, fixture)
        await patchRow(tx, row.id, { createdByUserId: uploader.id })

        await tx
          .delete(schema.userModel)
          .where(eq(schema.userModel.id, uploader.id))

        const stored = await tx.query.temporaryFileModel.findFirst({
          where: { id: row.id },
        })
        expect(stored?.createdByUserId).toBeNull()
      }))

    test("deleting the workspace cascades to its uploads", () =>
      run(async (tx, fixture) => {
        await insertAwaiting(tx, fixture)

        await tx
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, fixture.workspaceId))

        const remaining = await tx.query.temporaryFileModel.findMany({
          where: { workspaceId: fixture.workspaceId },
        })
        expect(remaining).toEqual([])
      }))
  },
)
