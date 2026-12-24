// @vitest-environment node

/**
 * The ads reports read `AdvertisingAttributionFact` through a covering index
 * whose INCLUDE list only exists in its SQL migration (drizzle cannot declare
 * INCLUDE, so `db:check-drift` cannot see it). This checks the migrated
 * catalog: the parent index and one attached, valid copy on every partition,
 * each with the exact key and INCLUDE columns.
 *
 * Requires a migrated database: `pnpm --filter @chatbotx.io/database test:db`.
 */
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const TABLE = "AdvertisingAttributionFact"
const PARENT_INDEX = "AdvertisingAttributionFact_report_idx"
const PARTITION_COUNT = 32
const KEY_COLUMNS = ["workspaceId", "outcomeType", "outcomeOccurredAt"]
const INCLUDE_COLUMNS = [
  "attributionVersion",
  "state",
  "network",
  "adKey",
  "campaignId",
  "contactId",
  "referralEventId",
  "channel",
  "inboxId",
  "touchAt",
  "orderStatus",
  "paymentStatus",
  "orderAcceptedAt",
  "orderAcceptedAtSource",
  "value",
  "currency",
]

interface IndexRow {
  include_columns: string[]
  index_name: string
  key_columns: string[]
  ready: boolean
  table_name: string
  valid: boolean
}

// Key columns are the first `indnkeyatts` entries of `indkey`, the INCLUDE
// columns the rest, both in declaration order.
const INDEX_COLUMNS_SQL = `
  SELECT ic.relname AS index_name, tc.relname AS table_name,
         i.indisvalid AS valid, i.indisready AS ready,
         ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, n)
               JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
               WHERE k.n <= i.indnkeyatts ORDER BY k.n) AS key_columns,
         ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, n)
               JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
               WHERE k.n > i.indnkeyatts ORDER BY k.n) AS include_columns
    FROM pg_index i
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_class tc ON tc.oid = i.indrelid`

describe.skipIf(!databaseUrl)("AdvertisingAttributionFact report index", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  test("the parent index is valid with the exact key and INCLUDE columns", async () => {
    const { rows } = await client.query<IndexRow>(
      `${INDEX_COLUMNS_SQL} WHERE i.indexrelid = to_regclass($1)`,
      [`public."${PARENT_INDEX}"`],
    )
    expect(rows).toEqual([
      {
        index_name: PARENT_INDEX,
        table_name: TABLE,
        valid: true,
        ready: true,
        key_columns: KEY_COLUMNS,
        include_columns: INCLUDE_COLUMNS,
      },
    ])
  })

  test("every partition has an attached, valid copy with the same columns", async () => {
    const { rows } = await client.query<IndexRow>(
      `${INDEX_COLUMNS_SQL}
        JOIN pg_inherits h ON h.inhrelid = i.indexrelid
       WHERE h.inhparent = to_regclass($1)
       ORDER BY tc.relname`,
      [`public."${PARENT_INDEX}"`],
    )
    const partitions = await client.query<{ name: string }>(
      "SELECT c.relname AS name FROM pg_inherits h JOIN pg_class c ON c.oid = h.inhrelid WHERE h.inhparent = to_regclass($1) ORDER BY c.relname",
      [`public."${TABLE}"`],
    )

    expect(partitions.rows).toHaveLength(PARTITION_COUNT)
    expect(rows.map((row) => row.table_name)).toEqual(
      partitions.rows.map((row) => row.name),
    )
    for (const row of rows) {
      expect(row).toEqual({
        index_name: `${row.table_name}_report_idx`,
        table_name: row.table_name,
        valid: true,
        ready: true,
        key_columns: KEY_COLUMNS,
        include_columns: INCLUDE_COLUMNS,
      })
    }
  })
})
