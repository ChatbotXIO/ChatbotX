import { type DatabaseClient, db, sql } from "../../client"

/** The sweep's two bounded steps: clear the token of expired links, purge finished ones past retention. */
export const purgeMethods = {
  /** Clears the plaintext token of links that have expired (bounded, skip-locked). */
  async clearExpiredTokens(
    input: { limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const result = await tx.execute<Record<string, unknown>>(sql`
      UPDATE "ConnectLinkBundle"
      SET "tokenEncrypted" = NULL
      WHERE "id" = ANY(ARRAY(
        SELECT "id" FROM "ConnectLinkBundle"
        WHERE "tokenEncrypted" IS NOT NULL
          AND "revokedAt" IS NULL
          AND "expiresAt" IS NOT NULL
          AND "expiresAt" <= now()
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      ))
      RETURNING "id"
    `)
    return result.rows.length
  },

  /**
   * One bounded step of the retention purge for links finished more than
   * `olderThanDays` ago. Drains BundleAccount, then ConnectLink, then deletes
   * the bundles that have nothing left, so no delete cascades an unbounded
   * history. Safe to call repeatedly: each call makes progress or returns zeros.
   */
  async purgeFinishedStep(
    input: { olderThanDays: number; bundleLimit: number; rowLimit: number },
    tx: DatabaseClient = db,
  ): Promise<{ accounts: number; links: number; bundles: number }> {
    // Two indexed predicates (a turned-off link by `revokedAt`, an expired one
    // by `expiresAt`) instead of COALESCE, which no index can serve. Rows are
    // matched by (workspaceId, bundleId), the leading columns of every index.
    const cutoff = sql`now() - make_interval(days => ${input.olderThanDays})`
    // The candidates are read once and passed back as a literal list. A
    // `LIMIT` subquery inside `IN (...)` may be re-run per outer row by a
    // nested-loop semi join, which makes a step touch more than its limit; an
    // `= ANY(ARRAY(...))` sublink is evaluated once whatever the plan.
    const found = await tx.execute<{ workspaceId: string; id: string }>(sql`
      SELECT "workspaceId", "id" FROM (
        (SELECT "workspaceId", "id" FROM "ConnectLinkBundle"
          WHERE "revokedAt" IS NOT NULL AND "revokedAt" < ${cutoff}
          ORDER BY "revokedAt" LIMIT ${input.bundleLimit})
        UNION ALL
        (SELECT "workspaceId", "id" FROM "ConnectLinkBundle"
          WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" < ${cutoff}
          ORDER BY "expiresAt" LIMIT ${input.bundleLimit})
      ) AS finished
      LIMIT ${input.bundleLimit}
    `)
    if (found.rows.length === 0) {
      return { accounts: 0, links: 0, bundles: 0 }
    }
    const pairs = sql.join(
      found.rows.map(
        (row) => sql`(${row.workspaceId}::bigint, ${row.id}::bigint)`,
      ),
      sql`, `,
    )
    const accounts = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "ConnectLinkBundleAccount" WHERE "id" = ANY(ARRAY(
        SELECT "id" FROM "ConnectLinkBundleAccount"
        WHERE ("workspaceId", "bundleId") IN (${pairs})
        LIMIT ${input.rowLimit}
        FOR UPDATE SKIP LOCKED
      )) RETURNING "id"
    `)
    const links = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "ConnectLink" WHERE "id" = ANY(ARRAY(
        SELECT "id" FROM "ConnectLink"
        WHERE ("workspaceId", "bundleId") IN (${pairs})
        LIMIT ${input.rowLimit}
        FOR UPDATE SKIP LOCKED
      )) RETURNING "id"
    `)
    const bundles = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "ConnectLinkBundle" WHERE "id" = ANY(ARRAY(
        SELECT b."id" FROM "ConnectLinkBundle" b
        WHERE (b."workspaceId", b."id") IN (${pairs})
          AND NOT EXISTS (SELECT 1 FROM "ConnectLinkBundleAccount" a WHERE a."workspaceId" = b."workspaceId" AND a."bundleId" = b."id")
          AND NOT EXISTS (SELECT 1 FROM "ConnectLink" l WHERE l."workspaceId" = b."workspaceId" AND l."bundleId" = b."id")
        FOR UPDATE SKIP LOCKED
      )) RETURNING "id"
    `)
    return {
      accounts: accounts.rows.length,
      links: links.rows.length,
      bundles: bundles.rows.length,
    }
  },
}
