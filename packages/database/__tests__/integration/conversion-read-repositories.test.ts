// @vitest-environment node

/**
 * The read-side repositories of the Conversions menu against a real database:
 * keyset pages of history, in-flight and Google rows (tie order in the `C`
 * collation), the stat and live aggregates, and their plans. Every test runs in
 * a transaction that is rolled back. Opt-in: skipped unless `DATABASE_URL`
 * points at a reachable database that has the conversions migrations applied.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, sql } from "../../src/client"
import { relations } from "../../src/relations"
import { conversionEventRepository } from "../../src/repositories/conversion-event/repository"
import { conversionStatRepository } from "../../src/repositories/conversion-stat/repository"
import { googleAdsConversionEventRepository } from "../../src/repositories/google-ads-conversion-event/repository"
import { metaCapiDestinationRepository } from "../../src/repositories/meta-capi-destination/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedMessengerIntegration,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const _INDEX_COND_WITH_CURSOR = /Index Cond:[^\n]*"occurredAt" <= /
const WORKSPACE_IN_INDEX_COND = /Index Cond: \(\("workspaceId" = /
const ACTUAL_ROWS = /actual time=\S+ rows=([\d.]+)/
const INDEX_SCAN_ROWS = /Index Scan[^\n]*actual time=[^\n]*rows=(\d+)/

const T0 = new Date("2026-12-02T10:00:00.000Z")
const WIDE = {
  since: new Date("2026-01-01T00:00:00.000Z"),
  until: new Date("2027-01-01T00:00:00.000Z"),
}

describe.skipIf(!databaseUrl)("conversion read repositories", () => {
  let client: Client
  let db: DatabaseClient
  let counter = 0

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const seedWorkspace = async (tx: DatabaseClient) => {
    const suffix = `${Date.now()}-${Math.random()}`
    const { workspaceId } = await seedOwnerWorkspace(tx, {
      prefix: "conversion-read",
      suffix,
    })
    const inboxId = await seedInbox(tx, {
      name: "conversion-read",
      channel: "webchat",
      sourceId: `conversion-read-${suffix}`,
      workspaceId,
    })
    const integrationId = await seedMessengerIntegration(tx, {
      pageId: `page-${suffix}`,
      name: "Page",
      workspaceId,
      inboxId,
    })
    return {
      workspaceId,
      inboxId,
      integrationId,
    }
  }

  const historyRow = (
    workspaceId: string,
    id: string,
    occurredAt: Date,
    overrides: Partial<typeof schema.conversionEventModel.$inferInsert> = {},
  ): typeof schema.conversionEventModel.$inferInsert => ({
    id,
    occurredAt,
    workspaceId,
    originStore: "metaCapi",
    originId: id.replace("mc_", ""),
    platform: "meta",
    destinationKey: "meta:messenger:1",
    channel: "messenger",
    event: "purchase",
    providerEventName: "Purchase",
    source: "flow",
    rawSource: "flowStep",
    status: "sent",
    currency: "USD",
    value: "10",
    recordedAt: occurredAt,
    ...overrides,
  })

  const insertMeta = async (
    tx: DatabaseClient,
    ws: { workspaceId: string; integrationId: string },
    overrides: Partial<typeof schema.metaCapiEventModel.$inferInsert> = {},
  ) => {
    counter += 1
    const [row] = await tx
      .insert(schema.metaCapiEventModel)
      .values({
        workspaceId: ws.workspaceId,
        channel: "messenger",
        integrationId: ws.integrationId,
        contactInboxId: null,
        eventName: "Purchase",
        actionSource: "physical_store",
        userData: { em: ["hashed"] },
        source: "offline",
        sourceKey: `read-${Date.now()}-${counter}`,
        occurredAt: T0,
        capiStatus: "pending",
        currency: "USD",
        value: "5",
        ...overrides,
      })
      .returning({ id: schema.metaCapiEventModel.id })
    return row.id
  }

  const insertAds = async (
    tx: DatabaseClient,
    ws: { workspaceId: string; integrationId: string },
    overrides: Partial<typeof schema.adsConversionEventModel.$inferInsert> = {},
  ) => {
    counter += 1
    const [row] = await tx
      .insert(schema.adsConversionEventModel)
      .values({
        workspaceId: ws.workspaceId,
        channel: "messenger",
        integrationMessengerId: ws.integrationId,
        source: "rule",
        eventType: "lead",
        occurredAt: T0,
        sourceEventId: `read-ads-${Date.now()}-${counter}`,
        capiStatus: "pending",
        ...overrides,
      })
      .returning({ id: schema.adsConversionEventModel.id })
    return row.id
  }

  test("history pages by (occurredAt, id) and breaks timestamp ties in the C collation", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      // Same instant: `mc_9` sorts after `mc_10` in code-unit order, not numerically.
      for (const id of ["mc_10", "mc_9", "mc_100", "ac_5"]) {
        await conversionEventRepository.recordTerminal(
          historyRow(workspaceId, id, T0),
          tx,
        )
      }
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_1", new Date(T0.getTime() + 1000)),
        tx,
      )

      const ids: string[] = []
      let after: { occurredAt: Date; id: string } | undefined
      for (let guard = 0; guard < 6; guard++) {
        const page = await conversionEventRepository.listKeyset(
          { workspaceId, ...WIDE, after, limit: 2 },
          tx,
        )
        ids.push(...page.map((row) => row.id))
        const last = page.at(-1)
        if (page.length < 2 || !last) {
          break
        }
        after = { occurredAt: last.occurredAt, id: last.id }
      }

      expect(ids).toEqual(["mc_1", "mc_9", "mc_100", "mc_10", "ac_5"])
    })
  })

  test("in-flight lists only pending/sending rows of the workspace, under their public ids", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      const pendingMeta = await insertMeta(tx, ws)
      const sendingMeta = await insertMeta(tx, ws, {
        capiStatus: "sending",
        claimToken: "token",
        claimedAt: T0,
      })
      await insertMeta(tx, ws, { capiStatus: "sent" })
      await insertMeta(tx, other)
      const pendingAds = await insertAds(tx, ws, {
        occurredAt: new Date(T0.getTime() + 5),
      })
      await insertAds(tx, ws, { capiStatus: "sent" })

      const meta = await conversionEventRepository.listInFlightMetaCapi(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 10 },
        tx,
      )
      const ads = await conversionEventRepository.listInFlightAdsConversion(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 10 },
        tx,
      )
      expect(meta.map((row) => row.event.id).sort()).toEqual(
        [pendingMeta, sendingMeta].sort(),
      )
      expect(meta[0]?.inboxId).toBe(ws.inboxId)
      expect(ads.map((row) => row.event.id)).toEqual([pendingAds])

      // The keyset compares the public id, so a page after `mc_<x>` skips what sorts after it.
      const [first, second] = meta
      const next = await conversionEventRepository.listInFlightMetaCapi(
        {
          workspaceId: ws.workspaceId,
          ...WIDE,
          after: {
            occurredAt: first?.event.occurredAt as Date,
            id: `mc_${first?.event.id}`,
          },
          limit: 10,
        },
        tx,
      )
      expect(next.map((row) => row.event.id)).toEqual([second?.event.id])
    })
  })

  test("history filters by several destinations, one import, one rule and the free-named events", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const rows = [
        historyRow(workspaceId, "mc_1", T0, {
          destinationKey: "meta:messenger:1",
          importId: null,
        }),
        historyRow(workspaceId, "mc_2", T0, {
          destinationKey: "meta:whatsapp:2",
          event: "Visit",
          providerEventName: "Visit",
        }),
        historyRow(workspaceId, "mc_3", T0, {
          destinationKey: "meta:instagram:3",
        }),
        historyRow(workspaceId, "ac_4", T0, {
          originStore: "adsConversion",
          originId: "4",
          destinationKey: "meta:instagram:4",
          ruleId: "88",
          source: "autoSend",
          rawSource: "rule",
        }),
      ]
      for (const row of rows) {
        await conversionEventRepository.recordTerminal(row, tx)
      }
      const read = async (
        filter: Partial<
          Parameters<typeof conversionEventRepository.listKeyset>[0]
        >,
      ) =>
        (
          await conversionEventRepository.listKeyset(
            { workspaceId, ...WIDE, limit: 10, ...filter },
            tx,
          )
        )
          .map((row) => row.id)
          .sort()

      expect(
        await read({
          destinationKeys: ["meta:messenger:1", "meta:whatsapp:2"],
        }),
      ).toEqual(["mc_1", "mc_2"])
      expect(await read({ ruleId: "88" })).toEqual(["ac_4"])
      expect(await read({ ruleId: "99" })).toEqual([])
      expect(await read({ eventNotIn: ["purchase", "lead"] })).toEqual(["mc_2"])
    })
  })

  test("in-flight reads the Meta rows of one import, the Auto send rows of one rule, and the free-named Meta events", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      counter += 1
      const [file] = await tx
        .insert(schema.fileModel)
        .values({
          workspaceId: ws.workspaceId,
          fileName: "sales.csv",
          path: `p-${Date.now()}-${counter}`,
          mimeType: "text/csv",
          fileSize: 1,
          contextType: "import",
        })
        .returning({ id: schema.fileModel.id })
      const [importRow] = await tx
        .insert(schema.importModel)
        .values({
          workspaceId: ws.workspaceId,
          inboxId: ws.inboxId,
          fileId: file.id,
          type: "conversionEvents",
          format: "csv",
          status: "completed",
          meta: {
            timezone: "UTC",
            columnMap: {},
            allowDuplicates: false,
            dryRun: false,
          },
        })
        .returning({ id: schema.importModel.id })
      const fromImport = await insertMeta(tx, ws, {
        importId: importRow.id,
        sourceKey: "imp-1",
        // An import row with no matching contact is stored as offline (CHECK: offline ⇔ no contact inbox).
        source: "offline",
      })
      await insertMeta(tx, ws, { sourceKey: "other" })
      const custom = await insertMeta(tx, ws, {
        eventName: "Showroom visit",
        sourceKey: "custom",
      })
      const byRule = await insertAds(tx, ws, {
        sourceEventId: "rule-88-inbox-1-2026-12-01",
      })
      await insertAds(tx, ws, { sourceEventId: "rule-89-inbox-1-2026-12-01" })
      const byOrderRule = await insertAds(tx, ws, {
        sourceEventId: "rule:88:order:5:occurrence:paid:event:purchase",
      })
      await insertAds(tx, ws, {
        source: "trigger",
        sourceEventId: "rule-88-looks-like-a-rule",
      })
      const base = { workspaceId: ws.workspaceId, ...WIDE, limit: 10 }

      expect(
        (
          await conversionEventRepository.listInFlightMetaCapi(
            { ...base, importId: importRow.id },
            tx,
          )
        ).map((row) => row.event.id),
      ).toEqual([fromImport])
      expect(
        (
          await conversionEventRepository.listInFlightMetaCapi(
            { ...base, eventNamesNotIn: ["Purchase", "Lead", "LeadSubmitted"] },
            tx,
          )
        ).map((row) => row.event.id),
      ).toEqual([custom])
      expect(
        (
          await conversionEventRepository.listInFlightAdsConversion(
            { ...base, ruleId: "88" },
            tx,
          )
        )
          .map((row) => row.event.id)
          .sort(),
      ).toEqual([byRule, byOrderRule].sort())
    })
  })

  test("in-flight filters by integration, raw source and event name", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      await insertMeta(tx, ws, {
        eventName: "Lead",
        source: "offline",
        sourceKey: "a",
      })
      const purchase = await insertMeta(tx, ws, { sourceKey: "b" })
      const base = { workspaceId: ws.workspaceId, ...WIDE, limit: 10 }

      const byEvent = await conversionEventRepository.listInFlightMetaCapi(
        { ...base, eventNames: ["Purchase"] },
        tx,
      )
      expect(byEvent.map((row) => row.event.id)).toEqual([purchase])
      expect(
        await conversionEventRepository.listInFlightMetaCapi(
          {
            ...base,
            integrations: [{ channel: "messenger", integrationId: "999" }],
          },
          tx,
        ),
      ).toEqual([])
      expect(
        await conversionEventRepository.listInFlightMetaCapi(
          { ...base, rawSources: ["flowStep"] },
          tx,
        ),
      ).toEqual([])
      const aggregate =
        await conversionEventRepository.aggregateInFlightMetaCapi(
          {
            workspaceId: ws.workspaceId,
            ...WIDE,
            integrations: [
              { channel: "messenger", integrationId: ws.integrationId },
            ],
          },
          tx,
        )
      expect(aggregate).toEqual(
        expect.arrayContaining([
          {
            event: "Purchase",
            source: "offline",
            currency: "USD",
            count: 1,
            valueSum: "5",
          },
        ]),
      )
    })
  })

  test("an event that moves from in-flight to history keeps one public id in both stores", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const id = await insertMeta(tx, ws)
      await conversionEventRepository.recordTerminal(
        historyRow(ws.workspaceId, `mc_${id}`, T0, { originId: id }),
        tx,
      )
      const inFlight = await conversionEventRepository.listInFlightMetaCapi(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 5 },
        tx,
      )
      const history = await conversionEventRepository.listKeyset(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 5 },
        tx,
      )

      // Both stores answer for a moment; the service dedupes on this id.
      expect(`mc_${inFlight[0]?.event.id}`).toBe(history[0]?.id)
    })
  })

  const insertGoogle = async (
    tx: DatabaseClient,
    workspaceId: string,
    occurredAt: Date,
    overrides: Partial<
      typeof schema.googleAdsConversionEventModel.$inferInsert
    > = {},
  ) => {
    counter += 1
    const [row] = await tx
      .insert(schema.googleAdsConversionEventModel)
      .values({
        workspaceId,
        customerId: "1",
        conversionCustomerId: "1",
        conversionActionId: "10",
        conversionActionCategory: "PURCHASE",
        channel: "webchat",
        source: "flowStep",
        scopeId: "scope",
        clickIdType: "gclid",
        clickId: `click-${counter}-abcdefghijklmnopqrstuvwxyz`,
        googleClickReceivedAt: occurredAt,
        occurredAt,
        transactionId: `tx-${Date.now()}-${counter}`,
        uploadMethod: "dataManager",
        status: "pending",
        attempt: 0,
        processingAttempts: 0,
        ...overrides,
      })
      .returning({ id: schema.googleAdsConversionEventModel.id })
    return row.id
  }

  test("Google pages by keyset and filters by status and source; the offset list is unchanged", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const newest = await insertGoogle(
        tx,
        workspaceId,
        new Date(T0.getTime() + 2000),
      )
      const sent = await insertGoogle(
        tx,
        workspaceId,
        new Date(T0.getTime() + 1000),
        {
          status: "sent",
          requestId: "r",
          sentAt: T0,
          source: "triggerAction",
        },
      )
      const oldest = await insertGoogle(tx, workspaceId, T0)

      const first = await googleAdsConversionEventRepository.listKeyset(
        { workspaceId, ...WIDE, limit: 2 },
        tx,
      )
      expect(first.map((row) => row.id)).toEqual([newest, sent])
      const second = await googleAdsConversionEventRepository.listKeyset(
        {
          workspaceId,
          ...WIDE,
          limit: 2,
          after: {
            occurredAt: first[1]?.occurredAt as Date,
            id: `ga_${first[1]?.id}`,
          },
        },
        tx,
      )
      expect(second.map((row) => row.id)).toEqual([oldest])
      expect(
        (
          await googleAdsConversionEventRepository.listKeyset(
            {
              workspaceId,
              ...WIDE,
              limit: 5,
              statuses: ["sent"],
              sources: ["triggerAction"],
            },
            tx,
          )
        ).map((row) => row.id),
      ).toEqual([sent])
      const offset = await googleAdsConversionEventRepository.listByWorkspace(
        { workspaceId, page: 1, perPage: 10 },
        tx,
      )
      expect(offset.total).toBe(3)
    })
  })

  test("stat aggregate sums destinations per day; the live aggregate reads raw rows", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_1", T0),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_2", T0, {
          destinationKey: "meta:messenger:2",
          value: "2.5",
        }),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_3", T0, { status: "failed" }),
        tx,
      )
      await conversionStatRepository.recomputeDay(
        { workspaceId, localDate: "2026-12-02", timezone: "UTC" },
        tx,
      )

      const stat = await conversionStatRepository.aggregateRange(
        { workspaceId, since: "2026-12-01", until: "2026-12-03" },
        tx,
      )
      expect(stat).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            localDate: "2026-12-02",
            status: "sent",
            count: 2,
            valueSum: "12.5",
          }),
          expect.objectContaining({
            localDate: "2026-12-02",
            status: "failed",
            count: 1,
          }),
        ]),
      )
      const filtered = await conversionStatRepository.aggregateRange(
        {
          workspaceId,
          since: "2026-12-01",
          until: "2026-12-03",
          destinationKeys: ["meta:messenger:2"],
        },
        tx,
      )
      expect(filtered).toHaveLength(1)

      const live = await conversionEventRepository.aggregateLive(
        { workspaceId, ...WIDE, event: "purchase", source: "flow" },
        tx,
      )
      expect(live.find((row) => row.status === "sent")).toMatchObject({
        count: 2,
        valueSum: "12.5",
      })
    })
  })

  test('ConversionEvent.id is a COLLATE "C" column: the migration sets it, drizzle-kit cannot', async () => {
    const result = await db.execute<{ collation_name: string | null }>(sql`
      SELECT collation_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'ConversionEvent' AND column_name = 'id'
    `)

    expect(result.rows[0]?.collation_name).toBe("C")
  })

  /**
   * A fixed historical window (2010) for the rows that must end up compressed.
   * No other file writes there (the parity suite uses 1990-2001), so the first
   * insert creates the chunk inside this uncommitted transaction: no other
   * transaction can write to it, the background compression policy cannot see
   * it, and compressing it here is deterministic. A "now - 100 days" instant
   * lands in a shared chunk that parallel files keep writing to, which can leave
   * these rows in its uncompressed part.
   */
  const COMPRESSED_AT = () => new Date("2010-03-10T00:00:00Z")
  const COMPRESSED_WINDOW = {
    newerThan: "2009-01-01T00:00:00Z",
    olderThan: "2011-01-01T00:00:00Z",
  }
  const COMPRESSED_RANGE = () => ({
    since: new Date("2010-03-01T00:00:00Z"),
    until: COMPRESSED_AT(),
  })
  const PAGE_LIMIT = 31

  /**
   * Compresses the chunks of the fixed window, inside the (rolled back)
   * transaction. `recompress => true` also folds rows into an already compressed
   * chunk. The own-rows check is scoped to this test's workspace: `ONLY <chunk>`
   * scans just the chunk's own heap, the uncompressed part (the compressed
   * batches live in a compress_hyper_* table), so none of this test's rows may
   * be there.
   */
  const compressOldChunks = async (tx: DatabaseClient, workspaceId: string) => {
    const chunks = await tx.execute<{ chunk: string }>(sql`
      SELECT c::text AS chunk, compress_chunk(c, if_not_compressed => true, recompress => true)
      FROM show_chunks('"ConversionEvent"', older_than => ${COMPRESSED_WINDOW.olderThan}::timestamptz, newer_than => ${COMPRESSED_WINDOW.newerThan}::timestamptz) c
    `)
    for (const { chunk } of chunks.rows) {
      const uncompressed = await tx.execute<{ count: string }>(sql`
        SELECT count(*) FROM ONLY ${sql.raw(chunk)} WHERE "workspaceId" = ${workspaceId}::bigint
      `)
      expect(
        Number(uncompressed.rows[0]?.count),
        `rows of this test must not stay uncompressed in ${chunk} before EXPLAIN`,
      ).toBe(0)
    }
  }

  type PlanNode = {
    "Custom Plan Provider"?: string
    "Actual Rows"?: number
    "Actual Loops"?: number
    Plans?: PlanNode[]
  }

  /** Rows the compressed chunks handed up, summed over the plan (the "rows read" of the page). */
  const decompressedRows = (node: PlanNode): number =>
    (["ColumnarScan", "DecompressChunk"].includes(
      node["Custom Plan Provider"] ?? "",
    )
      ? (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1)
      : 0) +
    (node.Plans ?? []).reduce((sum, child) => sum + decompressedRows(child), 0)

  const explainRowsRead = async (
    tx: DatabaseClient,
    query: ReturnType<typeof sql>,
  ): Promise<number> => {
    const plan = await tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
      sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
    )
    return decompressedRows(plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {})
  }

  const seedCompressed = async (
    tx: DatabaseClient,
    workspaceId: string,
    workspaces: string,
    perWorkspace: number,
  ) => {
    await tx.execute(sql`
      INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
        "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
      SELECT 'mc_c_' || w.id || '_' || n, ${COMPRESSED_AT().toISOString()}::timestamptz - (n || ' minutes')::interval,
        w.id, 'metaCapi', w.id || '_' || n, 'meta', 'meta:messenger:' || (n % 20), 'messenger', 'purchase', 'Purchase',
        'flow', 'flowStep', 'sent', now()
      FROM (${sql.raw(workspaces)}) w, generate_series(1, ${perWorkspace}::int) AS g(n)
    `)
    await compressOldChunks(tx, workspaceId)
    await tx.execute(sql`ANALYZE "ConversionEvent"`)
    return workspaceId
  }

  test("a history page reads at most LIMIT rows of a compressed chunk, among many workspaces", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const [owner] = await tx
        .select({ id: schema.userModel.id })
        .from(schema.userModel)
        .limit(1)
      await tx.execute(sql`
        INSERT INTO "Workspace" ("id", "name", "ownerId")
        SELECT ${workspaceId}::bigint + n, 'plan-' || n, ${owner?.id}::bigint FROM generate_series(1, 200) AS g(n)
      `)
      await seedCompressed(
        tx,
        workspaceId,
        `SELECT ${workspaceId}::bigint + n AS id FROM generate_series(1, 200) AS g(n) UNION ALL SELECT ${workspaceId}::bigint`,
        150,
      )
      const range = COMPRESSED_RANGE()

      const rowsRead = await explainRowsRead(
        tx,
        sql`
          SELECT * FROM "ConversionEvent" e
          WHERE e."workspaceId" = ${workspaceId}::bigint
            AND e."occurredAt" >= ${range.since.toISOString()}::timestamptz
            AND e."occurredAt" <= ${range.until.toISOString()}::timestamptz
          ORDER BY e."occurredAt" DESC, e."id" DESC LIMIT ${PAGE_LIMIT}
        `,
      )

      expect(rowsRead).toBeGreaterThan(0)
      expect(rowsRead).toBeLessThanOrEqual(PAGE_LIMIT)
    })
  })

  test("page 2 of a compressed chunk reads at most LIMIT rows after the cursor, not the rows before it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await seedCompressed(
        tx,
        workspaceId,
        `SELECT ${workspaceId}::bigint AS id`,
        3000,
      )
      const range = COMPRESSED_RANGE()
      const cursorTime = new Date(
        COMPRESSED_AT().getTime() - 2500 * 60_000,
      ).toISOString()

      const rowsRead = await explainRowsRead(
        tx,
        sql`
          SELECT * FROM "ConversionEvent" e
          WHERE e."workspaceId" = ${workspaceId}::bigint
            AND e."occurredAt" >= ${range.since.toISOString()}::timestamptz
            AND e."occurredAt" <= ${cursorTime}::timestamptz
            AND (e."occurredAt" < ${cursorTime}::timestamptz
              OR (e."occurredAt" = ${cursorTime}::timestamptz AND e."id" < ${`mc_c_${workspaceId}_2500`}))
          ORDER BY e."occurredAt" DESC, e."id" DESC LIMIT ${PAGE_LIMIT}
        `,
      )

      expect(rowsRead).toBeGreaterThan(0)
      expect(rowsRead).toBeLessThanOrEqual(PAGE_LIMIT)
    })
  })

  type ScanNode = PlanNode & { "Relation Name"?: string; Plans?: ScanNode[] }

  /** The most rows any scan of a chunk (compressed or not) handed up. */
  const maxChunkScanRows = (node: ScanNode): number =>
    Math.max(
      node["Relation Name"]?.startsWith("_hyper_") ||
        ["ColumnarScan", "DecompressChunk"].includes(
          node["Custom Plan Provider"] ?? "",
        )
        ? (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1)
        : 0,
      ...(node.Plans ?? []).map(maxChunkScanRows),
    )

  test("with a large uncompressed newest chunk and compressed chunks in range, page 1 and a cursor page each read at most LIMIT rows per chunk", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      // 20,000 recent rows (the newest, uncompressed chunk) and 2,000 old ones.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_new_' || n, now() - interval '1 day' - (n || ' seconds')::interval, ${workspaceId}::bigint,
          'metaCapi', 'n' || n, 'meta', 'meta:messenger:1', 'messenger', 'purchase', 'Purchase', 'flow', 'flowStep', 'sent', now()
        FROM generate_series(1, 20000) AS g(n)
      `)
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_old_' || n, ${COMPRESSED_AT().toISOString()}::timestamptz - (n || ' seconds')::interval, ${workspaceId}::bigint,
          'metaCapi', 'o' || n, 'meta', 'meta:messenger:1', 'messenger', 'purchase', 'Purchase', 'flow', 'flowStep', 'sent', now()
        FROM generate_series(1, 2000) AS g(n)
      `)
      await compressOldChunks(tx, workspaceId)
      await tx.execute(sql`ANALYZE "ConversionEvent"`)
      const range = { ...COMPRESSED_RANGE(), until: new Date() }
      const explain = async (query: ReturnType<typeof sql>) => {
        const plan = await tx.execute<{ "QUERY PLAN": { Plan: ScanNode }[] }>(
          sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
        )
        return maxChunkScanRows(plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {})
      }

      const firstPage = await explain(sql`
        SELECT * FROM "ConversionEvent" e
        WHERE e."workspaceId" = ${workspaceId}::bigint
          AND e."occurredAt" >= ${range.since.toISOString()}::timestamptz
          AND e."occurredAt" <= ${range.until.toISOString()}::timestamptz
        ORDER BY e."occurredAt" DESC, e."id" DESC LIMIT ${PAGE_LIMIT}
      `)
      const cursorTime = new Date(
        Date.now() - 86_400_000 - 10_000 * 1000,
      ).toISOString()
      const cursorPage = await explain(sql`
        SELECT * FROM "ConversionEvent" e
        WHERE e."workspaceId" = ${workspaceId}::bigint
          AND e."occurredAt" >= ${range.since.toISOString()}::timestamptz
          AND e."occurredAt" <= ${cursorTime}::timestamptz
          AND (e."occurredAt" < ${cursorTime}::timestamptz OR e."id" < 'mc_new_zzz')
        ORDER BY e."occurredAt" DESC, e."id" DESC LIMIT ${PAGE_LIMIT}
      `)

      // A merge across chunks may read one row ahead; the rows of the 20,000 are not read.
      expect(firstPage).toBeLessThanOrEqual(PAGE_LIMIT + 1)
      expect(cursorPage).toBeLessThanOrEqual(PAGE_LIMIT + 1)
    })
  })

  const inFlightPlan = async (
    tx: DatabaseClient,
    table: "MetaCapiEvent" | "AdsConversionEvent",
    workspaceId: string,
  ): Promise<string> => {
    const statusFilter =
      table === "MetaCapiEvent"
        ? sql`e."capiStatus" IN ('pending', 'sending')`
        : sql`e."capiStatus" = 'pending'`
    const publicId =
      table === "MetaCapiEvent"
        ? sql`'mc_' || e.id::text`
        : sql`'ac_' || e.id::text`
    const plan = await tx.execute<{ "QUERY PLAN": string }>(sql`
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT * FROM ${sql.raw(`"${table}"`)} e
      WHERE e."workspaceId" = ${workspaceId}::bigint AND ${statusFilter}
        AND e."occurredAt" >= ${WIDE.since.toISOString()}::timestamptz AND e."occurredAt" <= ${WIDE.until.toISOString()}::timestamptz
      ORDER BY e."occurredAt" DESC, (${publicId}) COLLATE "C" DESC LIMIT 31
    `)
    return plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
  }

  test("a workspace's in-flight Meta page touches only its own rows through the partial index (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx)
      const theirs = await seedWorkspace(tx)
      // 5,000 pending rows of another workspace and 40 of ours, among 40,000 finished ones.
      await tx.execute(sql`
        INSERT INTO "MetaCapiEvent" ("id", "workspaceId", "channel", "integrationId", "eventName", "actionSource",
          "userData", "source", "sourceKey", "occurredAt", "capiStatus", "attempt", "createdAt", "updatedAt")
        SELECT ${mine.workspaceId}::bigint + n + w.i * 1000000, w.id, 'messenger', ${mine.integrationId}::bigint, 'Purchase',
          'physical_store', '{"em":["x"]}'::jsonb, 'offline', 'plan-' || w.id || '-' || n,
          ${T0.toISOString()}::timestamptz - (n || ' seconds')::interval,
          CASE WHEN (w.id = ${theirs.workspaceId}::bigint AND n <= 5000) OR (w.id = ${mine.workspaceId}::bigint AND n % 1000 = 0)
            THEN 'pending' ELSE 'sent' END, 0, now(), now()
        FROM (VALUES (${mine.workspaceId}::bigint, 1), (${theirs.workspaceId}::bigint, 2)) AS w(id, i), generate_series(1, 40000) AS g(n)
      `)
      await tx.execute(sql`ANALYZE "MetaCapiEvent"`)

      const text = await inFlightPlan(tx, "MetaCapiEvent", mine.workspaceId)

      expect(text).toContain(
        "MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx",
      )
      expect(text).toMatch(WORKSPACE_IN_INDEX_COND)
      expect(text).not.toContain("Seq Scan")
      // 40 pending rows are ours; none of the other workspace's 5,000 is visited.
      expect(Number(INDEX_SCAN_ROWS.exec(text)?.[1])).toBeLessThanOrEqual(40)
    })
  })

  test("a rule filter on the history reads only that rule's rows of the workspace through the ruleId partial index (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx)
      const theirs = await seedWorkspace(tx)
      // 40 rule events of ours among 40,000 rows with no rule, and 5,000 events of the same rule id in another workspace.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "ruleId", "recordedAt")
        SELECT 'ac_rule_' || w.id || '_' || n, ${T0.toISOString()}::timestamptz - (n || ' seconds')::interval,
          w.id, 'adsConversion', w.id || '_' || n, 'meta', 'meta:messenger:1', 'messenger', 'purchase', 'Purchase',
          'autoSend', 'rule', 'sent',
          CASE WHEN (w.id = ${mine.workspaceId}::bigint AND n % 1000 = 0) OR (w.id = ${theirs.workspaceId}::bigint AND n <= 5000)
            THEN 88 END, now()
        FROM (VALUES (${mine.workspaceId}::bigint), (${theirs.workspaceId}::bigint)) AS w(id), generate_series(1, 40000) AS g(n)
      `)
      await tx.execute(sql`ANALYZE "ConversionEvent"`)

      const plan = await tx.execute<{ "QUERY PLAN": string }>(sql`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT * FROM "ConversionEvent" e
        WHERE e."workspaceId" = ${mine.workspaceId}::bigint AND e."ruleId" = 88::bigint
          AND e."occurredAt" >= ${WIDE.since.toISOString()}::timestamptz AND e."occurredAt" <= ${WIDE.until.toISOString()}::timestamptz
        ORDER BY e."occurredAt" DESC, e."id" DESC LIMIT 31
      `)
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n")

      const lines = text.split("\n")
      // Chunk indexes carry the parent name truncated to 63 bytes: "_hyper_N_M_chunk_ConversionEvent_workspaceId_ruleId_occurre".
      const ruleIndexScans = lines.filter((line) =>
        line.includes("ConversionEvent_workspaceId_ruleId_occurre"),
      )
      expect(ruleIndexScans.length).toBeGreaterThan(0)
      // Chunks seeded by other tests may plan a Seq Scan the executor never reaches; none may run.
      expect(
        lines.filter(
          (line) =>
            line.includes("Seq Scan") && !line.includes("never executed"),
        ),
      ).toEqual([])
      // None of the other workspace's 5,000 rule events and none of our 39,960 rule-less rows is visited.
      const visited = ruleIndexScans.reduce(
        (sum, line) => sum + Number(ACTUAL_ROWS.exec(line)?.[1] ?? 0),
        0,
      )
      expect(visited).toBeLessThanOrEqual(40)
    })
  })

  test("a workspace's in-flight Auto send page touches only its own rows through the partial index (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx)
      const theirs = await seedWorkspace(tx)
      await tx.execute(sql`
        INSERT INTO "AdsConversionEvent" ("id", "workspaceId", "channel", "integrationMessengerId", "source", "eventType",
          "occurredAt", "sourceEventId", "capiStatus", "createdAt", "updatedAt")
        SELECT ${mine.workspaceId}::bigint + n + w.i * 1000000, w.id, 'messenger',
          CASE WHEN w.id = ${mine.workspaceId}::bigint THEN ${mine.integrationId}::bigint ELSE ${theirs.integrationId}::bigint END,
          'rule', 'lead', ${T0.toISOString()}::timestamptz - (n || ' seconds')::interval, 'plan-' || w.id || '-' || n,
          CASE WHEN (w.id = ${theirs.workspaceId}::bigint AND n <= 5000) OR (w.id = ${mine.workspaceId}::bigint AND n % 1000 = 0)
            THEN 'pending' ELSE 'sent' END::"adsConversionCapiStatus", now(), now()
        FROM (VALUES (${mine.workspaceId}::bigint, 1), (${theirs.workspaceId}::bigint, 2)) AS w(id, i), generate_series(1, 40000) AS g(n)
      `)
      await tx.execute(sql`ANALYZE "AdsConversionEvent"`)

      const text = await inFlightPlan(
        tx,
        "AdsConversionEvent",
        mine.workspaceId,
      )

      expect(text).toContain(
        "AdsConversionEvent_pending_workspaceId_occurredAt_id_idx",
      )
      expect(text).toMatch(WORKSPACE_IN_INDEX_COND)
      expect(text).not.toContain("Seq Scan")
      expect(Number(INDEX_SCAN_ROWS.exec(text)?.[1])).toBeLessThanOrEqual(40)
    })
  })

  test("the stat aggregate reads one workspace's days through the primary key (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const [owner] = await tx
        .select({ id: schema.userModel.id })
        .from(schema.userModel)
        .limit(1)
      await tx.execute(sql`
        INSERT INTO "Workspace" ("id", "name", "ownerId")
        SELECT ${workspaceId}::bigint + n, 'stat-' || n, ${owner?.id}::bigint FROM generate_series(1, 100) AS g(n)
      `)
      await tx.execute(sql`
        INSERT INTO "ConversionDailyStat" ("workspaceId", "period", "localDate", "destinationKey", "platform", "event",
          "source", "status", "currency", "count", "valueSum")
        SELECT w.id, 'day', DATE '2026-01-01' + d.n, 'meta:messenger:' || k.n, 'meta', 'purchase', 'autoSend', 'sent', 'USD', 1, 1
        FROM (SELECT id FROM "Workspace" WHERE "name" LIKE 'stat-%' UNION ALL SELECT ${workspaceId}::bigint) w,
          generate_series(0, 300) AS d(n), generate_series(1, 3) AS k(n)
      `)
      await tx.execute(sql`ANALYZE "ConversionDailyStat"`)
      const plan = await tx.execute<{ "QUERY PLAN": string }>(sql`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT "localDate", "event", "source", "status", "currency", SUM("count"), SUM("valueSum")
        FROM "ConversionDailyStat"
        WHERE "workspaceId" = ${workspaceId}::bigint AND "period" = 'day'
          AND "localDate" >= DATE '2026-03-01' AND "localDate" <= DATE '2026-03-31'
        GROUP BY "localDate", "event", "source", "status", "currency"
      `)
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
      expect(text).toContain("ConversionDailyStat_pkey")
      expect(text).not.toContain("Seq Scan")
    })
  })

  test("a send that carried a test code is left out of the stats and today's live count", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_1", T0),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        historyRow(workspaceId, "mc_2", T0, { isTest: true }),
        tx,
      )
      await conversionStatRepository.recomputeDay(
        { workspaceId, localDate: "2026-12-02", timezone: "UTC" },
        tx,
      )

      const stat = await conversionStatRepository.aggregateRange(
        { workspaceId, since: "2026-12-02", until: "2026-12-02" },
        tx,
      )
      const live = await conversionEventRepository.aggregateLive(
        { workspaceId, ...WIDE },
        tx,
      )
      expect(stat.reduce((sum, row) => sum + row.count, 0)).toBe(1)
      expect(live.reduce((sum, row) => sum + row.count, 0)).toBe(1)
      // The event still lists, marked as a test.
      const listed = await conversionEventRepository.listKeyset(
        { workspaceId, ...WIDE, limit: 10 },
        tx,
      )
      expect(listed.map((row) => [row.id, row.isTest]).sort()).toEqual([
        ["mc_1", false],
        ["mc_2", true],
      ])
    })
  })

  test("an in-flight row that already has a history row (a retry) is not counted again", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const retried = await insertMeta(tx, ws)
      const fresh = await insertMeta(tx, ws)
      await conversionEventRepository.recordTerminal(
        historyRow(ws.workspaceId, `mc_${retried}`, T0, {
          originId: retried,
          status: "failed",
        }),
        tx,
      )
      const adsRetried = await insertAds(tx, ws)
      await insertAds(tx, ws)
      await conversionEventRepository.recordTerminal(
        historyRow(ws.workspaceId, `ac_${adsRetried}`, T0, {
          originStore: "adsConversion",
          originId: adsRetried,
          status: "failed",
        }),
        tx,
      )

      const meta = await conversionEventRepository.aggregateInFlightMetaCapi(
        { workspaceId: ws.workspaceId, ...WIDE },
        tx,
      )
      const ads =
        await conversionEventRepository.aggregateInFlightAdsConversion(
          { workspaceId: ws.workspaceId, ...WIDE },
          tx,
        )
      expect(meta.reduce((sum, row) => sum + row.count, 0)).toBe(1)
      expect(ads.reduce((sum, row) => sum + row.count, 0)).toBe(1)
      // The list still returns both, so a page can show the newer generation.
      const listed = await conversionEventRepository.listInFlightMetaCapi(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 10 },
        tx,
      )
      expect(listed.map((row) => row.event.id).sort()).toEqual(
        [retried, fresh].sort(),
      )
    })
  })

  test("a status-filtered list leaves out a history row whose event was retried and is in flight again, and keeps the rest", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      // History recorded attempt 1 for all four. Only `retried` has a newer generation in flight.
      const retried = await insertMeta(tx, ws, { attempt: 2 })
      const tie = await insertMeta(tx, ws, { attempt: 1 })
      const ended = await insertMeta(tx, ws, {
        attempt: 2,
        capiStatus: "failed",
      })
      const plain = await insertMeta(tx, ws, { capiStatus: "failed" })
      for (const id of [retried, tie, ended, plain]) {
        await conversionEventRepository.recordTerminal(
          historyRow(ws.workspaceId, `mc_${id}`, T0, {
            originId: id,
            status: "failed",
            attempts: 1,
          }),
          tx,
        )
      }

      const failed = await conversionEventRepository.listKeyset(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 10, status: "failed" },
        tx,
      )

      expect(failed.map((row) => row.originId).sort()).toEqual(
        [tie, ended, plain].sort(),
      )
      // Without a status the history row is kept: the merge drops it for the newer generation.
      const all = await conversionEventRepository.listKeyset(
        { workspaceId: ws.workspaceId, ...WIDE, limit: 10 },
        tx,
      )
      expect(all.map((row) => row.originId).sort()).toEqual(
        [retried, tie, ended, plain].sort(),
      )
    })
  })

  test("listWithTestCode names the integrations that have a Page-wide test code, per workspace, in one query per channel", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const withCode = await seedWorkspace(tx)
      const without = await seedWorkspace(tx)
      await tx.execute(
        sql`UPDATE "IntegrationMessenger" SET "capiTestEventCode" = 'TEST1' WHERE "id" = ${withCode.integrationId}::bigint`,
      )

      const found = await metaCapiDestinationRepository.listWithTestCode(
        [
          {
            workspaceId: withCode.workspaceId,
            channel: "messenger",
            integrationId: withCode.integrationId,
          },
          {
            workspaceId: without.workspaceId,
            channel: "messenger",
            integrationId: without.integrationId,
          },
          // The right integration under the wrong workspace is not trusted.
          {
            workspaceId: without.workspaceId,
            channel: "messenger",
            integrationId: withCode.integrationId,
          },
        ],
        tx,
      )

      expect([...found]).toEqual([`messenger:${withCode.integrationId}`])
      expect(
        await metaCapiDestinationRepository.listWithTestCode([], tx),
      ).toEqual(new Set())
    })
  })
})
