// @vitest-environment node

/**
 * The delivery-safety guarantees of the conversion stores, against a real
 * database with real concurrency (a connection pool, committed fixtures removed
 * again in `afterAll`: deleting the workspace cascades to every table touched):
 *
 * - the replay-key ledger: a key a caller can replay outlives the pruned working
 *   row, is written in the transaction of its event, and a replay never inserts;
 * - the send lease of `MetaCapiEvent` (request start stamp) and of
 *   `AdsConversionEvent` (claim, token-fenced terminal write, stale sweep reads);
 * - the claim token of a conversion-events import run: a run that lost the
 *   import writes nothing;
 * - the day markers a time zone change leaves.
 *
 * Opt-in like the other integration suites: skipped unless `DATABASE_URL` points
 * at a reachable database that has the conversions migrations applied
 * (`pnpm --filter @chatbotx.io/database test:db`).
 */

import { and, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { adsConversionEventRepository } from "../../src/repositories/ads-conversion-event/repository"
import { conversionIdempotencyKeyRepository } from "../../src/repositories/conversion-idempotency-key/repository"
import { conversionStatRepository } from "../../src/repositories/conversion-stat/repository"
import { importRepository } from "../../src/repositories/import/repository"
import { metaCapiEventRepository } from "../../src/repositories/meta-capi-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const MINUTE = 60 * 1000
const NEVER_STALE_MS = 3650 * 24 * 60 * MINUTE

describe.skipIf(!databaseUrl)("conversion delivery safety", () => {
  let ownerId: string
  let workspaceId: string
  let otherWorkspaceId: string
  let inboxId: string
  let integrationId: string

  const seedWorkspace = async (label: string): Promise<string> => {
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: `delivery-safety-${label}`, ownerId })
      .returning({ id: schema.workspaceModel.id })
    return workspace.id
  }

  const metaValues = (
    sourceKey: string,
    over: Partial<typeof schema.metaCapiEventModel.$inferInsert> = {},
  ): typeof schema.metaCapiEventModel.$inferInsert => ({
    workspaceId,
    channel: "messenger",
    integrationId,
    contactInboxId: null,
    eventName: "Purchase",
    actionSource: "physical_store",
    userData: { em: ["hashed-email"] },
    source: "offline",
    sourceKey,
    requestHash: "v2:hash-1",
    occurredAt: new Date(),
    capiStatus: "pending",
    ...over,
  })

  const keyed = { reserveKey: true } as const

  const workingRows = (sourceKey: string) =>
    db
      .select()
      .from(schema.metaCapiEventModel)
      .where(
        and(
          eq(schema.metaCapiEventModel.workspaceId, workspaceId),
          eq(schema.metaCapiEventModel.sourceKey, sourceKey),
        ),
      )

  const ledgerRows = (sourceKeys: string[]) =>
    conversionIdempotencyKeyRepository.findMany(
      { workspaceId, channel: "messenger", sourceKeys },
      db,
    )

  /** What the working-table prune does to a keyed event once it is past its window. */
  const prune = async (sourceKey: string) => {
    await db
      .delete(schema.metaCapiEventModel)
      .where(
        and(
          eq(schema.metaCapiEventModel.workspaceId, workspaceId),
          eq(schema.metaCapiEventModel.sourceKey, sourceKey),
        ),
      )
  }

  const key = (label: string) => `ext:page-safety:${label}-${Math.random()}`

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `delivery-safety-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    ownerId = owner.id
    workspaceId = await seedWorkspace("main")
    otherWorkspaceId = await seedWorkspace("other")
    const [inbox] = await db
      .insert(schema.inboxModel)
      .values({
        name: "delivery-safety",
        channel: "messenger",
        sourceId: `delivery-safety-${suffix}`,
        workspaceId,
      })
      .returning({ id: schema.inboxModel.id })
    inboxId = inbox.id
    const [integration] = await db
      .insert(schema.integrationMessengerModel)
      .values({
        auth: {},
        conversationStarters: [],
        persistentMenus: [],
        personas: [],
        pageId: `page-${suffix}`,
        name: "delivery-safety",
        workspaceId,
        inboxId,
      })
      .returning({ id: schema.integrationMessengerModel.id })
    integrationId = integration.id
  })

  afterAll(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, id))
    }
    await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
  })

  describe("the replay-key ledger", () => {
    test("a keyed insert writes its ledger row in the same statement flow, with the origin and the request hash", async () => {
      const sourceKey = key("keyed")

      const row = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
        keyed,
      )

      expect(row).not.toBeNull()
      const [held] = await ledgerRows([sourceKey])
      expect(held).toMatchObject({
        workspaceId,
        channel: "messenger",
        sourceKey,
        originId: row?.id,
        requestHash: "v2:hash-1",
      })
    })

    test("an insert that reserves nothing leaves no ledger row", async () => {
      const sourceKey = key("unkeyed")

      await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
      )

      expect(await ledgerRows([sourceKey])).toHaveLength(0)
    })

    test("a replay after the working row was pruned inserts nothing: no new row, no orphan, the ledger row stays the first event's", async () => {
      const sourceKey = key("pruned")
      const first = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
        keyed,
      )
      await prune(sourceKey)

      const replay = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey, { requestHash: "v2:hash-2" }),
        db,
        keyed,
      )

      expect(replay).toBeNull()
      expect(await workingRows(sourceKey)).toHaveLength(0)
      const [held] = await ledgerRows([sourceKey])
      expect(held).toMatchObject({
        originId: first?.id,
        requestHash: "v2:hash-1",
      })
    })

    test("a key that was not reserved is free again once its row is pruned: the gap the ledger exists to close", async () => {
      const sourceKey = key("free")
      await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
      )
      await prune(sourceKey)

      const again = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
      )

      expect(again).not.toBeNull()
    })

    test("many concurrent inserts of one key store exactly one event and one ledger row", async () => {
      const sourceKey = key("race")

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          metaCapiEventRepository.insertIgnoreDuplicate(
            metaValues(sourceKey),
            db,
            keyed,
          ),
        ),
      )

      expect(results.filter((row) => row !== null)).toHaveLength(1)
      expect(await workingRows(sourceKey)).toHaveLength(1)
      expect(await ledgerRows([sourceKey])).toHaveLength(1)
    })

    test("many concurrent replays after the prune store nothing at all", async () => {
      const sourceKey = key("race-pruned")
      await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
        keyed,
      )
      await prune(sourceKey)

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          metaCapiEventRepository.insertIgnoreDuplicate(
            metaValues(sourceKey),
            db,
            keyed,
          ),
        ),
      )

      expect(results.every((row) => row === null)).toBe(true)
      expect(await workingRows(sourceKey)).toHaveLength(0)
    })

    test("a batch stores the new keys, skips a repeated one and one only the ledger holds, and reserves just the keys it was told to", async () => {
      const fresh = key("batch-fresh")
      const pruned = key("batch-pruned")
      const unkeyed = key("batch-unkeyed")
      await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(pruned),
        db,
        keyed,
      )
      await prune(pruned)

      const inserted = await metaCapiEventRepository.insertManyIgnoreDuplicate(
        [
          metaValues(fresh),
          metaValues(pruned),
          metaValues(unkeyed),
          metaValues(fresh),
        ],
        db,
        { reservedSourceKeys: new Set([fresh, pruned]) },
      )

      expect(inserted.map((row) => row.sourceKey).sort()).toEqual(
        [fresh, unkeyed].sort(),
      )
      expect(await workingRows(pruned)).toHaveLength(0)
      expect((await ledgerRows([fresh, pruned, unkeyed])).length).toBe(2)
    })

    test("two concurrent batches sharing keys in opposite orders both finish and store each key once", async () => {
      const keys = Array.from({ length: 20 }, (_, index) => key(`dl-${index}`))
      const run = (order: string[]) =>
        metaCapiEventRepository.insertManyIgnoreDuplicate(
          order.map((sourceKey) => metaValues(sourceKey)),
          db,
          { reservedSourceKeys: new Set(order) },
        )

      const [first, second] = await Promise.all([
        run(keys),
        run([...keys].reverse()),
      ])

      expect(first.length + second.length).toBe(keys.length)
      expect((await ledgerRows(keys)).length).toBe(keys.length)
    })

    test("a key is held per workspace and channel: another workspace's identical key is its own", async () => {
      const sourceKey = key("scoped")
      await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(sourceKey),
        db,
        keyed,
      )

      const reserved = await conversionIdempotencyKeyRepository.reserve(
        [
          {
            workspaceId: otherWorkspaceId,
            channel: "messenger",
            sourceKey,
            originId: "1",
            requestHash: null,
          },
        ],
        db,
      )

      expect(reserved.has(sourceKey)).toBe(true)
      expect(
        await conversionIdempotencyKeyRepository.findMany(
          {
            workspaceId: otherWorkspaceId,
            channel: "messenger",
            sourceKeys: [sourceKey],
          },
          db,
        ),
      ).toHaveLength(1)
    })

    test("the prune deletes only keys received before the cutoff, a bounded batch at a time, and a deleted key can be used again", async () => {
      const old = [key("old-1"), key("old-2"), key("old-3")]
      const recent = key("recent")
      for (const sourceKey of [...old, recent]) {
        await metaCapiEventRepository.insertIgnoreDuplicate(
          metaValues(sourceKey),
          db,
          keyed,
        )
        await prune(sourceKey)
      }
      await db.execute(
        sql`UPDATE "ConversionIdempotencyKey" SET "createdAt" = now() - interval '200 days' WHERE "workspaceId" = ${workspaceId} AND "sourceKey" IN (${sql.join(
          old.map((sourceKey) => sql`${sourceKey}`),
          sql`, `,
        )})`,
      )
      const createdBefore = new Date(Date.now() - 92 * 24 * 60 * MINUTE)

      const first = await conversionIdempotencyKeyRepository.pruneBefore(
        { createdBefore, limit: 2 },
        db,
      )
      const rest = await conversionIdempotencyKeyRepository.pruneBefore(
        { createdBefore, limit: 2 },
        db,
      )

      // Other suites' old keys may be deleted too: this suite's own are what is asserted.
      expect(first).toBe(2)
      expect(rest).toBeGreaterThanOrEqual(1)
      expect(await ledgerRows(old)).toHaveLength(0)
      expect(await ledgerRows([recent])).toHaveLength(1)
      const reused = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(old[0] ?? ""),
        db,
        keyed,
      )
      expect(reused).not.toBeNull()
    })

    test("deleting the workspace removes its keys", async () => {
      const doomed = await seedWorkspace("doomed")
      await conversionIdempotencyKeyRepository.reserve(
        [
          {
            workspaceId: doomed,
            channel: "messenger",
            sourceKey: "ext:gone:1",
            originId: "1",
            requestHash: null,
          },
        ],
        db,
      )

      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, doomed))

      expect(
        await conversionIdempotencyKeyRepository.findMany(
          {
            workspaceId: doomed,
            channel: "messenger",
            sourceKeys: ["ext:gone:1"],
          },
          db,
        ),
      ).toHaveLength(0)
    })
  })

  describe("the MetaCapiEvent send lease", () => {
    const claimed = async (label: string) => {
      const row = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(key(label)),
        db,
      )
      const claimToken = `tok-${Math.random()}`
      const lease = {
        id: row?.id ?? "",
        workspaceId,
        claimToken,
      }
      await metaCapiEventRepository.claimForSending(
        { ...lease, attempt: row?.attempt ?? 0 },
        db,
      )
      return lease
    }

    const stored = async (id: string) =>
      (
        await db
          .select()
          .from(schema.metaCapiEventModel)
          .where(eq(schema.metaCapiEventModel.id, id))
      )[0]

    test("the request start is stamped under the lease: once, and only by the token's owner", async () => {
      const lease = await claimed("stamp")

      expect(
        await metaCapiEventRepository.markSendStarted(
          { ...lease, claimToken: "another" },
          db,
        ),
      ).toBe(false)
      expect((await stored(lease.id))?.sendStartedAt).toBeNull()

      expect(await metaCapiEventRepository.markSendStarted(lease, db)).toBe(
        true,
      )
      const firstStamp = (await stored(lease.id))?.sendStartedAt
      expect(firstStamp).toBeInstanceOf(Date)
      await metaCapiEventRepository.markSendStarted(lease, db)
      expect((await stored(lease.id))?.sendStartedAt).toEqual(firstStamp)
    })

    test("a lease whose request never started can be given back to the sweep; one that started cannot", async () => {
      const unstarted = await claimed("unstarted")
      const started = await claimed("started")
      await metaCapiEventRepository.markSendStarted(started, db)

      expect(
        await metaCapiEventRepository.releaseUnstartedClaim(started, db),
      ).toBeNull()
      const released = await metaCapiEventRepository.releaseUnstartedClaim(
        unstarted,
        db,
      )

      expect(released).toMatchObject({
        capiStatus: "pending",
        claimToken: null,
        claimedAt: null,
      })
      expect((await stored(started.id))?.capiStatus).toBe("sending")
    })

    test("a stale token cannot give a lease back or end it", async () => {
      const lease = await claimed("fenced")
      const stale = { ...lease, claimToken: "stale" }

      expect(
        await metaCapiEventRepository.releaseUnstartedClaim(stale, db),
      ).toBeNull()
      expect(await metaCapiEventRepository.releaseClaim(stale, db)).toBeNull()
      expect(
        await metaCapiEventRepository.finishSending(
          { ...stale, to: "sent" },
          db,
        ),
      ).toBeNull()
      expect((await stored(lease.id))?.capiStatus).toBe("sending")
    })

    test("a lease given back for the job's retry loses its stamp, so the next request is stamped again", async () => {
      const lease = await claimed("retry")
      await metaCapiEventRepository.markSendStarted(lease, db)

      await metaCapiEventRepository.releaseClaim(lease, db)

      expect((await stored(lease.id))?.sendStartedAt).toBeNull()
    })

    test("a row stored already claimed by a caller that delivers in its own request can start stamped", async () => {
      const row = await metaCapiEventRepository.insertIgnoreDuplicate(
        metaValues(key("claimed-insert"), {
          capiStatus: "sending",
          claimToken: "tok-insert",
          claimedAt: new Date(),
          sendStartedAt: new Date(),
        }),
        db,
      )

      expect(row?.sendStartedAt).toBeInstanceOf(Date)
      expect(
        await metaCapiEventRepository.releaseUnstartedClaim(
          { id: row?.id ?? "", workspaceId, claimToken: "tok-insert" },
          db,
        ),
      ).toBeNull()
    })
  })

  describe("the AdsConversionEvent send lease", () => {
    const insertAds = async (label: string) => {
      const [row] = await db
        .insert(schema.adsConversionEventModel)
        .values({
          workspaceId,
          channel: "messenger",
          integrationMessengerId: integrationId,
          source: "rule",
          eventType: "lead",
          occurredAt: new Date(),
          sourceEventId: `${label}-${Math.random()}`,
          capiStatus: "pending",
        })
        .returning({ id: schema.adsConversionEventModel.id })
      return row.id
    }

    const adsStored = async (id: string) =>
      (
        await db
          .select()
          .from(schema.adsConversionEventModel)
          .where(eq(schema.adsConversionEventModel.id, id))
      )[0]

    const claim = async (label: string) => {
      const id = await insertAds(label)
      const lease = { id, workspaceId, claimToken: `tok-${Math.random()}` }
      await adsConversionEventRepository.claimForSending(lease, db)
      return lease
    }

    test("eight concurrent deliveries of one pending event: exactly one wins the claim", async () => {
      const id = await insertAds("claim-race")

      const claims = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          adsConversionEventRepository.claimForSending(
            { id, workspaceId, claimToken: `racer-${index}` },
            db,
          ),
        ),
      )

      const winners = claims.filter((row) => row !== null)
      expect(winners).toHaveLength(1)
      const stored = await adsStored(id)
      expect(stored).toMatchObject({
        capiStatus: "sending",
        claimToken: winners[0]?.claimToken,
        sendStartedAt: null,
      })
    })

    test("a sending row must carry its claim: the database refuses one without", async () => {
      const id = await insertAds("check")

      await expect(
        db.execute(
          sql`UPDATE "AdsConversionEvent" SET "capiStatus" = 'sending' WHERE id = ${id}`,
        ),
      ).rejects.toThrow()
    })

    test("only the lease's owner stamps the request start, ends the event or gives the lease back", async () => {
      const lease = await claim("fence")
      const stale = { ...lease, claimToken: "stale" }

      expect(
        await adsConversionEventRepository.markSendStarted(stale, db),
      ).toBe(false)
      expect(
        await adsConversionEventRepository.updateCapiStatus(
          { ...stale, from: "sending", to: "sent" },
          db,
        ),
      ).toBeNull()
      expect(
        await adsConversionEventRepository.releaseClaim(stale, db),
      ).toBeNull()
      expect((await adsStored(lease.id))?.capiStatus).toBe("sending")

      expect(
        await adsConversionEventRepository.markSendStarted(lease, db),
      ).toBe(true)
      const ended = await adsConversionEventRepository.updateCapiStatus(
        { ...lease, from: "sending", to: "sent", capiSentAt: new Date() },
        db,
      )
      expect(ended).toMatchObject({
        capiStatus: "sent",
        claimToken: null,
        claimedAt: null,
      })
    })

    test("an ended event cannot be ended or claimed again", async () => {
      const lease = await claim("ended")
      await adsConversionEventRepository.updateCapiStatus(
        {
          ...lease,
          from: "sending",
          to: "failed",
          capiError: "capi:outcomeUnknown",
        },
        db,
      )

      expect(
        await adsConversionEventRepository.updateCapiStatus(
          { ...lease, from: "sending", to: "sent" },
          db,
        ),
      ).toBeNull()
      expect(
        await adsConversionEventRepository.claimForSending(
          { id: lease.id, workspaceId, claimToken: "again" },
          db,
        ),
      ).toBeNull()
      expect((await adsStored(lease.id))?.capiError).toBe("capi:outcomeUnknown")
    })

    test("a pending event with no lease still ends from pending (the expiry sweep)", async () => {
      const id = await insertAds("expire")

      const ended = await adsConversionEventRepository.updateCapiStatus(
        { id, workspaceId, from: "pending", to: "failed" },
        db,
      )

      expect(ended?.capiStatus).toBe("failed")
    })

    test("a lease whose request never started goes back to pending; one that started does not", async () => {
      const unstarted = await claim("rel-unstarted")
      const started = await claim("rel-started")
      await adsConversionEventRepository.markSendStarted(started, db)

      expect(
        await adsConversionEventRepository.releaseClaim(
          { ...started, onlyUnstarted: true },
          db,
        ),
      ).toBeNull()
      const released = await adsConversionEventRepository.releaseClaim(
        { ...unstarted, onlyUnstarted: true },
        db,
      )

      expect(released).toMatchObject({
        capiStatus: "pending",
        claimToken: null,
        sendStartedAt: null,
      })
      // The released event can be claimed by the job's retry.
      expect(
        await adsConversionEventRepository.claimForSending(
          { id: unstarted.id, workspaceId, claimToken: "retry" },
          db,
        ),
      ).not.toBeNull()
    })

    test("the sweep reads only sending leases older than the cutoff, oldest first", async () => {
      const stale = await claim("stale")
      const fresh = await claim("fresh")
      await db.execute(
        sql`UPDATE "AdsConversionEvent" SET "claimedAt" = now() - interval '20 minutes' WHERE id = ${stale.id}`,
      )

      const listed = await adsConversionEventRepository.listStaleSending(
        { olderThanMs: 15 * MINUTE, limit: 500 },
        db,
      )

      expect(listed.map((row) => row.id)).toContain(stale.id)
      expect(listed.map((row) => row.id)).not.toContain(fresh.id)
    })

    test("a sending event is still in flight for the readers and never pruned as terminal", async () => {
      const lease = await claim("inflight")
      await db.execute(
        sql`UPDATE "AdsConversionEvent" SET "updatedAt" = now() - interval '400 days' WHERE id = ${lease.id}`,
      )

      const pruned = await adsConversionEventRepository.pruneTerminal(
        {
          updatedBefore: new Date(Date.now() - 100 * 24 * 60 * MINUTE),
          retentionBefore: new Date(Date.now() - 500 * 24 * 60 * MINUTE),
          limit: 1000,
        },
        db,
      )

      expect(pruned).toBeGreaterThanOrEqual(0)
      expect((await adsStored(lease.id))?.capiStatus).toBe("sending")
    })
  })

  describe("the run of a conversion-events import", () => {
    const seedImport = async (label: string): Promise<string> => {
      // One live import per destination inbox (a unique index): each import gets its own.
      const [ownInbox] = await db
        .insert(schema.inboxModel)
        .values({
          name: `delivery-safety-${label}`,
          channel: "messenger",
          sourceId: `delivery-safety-${label}-${Math.random()}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      const [file] = await db
        .insert(schema.fileModel)
        .values({
          workspaceId,
          contextType: "import",
          subType: "conversionEvents",
          path: `delivery-safety/${label}-${Math.random()}.csv`,
          fileName: "sales.csv",
          mimeType: "text/csv",
        })
        .returning({ id: schema.fileModel.id })
      const row = await importRepository.insert(
        {
          workspaceId,
          inboxId: ownInbox.id,
          fileId: file.id,
          type: "conversionEvents",
          format: "csv",
          status: "pending",
          meta: {
            timezone: "UTC",
            columnMap: { eventTime: "time", email: "email" },
            allowDuplicates: false,
            dryRun: label === "preview",
          },
        },
        db,
      )
      return row?.id ?? ""
    }

    const finalization = (importId: string, claimToken: string) => ({
      importId,
      claimToken,
      status: "completed" as const,
      counters: { processed: 4, success: 4, failed: 0 },
      errorSample: [],
      errorMessage: null,
      resultSummary: { countsByReason: { offline: 4 } },
    })

    /** Worker A claims, stalls past the stale window, worker B reclaims. */
    const takenOver = async (label: string) => {
      const importId = await seedImport(label)
      expect(
        await importRepository.claimConversionEventsRun(
          { importId, claimToken: "run-a", staleAfterMs: NEVER_STALE_MS },
          db,
        ),
      ).toBe(true)
      await db.execute(
        sql`UPDATE "Import" SET "updatedAt" = now() - interval '10 minutes' WHERE id = ${importId}`,
      )
      expect(
        await importRepository.claimConversionEventsRun(
          {
            importId,
            claimToken: "run-b",
            staleAfterMs: 5 * MINUTE,
          },
          db,
        ),
      ).toBe(true)
      return importId
    }

    const status = async (importId: string) =>
      (
        await db
          .select()
          .from(schema.importModel)
          .where(eq(schema.importModel.id, importId))
      )[0]

    test("every claim stores its token, so the run that lost the import is told to stop and the new run is not", async () => {
      const importId = await takenOver("stop")

      expect(
        await importRepository.isRunStopRequested(
          { importId, claimToken: "run-a" },
          db,
        ),
      ).toBe(true)
      expect(
        await importRepository.isRunStopRequested(
          { importId, claimToken: "run-b" },
          db,
        ),
      ).toBe(false)
    })

    test("the stale run's terminal write, failure and hand-back affect no row, and the new run still finishes the import", async () => {
      const importId = await takenOver("writes")

      expect(
        await importRepository.finalizeProcessing(
          { ...finalization(importId, "run-a"), status: "failed" },
          db,
        ),
      ).toBe(false)
      expect(
        await importRepository.failProcessing(
          { importId, claimToken: "run-a", errorMessage: "late" },
          db,
        ),
      ).toBe(false)
      expect(
        await importRepository.requeueProcessing(
          { importId, claimToken: "run-a" },
          db,
        ),
      ).toBeNull()
      expect((await status(importId))?.status).toBe("processing")

      expect(
        await importRepository.finalizeProcessing(
          finalization(importId, "run-b"),
          db,
        ),
      ).toBe(true)
      expect(await status(importId)).toMatchObject({
        status: "completed",
        successCount: 4,
        errorMessage: null,
      })
    })

    test("a batch started by the run that lost the import is refused, while the new run's is held under a share lock", async () => {
      const importId = await takenOver("batch")

      await db.transaction(async (tx) => {
        expect(
          await importRepository.holdsRun(
            { importId, claimToken: "run-a" },
            tx,
          ),
        ).toBe(false)
        expect(
          await importRepository.holdsRun(
            { importId, claimToken: "run-b" },
            tx,
          ),
        ).toBe(true)
      })
    })

    test("a takeover waits for a batch in flight: the batch commits first, then the old run is fenced", async () => {
      const importId = await seedImport("lock")
      await importRepository.claimConversionEventsRun(
        { importId, claimToken: "run-a", staleAfterMs: NEVER_STALE_MS },
        db,
      )
      await db.execute(
        sql`UPDATE "Import" SET "updatedAt" = now() - interval '10 minutes' WHERE id = ${importId}`,
      )
      const order: string[] = []
      let releaseBatch: () => void = () => undefined
      const batchHeld = new Promise<void>((resolve) => {
        releaseBatch = resolve
      })
      const batch = db.transaction(async (tx) => {
        await importRepository.holdsRun({ importId, claimToken: "run-a" }, tx)
        await batchHeld
        order.push("batch committed")
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
      const takeover = importRepository
        .claimConversionEventsRun(
          {
            importId,
            claimToken: "run-b",
            staleAfterMs: 5 * MINUTE,
          },
          db,
        )
        .then((claimed) => {
          order.push("taken over")
          return claimed
        })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(order).toEqual([])

      releaseBatch()
      await batch

      expect(await takeover).toBe(true)
      expect(order).toEqual(["batch committed", "taken over"])
    })

    test("a cancel request does not refuse a batch; the run ends between batches", async () => {
      const importId = await seedImport("cancel")
      await importRepository.claimConversionEventsRun(
        { importId, claimToken: "run-a", staleAfterMs: NEVER_STALE_MS },
        db,
      )
      await importRepository.requestConversionEventsCancel(
        { workspaceId, importId },
        db,
      )

      expect(
        await importRepository.isRunStopRequested(
          { importId, claimToken: "run-a" },
          db,
        ),
      ).toBe(true)
      await db.transaction(async (tx) => {
        expect(
          await importRepository.holdsRun(
            { importId, claimToken: "run-a" },
            tx,
          ),
        ).toBe(true)
      })
    })
  })

  describe("marking a range of days dirty", () => {
    test("marks every day of the range once and refreshes the markers that already exist", async () => {
      const markers = () =>
        db
          .select()
          .from(schema.conversionStatDirtyModel)
          .where(
            eq(schema.conversionStatDirtyModel.workspaceId, otherWorkspaceId),
          )
      await db
        .delete(schema.conversionStatDirtyModel)
        .where(
          eq(schema.conversionStatDirtyModel.workspaceId, otherWorkspaceId),
        )
      await conversionStatRepository.markDirty(
        [{ workspaceId: otherWorkspaceId, localDate: "2026-02-03" }],
        db,
      )
      const [before] = await markers()

      await conversionStatRepository.markRangeDirty(
        { workspaceId: otherWorkspaceId, from: "2026-02-01", to: "2026-02-10" },
        db,
      )
      await conversionStatRepository.markRangeDirty(
        { workspaceId: otherWorkspaceId, from: "2026-02-01", to: "2026-02-10" },
        db,
      )

      const rows = await markers()
      expect(rows.map((row) => row.localDate).sort()).toEqual(
        Array.from(
          { length: 10 },
          (_, index) => `2026-02-${String(index + 1).padStart(2, "0")}`,
        ),
      )
      const refreshed = rows.find((row) => row.localDate === "2026-02-03")
      expect(refreshed?.markedAt.getTime()).toBeGreaterThan(
        before?.markedAt.getTime() ?? Number.POSITIVE_INFINITY,
      )
    })

    test("a marker the uncommitted time zone change refreshed cannot be claimed away", async () => {
      const day = "2026-03-05"
      await db
        .delete(schema.conversionStatDirtyModel)
        .where(
          eq(schema.conversionStatDirtyModel.workspaceId, otherWorkspaceId),
        )
      await conversionStatRepository.markDirty(
        [{ workspaceId: otherWorkspaceId, localDate: day }],
        db,
      )

      let claimedDuringChange: string[] = []
      await db.transaction(async (tx) => {
        await conversionStatRepository.markRangeDirty(
          { workspaceId: otherWorkspaceId, from: day, to: day },
          tx,
        )
        // A rollup running now, before the change commits: it must skip the row.
        claimedDuringChange = (
          await conversionStatRepository.claimDirty(1000, db)
        )
          .filter((claimed) => claimed.workspaceId === otherWorkspaceId)
          .map((claimed) => claimed.localDate)
      })

      expect(claimedDuringChange).toEqual([])
      const remaining = await db
        .select()
        .from(schema.conversionStatDirtyModel)
        .where(
          eq(schema.conversionStatDirtyModel.workspaceId, otherWorkspaceId),
        )
      expect(remaining.map((row) => row.localDate)).toEqual([day])
    })
  })

  describe("the workspace time zone lock", () => {
    test("a time zone change waits for a writer that resolved the old zone, and a writer that arrives during the change waits for it", async () => {
      const order: string[] = []
      let releaseWriter: () => void = () => undefined
      const writerHolds = new Promise<void>((resolve) => {
        releaseWriter = resolve
      })
      let writerHasLock: () => void = () => undefined
      const writerLocked = new Promise<void>((resolve) => {
        writerHasLock = resolve
      })
      const writer = db.transaction(async (tx) => {
        await conversionStatRepository.lockTimezoneShared(
          [otherWorkspaceId],
          tx,
        )
        writerHasLock()
        await writerHolds
        order.push("writer commits")
      })
      await writerLocked

      const change = db.transaction(async (tx) => {
        await conversionStatRepository.lockTimezoneExclusive(
          otherWorkspaceId,
          tx,
        )
        order.push("change locks")
      })
      // The change cannot lock while the writer is uncommitted.
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(order).toEqual([])

      releaseWriter()
      await Promise.all([writer, change])
      expect(order).toEqual(["writer commits", "change locks"])
    })

    test("writers of one workspace share the lock and another workspace's change is not blocked", async () => {
      await db.transaction(async (tx) => {
        await conversionStatRepository.lockTimezoneShared(
          [otherWorkspaceId, workspaceId],
          tx,
        )
        await db.transaction(async (other) => {
          await conversionStatRepository.lockTimezoneShared(
            [workspaceId],
            other,
          )
        })
        const unrelated = await seedWorkspace("zone-unrelated")
        await db.transaction(async (other) => {
          await conversionStatRepository.lockTimezoneExclusive(unrelated, other)
        })
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, unrelated))
      })
    })
  })
})
