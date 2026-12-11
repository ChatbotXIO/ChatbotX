// @vitest-environment node

import {
  conversationKindOfSource,
  reviewIdOfConversationSource,
} from "@chatbotx.io/utils/conversation"
/**
 * Parity of the TypeScript classifier (`@chatbotx.io/utils/conversation`) and
 * the SQL predicates (`src/queries/conversation.ts`) on a real PostgreSQL.
 * Run with `pnpm --filter @chatbotx.io/database test:db`; read-only (a VALUES
 * list, no table is touched).
 */
import { type SQL, sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  canonicalDmFirstRankSql,
  isCommentConversationSql,
  isDirectConversationSql,
  isReviewConversationSql,
  reviewIdOfConversationSourceSql,
} from "../../src/queries/conversation"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const SOURCES = [
  null,
  "email:x",
  "review:11640681410281472",
  "review:abc",
  "review:9223372036854775807",
  "review:9223372036854775808",
  "review:99999999999999999999",
  "review:0",
  "123_456",
  "789",
  "business:1",
  // Look-alikes of the prefixes and of the id grammar.
  "Review:1",
  " review:1",
  "reviewer:1",
  "review:01",
  "review:1\n",
  "email",
  "Email:x",
  "123:456",
] as const

// Rendered through the dialect so the predicates run unchanged in raw SQL.
const dialect = new PgDialect()
const toSqlText = (query: SQL): string => dialect.sqlToQuery(query).sql

describe.skipIf(!databaseUrl)(
  "conversation kind classifier on Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const rows = async (select: string) => {
      const values = SOURCES.map((_, i) => `($${i + 1}::text)`).join(", ")
      const result = await client.query(
        `SELECT s AS "sourceId", ${select} AS value FROM (VALUES ${values}) AS t(s)`,
        [...SOURCES],
      )
      return result.rows as { sourceId: string | null; value: unknown }[]
    }

    const column = sql.raw("s")
    const predicate = toSqlText

    test("each predicate and its negation select the expected rows, NULL included", async () => {
      const kinds = [
        ["direct", isDirectConversationSql(column)],
        ["review", isReviewConversationSql(column)],
        ["comment", isCommentConversationSql(column)],
      ] as const

      for (const [kind, p] of kinds) {
        const matched = await rows(predicate(p))
        for (const row of matched) {
          expect(row.value, `${kind} on ${row.sourceId}`).toBe(
            conversationKindOfSource(row.sourceId) === kind,
          )
        }
        const negated = await rows(`NOT ${predicate(p)}`)
        for (const row of negated) {
          expect(row.value, `NOT ${kind} on ${row.sourceId}`).toBe(
            conversationKindOfSource(row.sourceId) !== kind,
          )
        }
      }
    })

    test("the three predicates are disjoint and cover every row", async () => {
      const counted = await rows(
        `(${predicate(isDirectConversationSql(column))})::int + (${predicate(isReviewConversationSql(column))})::int + (${predicate(isCommentConversationSql(column))})::int`,
      )
      for (const row of counted) {
        expect(row.value, String(row.sourceId)).toBe(1)
      }
    })

    test("the review id never errors and agrees with the TypeScript parser", async () => {
      const parsed = await rows(
        `${predicate(reviewIdOfConversationSourceSql(column))}::text`,
      )
      for (const row of parsed) {
        expect(row.value ?? null, String(row.sourceId)).toBe(
          reviewIdOfConversationSource(row.sourceId),
        )
      }
    })

    test("the canonical DM ranks first, review threads last", async () => {
      const ranked = await rows(predicate(canonicalDmFirstRankSql(column)))
      for (const row of ranked) {
        const kind = conversationKindOfSource(row.sourceId)
        const expectedByKind = { direct: 1, comment: 1, review: 2 }
        const expected = row.sourceId === null ? 0 : expectedByKind[kind]
        expect(row.value, String(row.sourceId)).toBe(expected)
      }
    })
  },
)
