// @vitest-environment node

import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import {
  contactConversionRepository,
  contactSegmentIdsQuery,
  contactsByIdsQuery,
} from "../../src/repositories/contact-conversion"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { withRolledBackTransaction } from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

/**
 * The retarget audience page reads the per-contact summary through its own
 * primary key: with many workspaces the rows read stay bounded by the page, not
 * by the number of contacts. Run with `pnpm --filter @chatbotx.io/database test:db`.
 */

const databaseUrl = realDatabaseUrl()
const WORKSPACES = 20
const CONTACTS_PER_WORKSPACE = 2000
const PAGE = 100

type PlanNode = {
  "Relation Name"?: string
  "Actual Rows"?: number
  "Actual Loops"?: number
  Plans?: PlanNode[]
}

/** Rows a plan read from one relation, summed over its scans. */
const rowsReadFrom = (node: PlanNode, relation: string): number =>
  (node["Relation Name"] === relation
    ? (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1)
    : 0) +
  (node.Plans ?? []).reduce(
    (sum, child) => sum + rowsReadFrom(child, relation),
    0,
  )

describe.skipIf(!databaseUrl)("contact conversion segment page", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, schema, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const seed = async (tx: DatabaseClient) => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [owner] = await tx
      .insert(schema.userModel)
      .values({ email: `segment-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [first] = await tx
      .insert(schema.workspaceModel)
      .values({ name: `segment-${suffix}`, ownerId: owner?.id ?? "" })
      .returning({ id: schema.workspaceModel.id })
    const workspaceId = first?.id ?? ""
    await tx.execute(sql`
      INSERT INTO "Workspace" ("id", "name", "ownerId")
      SELECT ${workspaceId}::bigint + n, 'segment-other-' || n, ${owner?.id}::bigint
      FROM generate_series(1, ${WORKSPACES}) AS g(n)
    `)
    // Ids far above the real ones, unique per (workspace index, contact index).
    await tx.execute(sql`
      INSERT INTO "Contact" ("id", "workspaceId", "firstName")
      SELECT 8000000000000000000 + w.n * 100000 + h.n, ${workspaceId}::bigint + w.n, 'c'
      FROM generate_series(0, ${WORKSPACES}) AS w(n),
        generate_series(1, ${CONTACTS_PER_WORKSPACE}) AS h(n)
    `)
    await tx.execute(sql`
      INSERT INTO "ContactConversion"
        ("workspaceId", "contactId", "eventType", "adId", "channel", "integrationId", "occurredDate")
      SELECT "workspaceId", "id", 'lead', 'ad-1', 'messenger', 1, DATE '2026-11-01'
      FROM "Contact" WHERE "firstName" = 'c' AND "workspaceId" >= ${workspaceId}::bigint
        AND "workspaceId" <= ${workspaceId}::bigint + ${WORKSPACES} AND "id" % 7 = 0
    `)
    await tx.execute(sql`ANALYZE "Contact"`)
    await tx.execute(sql`ANALYZE "ContactConversion"`)
    return workspaceId
  }

  test("pages through the matching contacts in contact order, then ends", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seed(tx)
      const input = {
        workspaceId,
        segment: "leads" as const,
        since: new Date("2026-01-01T00:00:00Z"),
        until: new Date("2026-12-31T00:00:00Z"),
        limit: PAGE,
      }

      const seen: string[] = []
      let afterId: string | undefined
      for (let page = 0; page < 50; page++) {
        const result = await contactConversionRepository.listContactsBySegment(
          { ...input, afterId },
          tx,
        )
        seen.push(...result.rows.map((row) => row.id))
        afterId = result.rows.at(-1)?.id
        if (!(result.hasMore && afterId)) {
          break
        }
      }

      expect(seen.length).toBeGreaterThan(PAGE)
      expect(new Set(seen).size).toBe(seen.length)
      expect([...seen].sort((a, b) => Number(BigInt(a) - BigInt(b)))).toEqual(
        seen,
      )
    })
  })

  test("a page reads the page's contacts, never the other workspaces' (EXPLAIN ANALYZE of the statements the repository runs)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seed(tx)
      const input = {
        workspaceId,
        segment: "leads" as const,
        since: new Date("2026-01-01T00:00:00Z"),
        until: new Date("2026-12-31T00:00:00Z"),
        limit: PAGE,
      }
      const explain = async (built: { sql: string; params: unknown[] }) => {
        // The transaction runs on this connection, so the plan sees its rows.
        const result = await client.query<{
          "QUERY PLAN": { Plan: PlanNode }[]
        }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${built.sql}`, built.params)
        return result.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {}
      }

      const idsPlan = await explain(contactSegmentIdsQuery(input, tx).toSQL())
      const ids = (await contactSegmentIdsQuery(input, tx))
        .slice(0, PAGE)
        .map((row) => row.contactId)
      const contactsPlan = await explain(
        contactsByIdsQuery(workspaceId, ids, tx).toSQL(),
      )

      // 21 workspaces x 2,000 contacts exist and one workspace has ~285 matches:
      // the page reads its own PAGE + 1 summary rows' worth, and only its contacts.
      expect(rowsReadFrom(idsPlan, "ContactConversion")).toBeLessThan(
        CONTACTS_PER_WORKSPACE,
      )
      expect(rowsReadFrom(contactsPlan, "Contact")).toBeLessThanOrEqual(PAGE)
    })
  })
})
