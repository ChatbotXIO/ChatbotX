// @vitest-environment node

/**
 * Requires the platform_ai_credential migration. Run with
 * `pnpm --filter @chatbotx.io/database test:db` against a migrated database.
 * Fixtures roll back, except the concurrency cases, which commit on their own
 * connections and delete what they wrote.
 */
import { and, eq, isNull, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import type { CredentialEncrypted } from "../../src/partials/credential"
import { relations } from "../../src/relations"
import { platformAiCredentialRepository } from "../../src/repositories/platform-ai-credential"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: DatabaseClient,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

const secret = (text: string): CredentialEncrypted => ({
  v: 1,
  iv: "0".repeat(24),
  text,
  tag: "0".repeat(32),
})

/** Runs `fn` in a savepoint and returns the Postgres error code it raised. */
const pgErrorCode = async (
  tx: DatabaseClient,
  fn: (inner: DatabaseClient) => Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await tx.transaction(async (inner) => {
      await fn(inner)
    })
    return
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause
    return cause?.code ?? (error as { code?: string }).code
  }
}

describe.skipIf(!databaseUrl)("PlatformAiCredential against Postgres", () => {
  let client: Client
  let otherClient: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    otherClient = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    await otherClient.connect()
  })

  afterAll(async () => {
    await client.end()
    await otherClient.end()
  })

  test("CHECK accepts only valid kind/provider pairs", async () => {
    await withRolledBackTransaction(createDatabase(client), async (tx) => {
      const insert = (kind: "agent" | "router", provider: string) =>
        pgErrorCode(tx, (inner) =>
          inner.execute(
            sql`INSERT INTO "PlatformAiCredential" ("id", "kind", "provider", "secret") VALUES (${String(Date.now())}${String(Math.floor(Math.random() * 1000))}, ${kind}, ${provider}, ${JSON.stringify(secret("x"))}::jsonb)`,
          ),
        )
      // 23514 = check_violation
      expect(await insert("agent", "typesafe")).toBe("23514")
      expect(await insert("router", "openai")).toBe("23514")
      expect(await insert("router", "openrouter")).toBe("23514")
    })
  })

  test("partial unique indexes and DB default for enabled", async () => {
    await withRolledBackTransaction(createDatabase(client), async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await tx
        .insert(schema.userModel)
        .values({ email: `ai-cred-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      if (!user) {
        throw new Error("user fixture")
      }

      await tx
        .delete(schema.platformAiCredentialModel)
        .where(
          and(
            isNull(schema.platformAiCredentialModel.userId),
            eq(schema.platformAiCredentialModel.kind, "agent"),
            eq(schema.platformAiCredentialModel.provider, "muse"),
          ),
        )
      await tx.execute(
        sql`INSERT INTO "PlatformAiCredential" ("id", "kind", "provider", "secret") VALUES (${`9${Date.now()}`}, 'agent', 'muse', ${JSON.stringify(secret("p"))}::jsonb)`,
      )
      const platform = await platformAiCredentialRepository.findPlatform({
        kind: "agent",
        provider: "muse",
        tx,
      })
      expect(platform?.enabled).toBe(false)

      // 23505 = unique_violation
      expect(
        await pgErrorCode(tx, (inner) =>
          inner.insert(schema.platformAiCredentialModel).values({
            kind: "agent",
            provider: "muse",
            enabled: true,
            secret: secret("dup"),
          }),
        ),
      ).toBe("23505")

      // An owner row for the same slot is a different scope.
      await platformAiCredentialRepository.upsertForOwner({
        userId: user.id,
        kind: "agent",
        provider: "muse",
        enabled: true,
        secret: secret("owner"),
        tx,
      })
      expect(
        await pgErrorCode(tx, (inner) =>
          inner.insert(schema.platformAiCredentialModel).values({
            userId: user.id,
            kind: "agent",
            provider: "muse",
            enabled: true,
            secret: secret("owner-dup"),
          }),
        ),
      ).toBe("23505")

      // findPlatform never returns the owner row.
      const again = await platformAiCredentialRepository.findPlatform({
        kind: "agent",
        provider: "muse",
        tx,
      })
      expect(again?.userId).toBeNull()
    })
  })

  test("userId FK is indexed and cascades on user delete", async () => {
    const db = createDatabase(client)
    const indexes = await db.execute<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'PlatformAiCredential'`,
    )
    expect(
      indexes.rows.some((row) =>
        row.indexdef.includes('"PlatformAiCredential_userId_idx"'),
      ),
    ).toBe(true)

    await withRolledBackTransaction(db, async (tx) => {
      const [user] = await tx
        .insert(schema.userModel)
        .values({ email: `ai-cred-fk-${Date.now()}@example.test` })
        .returning({ id: schema.userModel.id })
      if (!user) {
        throw new Error("user fixture")
      }
      await platformAiCredentialRepository.upsertForOwner({
        userId: user.id,
        kind: "router",
        provider: "typesafe",
        enabled: true,
        secret: secret("fk"),
        tx,
      })
      await tx.delete(schema.userModel).where(eq(schema.userModel.id, user.id))
      const left = await tx
        .select()
        .from(schema.platformAiCredentialModel)
        .where(eq(schema.platformAiCredentialModel.userId, user.id))
      expect(left).toHaveLength(0)
    })
  })

  test("concurrent owner upserts converge on one row", async () => {
    const db = createDatabase(client)
    const other = createDatabase(otherClient)
    const [user] = await db
      .insert(schema.userModel)
      .values({ email: `ai-cred-race-${Date.now()}@example.test` })
      .returning({ id: schema.userModel.id })
    if (!user) {
      throw new Error("user fixture")
    }
    try {
      await Promise.all(
        [db, other].map((tx, index) =>
          platformAiCredentialRepository.upsertForOwner({
            userId: user.id,
            kind: "agent",
            provider: "openai",
            enabled: true,
            secret: secret(`race-${index}`),
            tx,
          }),
        ),
      )
      const rows = await db
        .select()
        .from(schema.platformAiCredentialModel)
        .where(eq(schema.platformAiCredentialModel.userId, user.id))
      expect(rows).toHaveLength(1)
    } finally {
      await db.delete(schema.userModel).where(eq(schema.userModel.id, user.id))
    }
  })

  test("concurrent platform upserts converge on one row", async () => {
    const db = createDatabase(client)
    const other = createDatabase(otherClient)
    const existing = await platformAiCredentialRepository.findPlatform({
      kind: "router",
      provider: "openrouterDecision",
      tx: db,
    })
    // Never overwrite a slot a developer configured locally.
    if (existing) {
      return
    }
    try {
      await Promise.all(
        [db, other].map((tx, index) =>
          platformAiCredentialRepository.upsertPlatform({
            kind: "router",
            provider: "openrouterDecision",
            enabled: false,
            secret: secret(`platform-race-${index}`),
            tx,
          }),
        ),
      )
      const rows = await platformAiCredentialRepository.listPlatform({
        kind: "router",
        tx: db,
      })
      expect(
        rows.filter((row) => row.provider === "openrouterDecision"),
      ).toHaveLength(1)
    } finally {
      await platformAiCredentialRepository.removePlatform({
        kind: "router",
        provider: "openrouterDecision",
        tx: db,
      })
    }
  })
})
