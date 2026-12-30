// @vitest-environment node

/**
 * Run with `pnpm --filter @chatbotx.io/database test:db` against a migrated
 * database. The fixture transaction always rolls back.
 */
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { userRepository } from "../../src/repositories/user"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

describe.skipIf(!databaseUrl)(
  "userRepository.listWhitelabelAccountsByEmail",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    test("returns only accounts that can sign in on an active white-label domain", async () => {
      const db = drizzle({ client, schema, relations }) as DatabaseClient
      try {
        await db.transaction(async (tx) => {
          const suffix = `${Date.now()}-${Math.random()}`
          const email = `wl-${suffix}@example.test`

          const addUser = async (
            values: Omit<typeof schema.userModel.$inferInsert, "email"> & {
              email?: string
            } = {},
          ) => {
            const [user] = await tx
              .insert(schema.userModel)
              .values({ email, ...values })
              .returning({ id: schema.userModel.id })
            return user.id
          }
          const addTenant = async (
            name: string,
            options: {
              ownerId?: string
              status?: string
              domainStatus?: string | null
            } = {},
          ) => {
            const ownerId =
              options.ownerId ??
              (await addUser({ email: `wl-${name}-${suffix}@example.test` }))
            const [tenant] = await tx
              .insert(schema.tenantModel)
              .values({ ownerId, status: options.status })
              .returning({ id: schema.tenantModel.id })
            const { domainStatus = "active" } = options
            const domain = `${name}-${suffix}.test`
            if (domainStatus) {
              await tx
                .insert(schema.customDomainModel)
                .values({ tenantId: tenant.id, domain, status: domainStatus })
            }
            return { id: tenant.id, domain }
          }

          const list = (limit = 10) =>
            userRepository.listWhitelabelAccountsByEmail({ email, limit }, tx)

          // A plain platform account of the same email.
          const rootUserId = await addUser()
          expect(await list()).toEqual([])

          const active = await addTenant("active")
          const subAccountId = await addUser({
            tenantId: active.id,
            emailVerified: true,
          })
          const refused = [
            await addTenant("suspended", { status: "suspended" }),
            await addTenant("pending-domain", { domainStatus: "pending" }),
            await addTenant("no-domain", { domainStatus: null }),
          ]
          for (const tenant of refused) {
            await addUser({ tenantId: tenant.id })
          }
          const deleting = await addTenant("deleting")
          await addUser({
            tenantId: deleting.id,
            deletionRequestedAt: new Date(),
          })
          const subAccount = {
            userId: subAccountId,
            emailVerified: true,
            tenantId: active.id,
            domain: active.domain,
          }
          expect(await list()).toEqual([subAccount])

          // The same platform account counts once it owns a whitelabel.
          const owned = await addTenant("owned", { ownerId: rootUserId })
          const owner = {
            userId: rootUserId,
            emailVerified: false,
            tenantId: owned.id,
            domain: owned.domain,
          }
          // The verified account comes first although the owner's row is older.
          expect(await list()).toEqual([subAccount, owner])
          expect(await list(1)).toEqual([subAccount])

          // A sub-account of the owned whitelabel hides the owner, in the query
          // itself, so it takes no slot of the limit.
          const ownedSubAccountId = await addUser({
            tenantId: owned.id,
            emailVerified: true,
          })
          const ownedSubAccount = {
            ...owner,
            userId: ownedSubAccountId,
            emailVerified: true,
          }
          expect(await list()).toEqual([subAccount, ownedSubAccount])
          throw new RollbackSignal()
        })
      } catch (error) {
        if (!(error instanceof RollbackSignal)) {
          throw error
        }
      }
    })
  },
)
