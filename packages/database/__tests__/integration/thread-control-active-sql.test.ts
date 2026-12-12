// @vitest-environment node

/**
 * Parity of `isThreadControlActiveSql` with `resolveThreadControlState` on a
 * real PostgreSQL, on the boundaries (the 24h rule, the channel expiry that
 * replaces it, no reference time). Run with
 * `pnpm --filter @chatbotx.io/database test:db`; read-only (no table is touched).
 */
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  resolveThreadControlState,
  THREAD_IDLE_AFTER_MS,
} from "../../src/partials/thread-control"
import { isThreadControlActiveSql } from "../../src/queries/thread-control"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

/** Offsets from the database's NOW() in milliseconds; `null` = the column is NULL. */
type Offset = number | null

const HOUR = 60 * 60 * 1000
const ACTIVITY_OFFSETS: readonly Offset[] = [
  null,
  0,
  -1,
  -(THREAD_IDLE_AFTER_MS - 1),
  -THREAD_IDLE_AFTER_MS,
  -(THREAD_IDLE_AFTER_MS + 1),
  -48 * HOUR,
]
const EXPIRY_OFFSETS: readonly Offset[] = [null, 1, 0, -1, HOUR, -HOUR]

const column = (name: string) => sql.raw(`"${name}"`)
const predicate = new PgDialect().sqlToQuery(
  isThreadControlActiveSql({
    lastIncomingMessageAt: column("l"),
    threadControlUpdatedAt: column("u"),
    threadOwnerExpiresAt: column("e"),
  }),
).sql

const cases = EXPIRY_OFFSETS.flatMap((expiry) =>
  ACTIVITY_OFFSETS.flatMap((incoming) =>
    ACTIVITY_OFFSETS.map((updated) => ({ expiry, incoming, updated })),
  ),
)

const at = (offset: Offset): string =>
  offset === null
    ? "NULL::timestamptz"
    : `NOW() + (${offset} * INTERVAL '1 millisecond')`

describe.skipIf(!databaseUrl)("isThreadControlActiveSql on Postgres", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  test.each(
    cases,
  )("expiry $expiry, last incoming $incoming, last transition $updated agrees with resolveThreadControlState", async ({
    expiry,
    incoming,
    updated,
  }) => {
    const result = await client.query(
      `SELECT NOW() AS now, "l", "u", "e", ${predicate} AS active FROM (SELECT ${at(incoming)} AS "l", ${at(updated)} AS "u", ${at(expiry)} AS "e") AS t`,
    )
    const row = result.rows[0] as {
      now: Date
      l: Date | null
      u: Date | null
      e: Date | null
      active: boolean
    }

    const resolved = resolveThreadControlState({
      state: "owned",
      lastIncomingMessageAt: row.l,
      threadControlUpdatedAt: row.u,
      threadOwnerExpiresAt: row.e,
      now: row.now,
    })

    expect(row.active).toBe(resolved !== "idle")
  })
})
