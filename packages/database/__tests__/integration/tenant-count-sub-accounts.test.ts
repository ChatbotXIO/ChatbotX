// @vitest-environment node

/**
 * Run with `pnpm --filter @chatbotx.io/database test:db` against a migrated
 * database. The fixture transaction always rolls back.
 */
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { tenantRepository } from "../../src/repositories/tenant"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

describe.skipIf(!databaseUrl)("tenantRepository.countSubAccounts", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  test("excludes the owner, anonymous users and other tenants", async () => {
    const db = drizzle({ client, schema, relations }) as DatabaseClient
    try {
      await db.transaction(async (tx) => {
        const suffix = `${Date.now()}-${Math.random()}`
        const [owner] = await tx
          .insert(schema.userModel)
          .values({ email: `cnt-owner-${suffix}@example.test` })
          .returning({ id: schema.userModel.id })
        const [tenant] = await tx
          .insert(schema.tenantModel)
          .values({ ownerId: owner.id })
          .returning({ id: schema.tenantModel.id })
        const [otherTenant] = await tx
          .insert(schema.tenantModel)
          .values({ ownerId: owner.id })
          .returning({ id: schema.tenantModel.id })
        const user = (name: string, tenantId: string, isAnonymous = false) => ({
          email: `cnt-${name}-${suffix}@example.test`,
          tenantId,
          isAnonymous,
        })
        await tx
          .insert(schema.userModel)
          .values([
            user("a", tenant.id),
            user("b", tenant.id),
            user("anon", tenant.id, true),
            user("other", otherTenant.id),
          ])

        // The owner row lives in the tenant too; it must not be counted.
        await tx
          .update(schema.userModel)
          .set({ tenantId: tenant.id })
          .where(eq(schema.userModel.id, owner.id))

        await expect(
          tenantRepository.countSubAccounts(
            { tenantId: tenant.id, ownerId: owner.id },
            tx,
          ),
        ).resolves.toBe(2)
        throw new RollbackSignal()
      })
    } catch (error) {
      if (!(error instanceof RollbackSignal)) {
        throw error
      }
    }
  })
})
