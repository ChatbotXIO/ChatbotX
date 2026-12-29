// @vitest-environment node

/**
 * The query plans of the connect link hot paths on a seeded database, inside a
 * transaction that is rolled back (nothing is left behind). Counting a
 * bundle's occupied slots runs under the bundle lock on every Connect click, so
 * it must look a child's session up through `ConnectSession_connectLinkId_idx`
 * and never walk the unexpired sessions of every workspace. The per-minute
 * legacy expiry scan must be served by its own partial index, not by the
 * `expiresAt` index that holds every attempt of every standing link. Runs only
 * against an explicitly configured local database after the approved
 * migrations have been applied.
 */

import { createId } from "@chatbotx.io/utils"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { connectLinkRepository } from "../../src/repositories/connect-link/repository"
import { connectLinkBundleRepository } from "../../src/repositories/connect-link-bundle/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

/** Sessions of other workspaces that are unexpired and in flight: what a plain EXISTS would hash. */
// Bulk rows take ids from a block below the generator's first possible id (its
// timestamp field starts at 2004-02-01 and is far past 1e12 / 2^14 ms today), so
// ids minted by test files running in parallel can never land inside a range.
let bulkIdCursor = 1_000_000_000_000
const reserveBulkIds = (count: number): string => {
  const base = bulkIdCursor
  bulkIdCursor += count + 1
  return String(base)
}

const NOISE_SESSIONS = 300_000
/** Attempts of another workspace's standing link that are past their deadline, unrecorded. */
const NOISE_CHILDREN = 100_000
const LEGACY_EXPIRED = 50
/** Attempts of the counted bundle whose visitors left: unfinished, bound to a session that expired. */
const ABANDONED_ATTEMPTS = 3000

const SESSION_BY_LINK_INDEX = /ConnectSession_connectLinkId_idx/
const SESSION_BY_EXPIRY_INDEX = /ConnectSession_expiresAt_idx/
const SEQ_SCAN_ON_SESSION = /Seq Scan on "ConnectSession"/
const HASH_NODE = /Hash/
const LEGACY_EXPIRY_INDEX = /ConnectLink_legacy_unrecorded_expiry_idx/
const LINK_BY_EXPIRY_INDEX = /ConnectLink_expiresAt_idx/
const SEQ_SCAN_ON_LINK = /Seq Scan on "ConnectLink"/

type LoggedQuery = { sql: string; params: unknown[] }

describe.skipIf(!databaseUrl)("connect link query plans", () => {
  let client: Client
  let db: DatabaseClient
  let workspaceId: string
  let bundleId: string
  const logged: LoggedQuery[] = []

  const seedWorkspace = async (name: string) => {
    const ownerId = createId()
    const id = createId()
    await client.query(`INSERT INTO "User" ("id", "email") VALUES ($1, $2)`, [
      ownerId,
      `plan-${ownerId}@example.test`,
    ])
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "ownerId") VALUES ($1, $2, $3)`,
      [id, name, ownerId],
    )
    const bundle = createId()
    await client.query(
      `INSERT INTO "ConnectLinkBundle" ("id", "workspaceId", "name", "providers", "tokenHash")
       VALUES ($1, $2, 'plan', ARRAY['messenger'], $3)`,
      [bundle, id, `plan-bundle-${bundle}`],
    )
    return { workspaceId: id, bundleId: bundle }
  }

  /** One attempt of the bundle; `session` is how its bound session looks, if it has one. */
  const seedAttempt = async (
    input: {
      createdAgoSeconds: number
      session?: "live" | "expired"
    },
    index: number,
  ) => {
    const linkId = createId()
    const sessionId = input.session ? createId() : null
    await client.query(
      `INSERT INTO "ConnectLink"
         ("id", "workspaceId", "bundleId", "provider", "purpose", "tokenHash", "tokenPrefix",
          "expiresAt", "activeSessionId", "createdAt")
       VALUES ($1, $2, $3, 'messenger', 'connect', $4, 'cbx_cl_plan',
               now() + interval '1 day', $5, now() - ($6 || ' seconds')::interval)`,
      [
        linkId,
        workspaceId,
        bundleId,
        `plan-attempt-${index}-${linkId}`,
        sessionId,
        input.createdAgoSeconds,
      ],
    )
    if (sessionId) {
      await client.query(
        `INSERT INTO "ConnectSession"
           ("id", "workspaceId", "provider", "purpose", "connectLinkId", "stateNonceHash", "status", "expiresAt")
         VALUES ($1, $2, 'messenger', 'connect', $3, $4, 'pending',
                 now() + ($5 || ' minutes')::interval)`,
        [
          sessionId,
          workspaceId,
          linkId,
          `plan-state-${sessionId}`,
          input.session === "live" ? 10 : -10,
        ],
      )
    }
  }

  const seedAbandonedAttempts = async () => {
    const linkBase = reserveBulkIds(ABANDONED_ATTEMPTS)
    const sessionBase = reserveBulkIds(ABANDONED_ATTEMPTS)
    await client.query(
      `INSERT INTO "ConnectLink"
         ("id", "workspaceId", "bundleId", "provider", "purpose", "tokenHash", "tokenPrefix",
          "expiresAt", "activeSessionId", "createdAt")
       SELECT $1::bigint + g, $2::bigint, $3::bigint, 'messenger', 'connect', 'abandoned-' || ($1::bigint + g),
              'cbx_cl_plan', now() + interval '1 day', ($4::bigint + g)::text, now() - interval '10 minutes'
       FROM generate_series(1, $5) g`,
      [linkBase, workspaceId, bundleId, sessionBase, ABANDONED_ATTEMPTS],
    )
    await client.query(
      `INSERT INTO "ConnectSession"
         ("id", "workspaceId", "provider", "purpose", "connectLinkId", "stateNonceHash", "status", "expiresAt")
       SELECT $4::bigint + g, $2::bigint, 'messenger', 'connect', $1::bigint + g, 'abandoned-state-' || ($4::bigint + g),
              'pending', now() - interval '5 minutes'
       FROM generate_series(1, $3) g`,
      [linkBase, workspaceId, ABANDONED_ATTEMPTS, sessionBase],
    )
  }

  const seedNoise = async () => {
    const other = await seedWorkspace("plan-noise")
    await client.query(
      `INSERT INTO "ConnectSession"
         ("id", "workspaceId", "provider", "purpose", "stateNonceHash", "status", "expiresAt")
       SELECT $1::bigint + g, $2::bigint, 'messenger', 'connect', 'noise-' || ($1::bigint + g), 'pending',
              now() + interval '10 minutes'
       FROM generate_series(1, $3) g`,
      [reserveBulkIds(NOISE_SESSIONS), other.workspaceId, NOISE_SESSIONS],
    )
    await client.query(
      `INSERT INTO "ConnectLink"
         ("id", "workspaceId", "bundleId", "provider", "purpose", "tokenHash", "tokenPrefix", "expiresAt")
       SELECT $1::bigint + g, $2::bigint, $3::bigint, 'messenger', 'connect', 'noise-link-' || ($1::bigint + g),
              'cbx_cl_plan', now() - interval '1 hour' - (g || ' seconds')::interval
       FROM generate_series(1, $4) g`,
      [
        reserveBulkIds(NOISE_CHILDREN),
        other.workspaceId,
        other.bundleId,
        NOISE_CHILDREN,
      ],
    )
    await client.query(
      `INSERT INTO "ConnectLink"
         ("id", "workspaceId", "provider", "purpose", "tokenHash", "tokenPrefix", "expiresAt")
       SELECT $1::bigint + g, $2::bigint, 'messenger', 'connect', 'legacy-link-' || ($1::bigint + g),
              'cbx_cl_plan', now() - interval '1 minute' - (g || ' seconds')::interval
       FROM generate_series(1, $3) g`,
      [reserveBulkIds(LEGACY_EXPIRED), other.workspaceId, LEGACY_EXPIRED],
    )
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    await client.query("BEGIN")
    db = drizzle({
      client,
      schema,
      relations,
      logger: {
        logQuery: (query, params) => logged.push({ sql: query, params }),
      },
    })
    ;({ workspaceId, bundleId } = await seedWorkspace("plan"))
    const attempts = [
      { createdAgoSeconds: 10, session: "live" as const },
      { createdAgoSeconds: 10, session: "live" as const },
      { createdAgoSeconds: 10, session: "live" as const },
      { createdAgoSeconds: 10 },
      { createdAgoSeconds: 600 },
      { createdAgoSeconds: 600, session: "expired" as const },
    ]
    for (const [index, attempt] of attempts.entries()) {
      await seedAttempt(attempt, index)
    }
    await seedAbandonedAttempts()
    await seedNoise()
    // The planner reads statistics, and the new rows have none until analysed.
    for (const table of ["ConnectLink", "ConnectSession"]) {
      await client.query(`ANALYZE "${table}"`)
    }
  }, 120_000)

  afterAll(async () => {
    await client?.query("ROLLBACK")
    await client?.end()
  })

  const explainLast = async (): Promise<string> => {
    const query = logged.at(-1) as LoggedQuery
    const result = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS) ${query.sql}`,
      query.params,
    )
    return result.rows.map((row) => row["QUERY PLAN"]).join("\n")
  }

  test("counting occupied slots looks up each child's session by its link", async () => {
    await connectLinkBundleRepository.countOccupiedChildren(
      { workspaceId, bundleId },
      db,
    )
    const plan = await explainLast()

    expect(plan, plan).toMatch(SESSION_BY_LINK_INDEX)
    expect(plan, plan).not.toMatch(SESSION_BY_EXPIRY_INDEX)
    expect(plan, plan).not.toMatch(SEQ_SCAN_ON_SESSION)
    expect(plan, plan).not.toMatch(HASH_NODE)
  }, 60_000)

  test("the legacy expiry scan uses its partial index, not the expiry of every attempt", async () => {
    await connectLinkRepository.listExpiredUnrecorded({ limit: 100 }, db)
    const plan = await explainLast()

    expect(plan, plan).toMatch(LEGACY_EXPIRY_INDEX)
    expect(plan, plan).not.toMatch(LINK_BY_EXPIRY_INDEX)
    expect(plan, plan).not.toMatch(SEQ_SCAN_ON_LINK)
  }, 60_000)
})
