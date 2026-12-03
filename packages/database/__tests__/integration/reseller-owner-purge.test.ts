// @vitest-environment node

/**
 * Opt-in: `pnpm --filter @chatbotx.io/database test:db` against a migrated
 * database. Every fixture runs in a transaction that always rolls back.
 *
 * Covers the reseller-owner purge: `Tenant.ownerId` / `Account` rows must be
 * removed before the owner `User` row, and the sub-account sweep query must
 * find only not-yet-scheduled users of tenants whose owner asked for deletion.
 */
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { tenantRepository } from "../../src/repositories/tenant/repository"
import { userRepository } from "../../src/repositories/user/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const withRolledBackTransaction = async (
  client: Client,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  const db = drizzle({ client, schema, relations })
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

describe.skipIf(!databaseUrl)("reseller owner purge against Postgres", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  test("deletes account, tenant, then owner without hitting restrict FKs", async () => {
    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `reseller-purge-owner-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [_tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })
      await tx.insert(schema.accountModel).values({
        accountId: `acct-${suffix}`,
        providerId: "credential",
        userId: owner.id,
      })

      // The owner cannot go first: Tenant.ownerId restricts it.
      await expect(
        tx.transaction(async (inner) => {
          await inner
            .delete(schema.userModel)
            .where(eq(schema.userModel.id, owner.id))
        }),
      ).rejects.toThrow()
    })

    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `reseller-purge-owner2-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })
      await tx.insert(schema.accountModel).values({
        accountId: `acct2-${suffix}`,
        providerId: "credential",
        userId: owner.id,
      })

      await tx
        .delete(schema.accountModel)
        .where(eq(schema.accountModel.userId, owner.id))
      await tenantRepository.deleteById(tenant.id, tx)
      await tx.delete(schema.userModel).where(eq(schema.userModel.id, owner.id))

      const remaining = await tx
        .select({ id: schema.userModel.id })
        .from(schema.userModel)
        .where(eq(schema.userModel.id, owner.id))
      expect(remaining).toEqual([])
    })
  })

  test("setStatusByOwner suspends the owner's tenant inside the transaction", async () => {
    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `reseller-suspend-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })

      await expect(
        tenantRepository.setStatusByOwner(owner.id, "suspended", tx),
      ).resolves.toBe(tenant.id)
      const row = await tenantRepository.findById(tenant.id, tx)
      expect(row?.status).toBe("suspended")
    })
  })

  test("listTenantSubAccountsAwaitingDeletion skips the owner and already-requested users", async () => {
    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({
          email: `sweep-owner-${suffix}@example.test`,
          deletionRequestedAt: new Date(),
        })
        .returning({ id: schema.userModel.id })
      const [tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })
      await tx
        .update(schema.userModel)
        .set({ tenantId: tenant.id })
        .where(eq(schema.userModel.id, owner.id))
      const [pending] = await tx
        .insert(schema.userModel)
        .values({
          email: `sweep-pending-${suffix}@example.test`,
          tenantId: tenant.id,
        })
        .returning({ id: schema.userModel.id })
      await tx.insert(schema.userModel).values({
        email: `sweep-requested-${suffix}@example.test`,
        tenantId: tenant.id,
        deletionRequestedAt: new Date(),
      })

      const deleting = await tenantRepository.listDeletingOwnerTenants(tx)
      expect(deleting).toContainEqual({
        tenantId: tenant.id,
        ownerId: owner.id,
      })

      const rows = await userRepository.listTenantSubAccountsAwaitingDeletion(
        { tenantIds: [tenant.id], limit: 1000 },
        tx,
      )
      expect(rows).toEqual([{ userId: pending.id, tenantId: tenant.id }])
    })
  })

  test("deleteCustomDomains removes and returns the tenant's domains", async () => {
    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `domains-owner-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })
      const domain = `d-${suffix}.example.test`
      await tx
        .insert(schema.customDomainModel)
        .values({ domain, tenantId: tenant.id })

      await expect(
        tenantRepository.deleteCustomDomains(tenant.id, tx),
      ).resolves.toEqual([domain])
      await expect(
        tenantRepository.deleteCustomDomains(tenant.id, tx),
      ).resolves.toEqual([])
    })
  })

  test("hasDependents is true for a sub-account and false when empty", async () => {
    await withRolledBackTransaction(client, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `dependents-owner-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [tenant] = await tx
        .insert(schema.tenantModel)
        .values({ ownerId: owner.id })
        .returning({ id: schema.tenantModel.id })
      const input = { tenantId: tenant.id, ownerId: owner.id }

      await expect(tenantRepository.hasDependents(input, tx)).resolves.toBe(
        false,
      )
      await tx.insert(schema.userModel).values({
        email: `dependents-sub-${suffix}@example.test`,
        tenantId: tenant.id,
      })
      await expect(tenantRepository.hasDependents(input, tx)).resolves.toBe(
        true,
      )
    })
  })
})
