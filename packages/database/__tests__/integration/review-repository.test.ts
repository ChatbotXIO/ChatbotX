// @vitest-environment node

/**
 * `reviewRepository` against a real database: the sparse upsert (an absent key
 * keeps its value, an explicit null text clears it, the provider creation time
 * is set by the first add only), a deleted review that is never revived or
 * changed, concurrent events for one review, workspace isolation, and the
 * workspace purge drain.
 *
 * Needs the `reviews` migration applied. Run with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { reviewRepository } from "../../src/repositories/review/repository"
import { workspacePurgeRepository } from "../../src/repositories/workspace-purge"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

type Scope = { inboxId: string; ownerId: string; workspaceId: string }

describe.skipIf(!databaseUrl)("reviewRepository", () => {
  let clientA: Client
  let clientB: Client
  let monitor: Client
  let backendPidB: number
  let dbA: ReturnType<typeof createDatabase>
  let dbB: ReturnType<typeof createDatabase>
  let main: Scope
  let other: Scope
  let keySeq = 0

  const seedScope = async (label: string): Promise<Scope> => {
    const { ownerId, workspaceId } = await seedOwnerWorkspace(dbA, {
      prefix: `review-repo-${label}`,
      suffix: `${Date.now()}-${Math.random()}`,
    })
    const inboxId = await seedInbox(dbA, {
      channel: "messenger",
      name: `Reviews ${label}`,
      sourceId: `messenger-review-${label}-${Math.random()}`,
      workspaceId,
    })
    return { inboxId, ownerId, workspaceId }
  }

  /**
   * Forces two writers to overlap: `first` runs in a transaction on A and stays
   * uncommitted while `second` starts on B. The helper waits until PostgreSQL
   * reports B blocked on a lock, checks B has not settled, then commits A and
   * returns B's result.
   */
  const overlapped = async <Result>(
    first: (
      tx: Parameters<Parameters<typeof dbA.transaction>[0]>[0],
    ) => Promise<unknown>,
    second: (database: typeof dbB) => Promise<Result>,
  ): Promise<Result> => {
    let settled = false
    let pending: Promise<Result> | undefined
    await dbA.transaction(async (tx) => {
      await first(tx)
      pending = second(dbB).finally(() => {
        settled = true
      })
      const deadline = Date.now() + 5000
      for (;;) {
        const { rows } = await monitor.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
          [backendPidB],
        )
        if (rows.length > 0) {
          break
        }
        if (Date.now() > deadline) {
          throw new Error("the second writer never blocked on the first")
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(settled).toBe(false)
    })
    return (await pending) as Result
  }

  const nextKey = () => {
    keySeq += 1
    return `page_${Date.now()}_${keySeq}`
  }

  const identity = (scope: Scope, providerReviewKey: string) => ({
    inboxId: scope.inboxId,
    providerReviewKey,
    workspaceId: scope.workspaceId,
  })

  beforeAll(async () => {
    clientA = new Client({ connectionString: databaseUrl as string })
    clientB = new Client({ connectionString: databaseUrl as string })
    monitor = new Client({ connectionString: databaseUrl as string })
    await Promise.all([clientA.connect(), clientB.connect(), monitor.connect()])
    const pid = await clientB.query("SELECT pg_backend_pid() AS pid")
    backendPidB = pid.rows[0].pid
    dbA = createDatabase(clientA)
    dbB = createDatabase(clientB)
    main = await seedScope("main")
    other = await seedScope("other")
  })

  afterAll(async () => {
    for (const scope of [main, other]) {
      if (scope) {
        await dbA
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, scope.workspaceId))
        await dbA
          .delete(schema.userModel)
          .where(eq(schema.userModel.id, scope.ownerId))
      }
    }
    await Promise.all([clientA?.end(), clientB?.end(), monitor?.end()])
  })

  describe("upsertFromEvent", () => {
    test("an add creates the row with the fields the event carried", async () => {
      const key = nextKey()
      const providerCreatedAt = new Date("2026-12-01T10:00:00Z")

      const row = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: {
            providerCreatedAt,
            rating: 5,
            recommendation: "positive",
            reviewerExternalId: "psid-1",
            reviewerName: "Ada",
            text: "Great",
          },
          provider: "facebook",
        },
        dbA,
      )

      expect(row).toMatchObject({
        deletedAt: null,
        providerCreatedAt,
        rating: 5,
        recommendation: "positive",
        reviewerExternalId: "psid-1",
        reviewerName: "Ada",
        text: "Great",
      })
    })

    test("an edit keeps every key the event did not carry", async () => {
      const key = nextKey()
      await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: {
            rating: 5,
            recommendation: "positive",
            reviewerExternalId: "psid-1",
            reviewerName: "Ada",
            text: "Great",
          },
          provider: "facebook",
        },
        dbA,
      )

      const row = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "edit",
          fields: { rating: 3 },
          provider: "facebook",
        },
        dbA,
      )

      expect(row).toMatchObject({
        rating: 3,
        recommendation: "positive",
        reviewerExternalId: "psid-1",
        reviewerName: "Ada",
        text: "Great",
      })
    })

    test("an explicit null text clears the text; an absent text keeps it", async () => {
      const key = nextKey()
      await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: { text: "Great" },
          provider: "facebook",
        },
        dbA,
      )

      const kept = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "edit",
          fields: { rating: 4 },
          provider: "facebook",
        },
        dbA,
      )
      const cleared = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "edit",
          fields: { text: null },
          provider: "facebook",
        },
        dbA,
      )

      expect(kept?.text).toBe("Great")
      expect(cleared?.text).toBeNull()
      expect(cleared?.rating).toBe(4)
    })

    test("the provider creation time comes from the first add only", async () => {
      const key = nextKey()
      const first = new Date("2026-12-01T10:00:00Z")
      const later = new Date("2026-12-02T10:00:00Z")
      const upsert = (action: "add" | "edit", providerCreatedAt: Date) =>
        reviewRepository.upsertFromEvent(
          {
            ...identity(main, key),
            action,
            fields: { providerCreatedAt },
            provider: "facebook",
          },
          dbA,
        )

      const edited = await upsert("edit", later)
      const added = await upsert("add", first)
      const redelivered = await upsert("add", later)

      expect(edited?.providerCreatedAt).toBeNull()
      expect(added?.providerCreatedAt).toEqual(first)
      expect(redelivered?.providerCreatedAt).toEqual(first)
    })

    test("a retried identical event leaves the row unchanged", async () => {
      const key = nextKey()
      const input = {
        ...identity(main, key),
        action: "add" as const,
        fields: { rating: 2, text: "Meh" },
        provider: "facebook" as const,
      }

      const first = await reviewRepository.upsertFromEvent(input, dbA)
      const retry = await reviewRepository.upsertFromEvent(input, dbA)

      expect(retry).toMatchObject({
        id: first?.id,
        rating: 2,
        text: "Meh",
      })
    })

    test("a deleted review is never changed or revived", async () => {
      const key = nextKey()
      await reviewRepository.markDeleted(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      const afterAdd = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: { text: "Back again" },
          provider: "facebook",
        },
        dbA,
      )
      const stored = await reviewRepository.findByKey(identity(main, key), dbA)

      expect(afterAdd).toBeNull()
      expect(stored?.deletedAt).not.toBeNull()
      expect(stored?.text).toBeNull()
    })

    test("concurrent events for one review end with one row holding every key", async () => {
      const key = nextKey()

      let byA:
        | Awaited<ReturnType<typeof reviewRepository.upsertFromEvent>>
        | undefined
      const byB = await overlapped(
        async (tx) => {
          byA = await reviewRepository.upsertFromEvent(
            {
              ...identity(main, key),
              action: "add",
              fields: { reviewerName: "Ada" },
              provider: "facebook",
            },
            tx,
          )
        },
        (database) =>
          reviewRepository.upsertFromEvent(
            {
              ...identity(main, key),
              action: "edit",
              fields: { rating: 4 },
              provider: "facebook",
            },
            database,
          ),
      )
      const stored = await reviewRepository.findByKey(identity(main, key), dbA)

      expect(byA?.id).toBe(byB?.id)
      expect(byB).toMatchObject({ rating: 4, reviewerName: "Ada" })
      expect(stored).toMatchObject({ rating: 4, reviewerName: "Ada" })
    })

    test("an event never touches a review that belongs to another workspace", async () => {
      const key = nextKey()
      const created = await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: { text: "Mine" },
          provider: "facebook",
        },
        dbA,
      )

      const foreign = await reviewRepository.upsertFromEvent(
        {
          inboxId: main.inboxId,
          providerReviewKey: key,
          workspaceId: other.workspaceId,
          action: "edit",
          fields: { text: "Hijacked" },
          provider: "facebook",
        },
        dbA,
      )
      const stored = await reviewRepository.findByKey(identity(main, key), dbA)

      expect(foreign).toBeNull()
      expect(stored).toMatchObject({ id: created?.id, text: "Mine" })
    })
  })

  describe("ensureForComment", () => {
    test("creates an empty row once and returns the existing one afterwards", async () => {
      const key = nextKey()

      const created = await reviewRepository.ensureForComment(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )
      await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "edit",
          fields: { text: "Filled later" },
          provider: "facebook",
        },
        dbA,
      )
      const again = await reviewRepository.ensureForComment(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      expect(created).toMatchObject({ rating: null, text: null })
      expect(again).toMatchObject({ id: created?.id, text: "Filled later" })
    })

    test("concurrent calls for a review never seen yet return one row", async () => {
      const key = nextKey()
      const input = { ...identity(main, key), provider: "facebook" as const }

      let first:
        | Awaited<ReturnType<typeof reviewRepository.ensureForComment>>
        | undefined
      const second = await overlapped(
        async (tx) => {
          first = await reviewRepository.ensureForComment(input, tx)
        },
        (database) => reviewRepository.ensureForComment(input, database),
      )
      const stored = await clientA.query(
        `SELECT count(*)::int AS count FROM "Review" WHERE "inboxId" = $1 AND "providerReviewKey" = $2`,
        [main.inboxId, key],
      )

      expect(first?.id).toBeDefined()
      expect(second?.id).toBe(first?.id)
      expect(stored.rows[0]?.count).toBe(1)
    })

    test("returns a deleted review as it is", async () => {
      const key = nextKey()
      await reviewRepository.markDeleted(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      const row = await reviewRepository.ensureForComment(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      expect(row?.deletedAt).not.toBeNull()
    })
  })

  describe("markDeleted", () => {
    test("before any add inserts the review already deleted", async () => {
      const key = nextKey()

      const row = await reviewRepository.markDeleted(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      expect(row).toMatchObject({ providerReviewKey: key, text: null })
      expect(row?.deletedAt).not.toBeNull()
    })

    test("clears the text; a repeated removal keeps the deletion time and updatedAt", async () => {
      const key = nextKey()
      await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: { rating: 5, text: "Great" },
          provider: "facebook",
        },
        dbA,
      )

      const first = await reviewRepository.markDeleted(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )
      const second = await reviewRepository.markDeleted(
        { ...identity(main, key), provider: "facebook" },
        dbA,
      )

      expect(first).toMatchObject({ rating: 5, text: null })
      expect(second?.deletedAt).toEqual(first?.deletedAt)
      expect(second?.updatedAt).toEqual(first?.updatedAt)
    })

    test("does not touch a review of another workspace", async () => {
      const key = nextKey()
      await reviewRepository.upsertFromEvent(
        {
          ...identity(main, key),
          action: "add",
          fields: { text: "Mine" },
          provider: "facebook",
        },
        dbA,
      )

      const foreign = await reviewRepository.markDeleted(
        {
          inboxId: main.inboxId,
          providerReviewKey: key,
          workspaceId: other.workspaceId,
          provider: "facebook",
        },
        dbA,
      )
      const stored = await reviewRepository.findByKey(identity(main, key), dbA)

      expect(foreign).toBeNull()
      expect(stored).toMatchObject({ deletedAt: null, text: "Mine" })
    })
  })

  describe("reads", () => {
    test("findByKey is scoped to the workspace", async () => {
      const row = await reviewRepository.ensureForComment(
        { ...identity(main, nextKey()), provider: "facebook" },
        dbA,
      )
      const id = row?.id ?? ""

      const own = await reviewRepository.findByKey(
        identity(main, row?.providerReviewKey ?? ""),
        dbA,
      )
      const foreignByKey = await reviewRepository.findByKey(
        identity(other, row?.providerReviewKey ?? ""),
        dbA,
      )

      expect(own?.id).toBe(id)
      expect(foreignByKey).toBeNull()
    })
  })

  describe("workspace purge", () => {
    test("drains the workspace's reviews in bounded batches and leaves other workspaces alone", () =>
      withRolledBackTransaction(dbA, async (tx) => {
        const suffix = `${Date.now()}-${Math.random()}`
        const seed = async (label: string) => {
          const { workspaceId } = await seedOwnerWorkspace(tx, {
            prefix: `review-purge-${label}`,
            suffix,
          })
          const inboxId = await seedInbox(tx, {
            channel: "messenger",
            name: `Purge ${label}`,
            sourceId: `messenger-purge-${label}-${suffix}`,
            workspaceId,
          })
          await tx.insert(schema.reviewModel).values(
            Array.from({ length: 5 }, (_, index) => ({
              inboxId,
              provider: "facebook" as const,
              providerReviewKey: `purge_${label}_${index}`,
              workspaceId,
            })),
          )
          return workspaceId
        }
        const doomed = await seed("doomed")
        const kept = await seed("kept")
        const countOf = async (workspaceId: string) =>
          (
            await tx
              .select({ id: schema.reviewModel.id })
              .from(schema.reviewModel)
              .where(eq(schema.reviewModel.workspaceId, workspaceId))
          ).length

        const batches: number[] = []
        for (;;) {
          const deleted =
            await workspacePurgeRepository.deleteWorkspaceRowsBatch(
              "Review",
              doomed,
              2,
              tx,
            )
          if (deleted === 0) {
            break
          }
          batches.push(deleted)
        }

        expect(batches).toEqual([2, 2, 1])
        expect(await countOf(doomed)).toBe(0)
        expect(await countOf(kept)).toBe(5)
      }))
  })
})
