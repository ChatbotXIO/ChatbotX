// @vitest-environment node

/**
 * Real-SQL checks for the `ContactActivityTextReference` dictionary: the shape
 * its migration's self-check asserts, hash-partition routing, the unique and
 * CHECK constraints, and workspace purge. Runs only against an explicitly
 * configured local database after the approved migrations have been applied.
 * Every row is written under ids minted here and removed afterwards.
 */

import { createId } from "@chatbotx.io/utils"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import {
  PARTITIONED_WORKSPACE_TABLES,
  workspacePurgeRepository,
} from "../../src/repositories/workspace-purge"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const TABLE = "ContactActivityTextReference"
const PARTITION_COUNT = 32

describe.skipIf(!databaseUrl)("contact activity text reference", () => {
  let client: Client
  const workspaceIds: string[] = []

  const newWorkspaceId = () => {
    const id = createId()
    workspaceIds.push(id)
    return id
  }

  const insert = (input: {
    referenceType: string
    value: string
    workspaceId: string
  }) =>
    client.query(
      `INSERT INTO "${TABLE}" ("id", "workspaceId", "referenceType", "value")
       VALUES ($1, $2, $3, $4)`,
      [createId(), input.workspaceId, input.referenceType, input.value],
    )

  const rowCount = async (workspaceId: string) =>
    Number(
      (
        await client.query<{ count: string }>(
          `SELECT count(*) FROM "${TABLE}" WHERE "workspaceId" = $1`,
          [workspaceId],
        )
      ).rows[0]?.count,
    )

  const failure = async (statement: Promise<unknown>) => {
    try {
      await statement
    } catch (error) {
      return error as { code?: string; constraint?: string }
    }
    return null
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterEach(async () => {
    await client.query(`DELETE FROM "${TABLE}" WHERE "workspaceId" = ANY($1)`, [
      workspaceIds.splice(0),
    ])
  })

  afterAll(async () => {
    await client?.end()
  })

  test("has the partitions, keys and valid indexes the migration asserts", async () => {
    const partitions = await client.query<{ strategy: string; count: string }>(
      `SELECT partitioned.partstrat AS strategy,
              (SELECT count(*) FROM pg_inherits WHERE inhparent = partitioned.partrelid) AS count
         FROM pg_partitioned_table partitioned
        WHERE partitioned.partrelid = $1::regclass`,
      [`"${TABLE}"`],
    )
    expect(partitions.rows[0]?.strategy).toBe("h")
    expect(Number(partitions.rows[0]?.count)).toBe(PARTITION_COUNT)

    const partitionKey = await client.query<{ attname: string }>(
      `SELECT attribute.attname
         FROM pg_partitioned_table partitioned
         JOIN pg_attribute attribute
           ON attribute.attrelid = partitioned.partrelid
          AND attribute.attnum = ANY(partitioned.partattrs)
        WHERE partitioned.partrelid = $1::regclass`,
      [`"${TABLE}"`],
    )
    expect(partitionKey.rows.map((row) => row.attname)).toEqual(["workspaceId"])

    const primaryKey = await client.query<{ attname: string }>(
      `SELECT attribute.attname
         FROM pg_constraint constraint_record
         CROSS JOIN LATERAL unnest(constraint_record.conkey) WITH ORDINALITY key_column(attnum, ordinality)
         JOIN pg_attribute attribute
           ON attribute.attrelid = constraint_record.conrelid AND attribute.attnum = key_column.attnum
        WHERE constraint_record.conrelid = $1::regclass AND constraint_record.contype = 'p'
        ORDER BY key_column.ordinality`,
      [`"${TABLE}"`],
    )
    expect(primaryKey.rows.map((row) => row.attname)).toEqual([
      "workspaceId",
      "id",
    ])

    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = $1",
      [TABLE],
    )
    const definitions = new Map(
      indexes.rows.map((row) => [row.indexname, row.indexdef]),
    )
    expect(definitions.get(`${TABLE}_value_key`)).toContain(
      "CREATE UNIQUE INDEX",
    )
    expect(definitions.get(`${TABLE}_value_key`)).toContain(
      '("workspaceId", "referenceType", value)',
    )
    expect(definitions.get(`${TABLE}_type_id_idx`)).toContain(
      '("workspaceId", "referenceType", id)',
    )
    expect(definitions.get(`${TABLE}_value_prefix_idx`)).toContain(
      '("workspaceId", "referenceType", value text_pattern_ops, id)',
    )

    const invalid = await client.query<{ relname: string }>(
      `SELECT class.relname
         FROM pg_index
         JOIN pg_class class ON class.oid = pg_index.indexrelid
        WHERE NOT pg_index.indisvalid
          AND (pg_index.indrelid = $1::regclass
               OR pg_index.indrelid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = $1::regclass))`,
      [`"${TABLE}"`],
    )
    expect(invalid.rows).toEqual([])
  })

  test("a row lands in the hash partition PostgreSQL computes for its workspace", async () => {
    const ids = Array.from({ length: 12 }, newWorkspaceId)
    for (const workspaceId of ids) {
      await insert({ referenceType: "webPage", value: "/p", workspaceId })
    }

    const mismatches: string[] = []
    for (const workspaceId of ids) {
      const stored = await client.query<{ partition: string }>(
        `SELECT tableoid::regclass::text AS partition FROM "${TABLE}" WHERE "workspaceId" = $1`,
        [workspaceId],
      )
      const expected = await client.query<{ remainder: number }>(
        `SELECT remainder
           FROM generate_series(0, $2 - 1) AS remainder
          WHERE satisfies_hash_partition($1::regclass::oid, $2, remainder, $3::bigint)`,
        [`"${TABLE}"`, PARTITION_COUNT, workspaceId],
      )
      expect(expected.rows).toHaveLength(1)
      if (
        stored.rows[0]?.partition !==
        `"${TABLE}_p${expected.rows[0]?.remainder}"`
      ) {
        mismatches.push(workspaceId)
      }
    }
    expect(mismatches).toEqual([])
  })

  test("a value is unique per workspace and reference type", async () => {
    const workspaceId = newWorkspaceId()
    const otherWorkspaceId = newWorkspaceId()
    const row = { referenceType: "webPage", value: "/pricing", workspaceId }
    await insert(row)

    // A partition reports its own generated index name, so only the code is
    // asserted; the primary key cannot collide (the id is minted per insert).
    expect((await failure(insert(row)))?.code).toBe("23505")

    await insert({ ...row, referenceType: "webParam" })
    await insert({ ...row, workspaceId: otherWorkspaceId })
    expect(await rowCount(workspaceId)).toBe(2)
    expect(await rowCount(otherWorkspaceId)).toBe(1)
  })

  test("rejects a reference type that is not webPage or webParam", async () => {
    const error = await failure(
      insert({
        referenceType: "flow",
        value: "/x",
        workspaceId: newWorkspaceId(),
      }),
    )
    expect(error?.code).toBe("23514")
    expect(error?.constraint).toBe(`${TABLE}_referenceType_check`)
  })

  test("workspace purge removes every row of the workspace and no other", async () => {
    const spec = PARTITIONED_WORKSPACE_TABLES.find(
      (candidate) => candidate.table === TABLE,
    )
    if (!spec) {
      throw new Error(`${TABLE} is not registered for workspace purge`)
    }
    const workspaceId = newWorkspaceId()
    const otherWorkspaceId = newWorkspaceId()
    for (let index = 0; index < 5; index += 1) {
      await insert({
        referenceType: index % 2 ? "webPage" : "webParam",
        value: `value-${index}`,
        workspaceId,
      })
    }
    await insert({
      referenceType: "webPage",
      value: "keep",
      workspaceId: otherWorkspaceId,
    })

    const batches: number[] = []
    for (;;) {
      const deleted = await workspacePurgeRepository.deletePartitionedBatch(
        spec,
        workspaceId,
        2,
      )
      if (deleted === 0) {
        break
      }
      batches.push(deleted)
    }

    expect(batches).toEqual([2, 2, 1])
    expect(
      await workspacePurgeRepository.hasPartitionedWorkspaceRows(
        spec,
        workspaceId,
      ),
    ).toBe(false)
    expect(await rowCount(otherWorkspaceId)).toBe(1)
  })
})
