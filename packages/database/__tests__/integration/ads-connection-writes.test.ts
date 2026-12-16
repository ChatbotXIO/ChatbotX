// @vitest-environment node

/**
 * Real-Postgres coverage for the guarded writes of both Ads connection kinds:
 * `markInvalidIfUnchanged`, whose jsonb `auth` snapshot comparison stops a late
 * token error from invalidating a token reconnected in the meantime, and the
 * deletes a disconnect runs, which return the row whose grant is released.
 */

import { eq, inArray } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { integrationFacebookAdsRepository } from "../../src/repositories/integration-facebook-ads/repository"
import { messagingAdsConnectionRepository } from "../../src/repositories/messaging-ads-connection/repository"
import { metaAdsGrantRepository } from "../../src/repositories/meta-ads-grant/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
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

// Shaped like a stored encrypted blob: nested object, mixed key order is
// irrelevant to jsonb equality.
const OLD_AUTH = { ciphertext: "old", iv: "iv-1", tag: { v: 1, alg: "gcm" } }
const NEW_AUTH = { ciphertext: "new", iv: "iv-2", tag: { v: 1, alg: "gcm" } }

let counter = 0

describe.skipIf(!databaseUrl)("Ads connection writes against Postgres", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
    withRolledBackTransaction(createDatabase(client), fn)

  const seedWorkspace = async (tx: DatabaseClient) => {
    counter += 1
    const suffix = `${Date.now()}-${counter}`
    const [owner] = await tx
      .insert(schema.userModel)
      .values({ email: `ads-invalid-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace] = await tx
      .insert(schema.workspaceModel)
      .values({ name: `ads-invalid-${suffix}`, ownerId: owner.id })
      .returning({ id: schema.workspaceModel.id })
    return workspace.id
  }

  const seedWorkspaceAds = async (tx: DatabaseClient, workspaceId: string) => {
    const [integration] = await tx
      .insert(schema.integrationModel)
      .values({ workspaceId, integrationType: "facebookAds" })
      .returning({ id: schema.integrationModel.id })
    const [row] = await tx
      .insert(schema.integrationFacebookAdsModel)
      .values({ workspaceId, integrationId: integration.id, auth: OLD_AUTH })
      .returning({ id: schema.integrationFacebookAdsModel.id })
    return row.id
  }

  const seedMessagingAds = async (tx: DatabaseClient, workspaceId: string) => {
    counter += 1
    const [inbox] = await tx
      .insert(schema.inboxModel)
      .values({
        name: `inbox-${counter}`,
        channel: "webchat",
        sourceId: `ads-invalid-${Date.now()}-${counter}`,
        workspaceId,
      })
      .returning({ id: schema.inboxModel.id })
    const [messenger] = await tx
      .insert(schema.integrationMessengerModel)
      .values({
        auth: {},
        conversationStarters: [],
        persistentMenus: [],
        personas: [],
        pageId: `page-${Date.now()}-${counter}`,
        name: `Page ${counter}`,
        workspaceId,
        inboxId: inbox.id,
      })
      .returning({ id: schema.integrationMessengerModel.id })
    const row = await messagingAdsConnectionRepository.create(
      {
        id: `${Date.now()}${counter}`,
        workspaceId,
        channel: "messenger",
        integrationMessengerId: messenger.id,
        auth: OLD_AUTH,
      },
      tx,
    )
    return row.id
  }

  const workspaceAdsStatus = async (tx: DatabaseClient, id: string) =>
    (
      await tx
        .select({ status: schema.integrationFacebookAdsModel.status })
        .from(schema.integrationFacebookAdsModel)
        .where(eq(schema.integrationFacebookAdsModel.id, id))
    )[0]?.status

  const messagingAdsStatus = async (tx: DatabaseClient, id: string) =>
    (
      await tx
        .select({ status: schema.messagingAdsConnectionModel.status })
        .from(schema.messagingAdsConnectionModel)
        .where(eq(schema.messagingAdsConnectionModel.id, id))
    )[0]?.status

  describe("metaAdsGrantRepository: integrationFacebookAds", () => {
    test("invalidates when the stored auth still equals the snapshot", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const id = await seedWorkspaceAds(tx, workspaceId)

        const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
          "integrationFacebookAds",
          { id, workspaceId, authSnapshot: OLD_AUTH },
          tx,
        )

        expect(updated).toBe(true)
        expect(await workspaceAdsStatus(tx, id)).toBe("invalid")
      }))

    test("keeps a reconnected token active when a late error carries the old snapshot", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const id = await seedWorkspaceAds(tx, workspaceId)
        await tx
          .update(schema.integrationFacebookAdsModel)
          .set({ auth: NEW_AUTH })
          .where(eq(schema.integrationFacebookAdsModel.id, id))

        const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
          "integrationFacebookAds",
          { id, workspaceId, authSnapshot: OLD_AUTH },
          tx,
        )

        expect(updated).toBe(false)
        expect(await workspaceAdsStatus(tx, id)).toBe("active")
      }))

    test("is a no-op for another workspace and once already invalid", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const otherWorkspaceId = await seedWorkspace(tx)
        const id = await seedWorkspaceAds(tx, workspaceId)

        expect(
          await metaAdsGrantRepository.markInvalidIfUnchanged(
            "integrationFacebookAds",
            { id, workspaceId: otherWorkspaceId, authSnapshot: OLD_AUTH },
            tx,
          ),
        ).toBe(false)
        expect(
          await metaAdsGrantRepository.markInvalidIfUnchanged(
            "integrationFacebookAds",
            { id, workspaceId, authSnapshot: OLD_AUTH },
            tx,
          ),
        ).toBe(true)
        expect(
          await metaAdsGrantRepository.markInvalidIfUnchanged(
            "integrationFacebookAds",
            { id, workspaceId, authSnapshot: OLD_AUTH },
            tx,
          ),
        ).toBe(false)
      }))
  })

  describe("metaAdsGrantRepository: messagingAdsConnection", () => {
    test("invalidates when the stored auth still equals the snapshot", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const id = await seedMessagingAds(tx, workspaceId)

        const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
          "messagingAdsConnection",
          { id, workspaceId, authSnapshot: OLD_AUTH },
          tx,
        )

        expect(updated).toBe(true)
        expect(await messagingAdsStatus(tx, id)).toBe("invalid")
      }))

    test("keeps a reconnected token active when a late error carries the old snapshot", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const id = await seedMessagingAds(tx, workspaceId)
        await messagingAdsConnectionRepository.updateAuth(
          { id, workspaceId, auth: NEW_AUTH },
          tx,
        )

        const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
          "messagingAdsConnection",
          { id, workspaceId, authSnapshot: OLD_AUTH },
          tx,
        )

        expect(updated).toBe(false)
        expect(await messagingAdsStatus(tx, id)).toBe("active")
      }))

    test("is a no-op for another workspace", () =>
      run(async (tx) => {
        const workspaceId = await seedWorkspace(tx)
        const otherWorkspaceId = await seedWorkspace(tx)
        const id = await seedMessagingAds(tx, workspaceId)

        const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
          "messagingAdsConnection",
          { id, workspaceId: otherWorkspaceId, authSnapshot: OLD_AUTH },
          tx,
        )

        expect(updated).toBe(false)
        expect(await messagingAdsStatus(tx, id)).toBe("active")
      }))
  })

  test("deleteForWorkspace removes the row and its parent of one workspace and returns the row", async () => {
    await run(async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const otherWorkspaceId = await seedWorkspace(tx)
      const id = await seedWorkspaceAds(tx, workspaceId)
      const otherId = await seedWorkspaceAds(tx, otherWorkspaceId)

      const deleted = await integrationFacebookAdsRepository.deleteForWorkspace(
        workspaceId,
        tx,
      )

      expect(deleted).toMatchObject({ id, workspaceId, auth: OLD_AUTH })
      const parents = await tx
        .select({ workspaceId: schema.integrationModel.workspaceId })
        .from(schema.integrationModel)
        .where(
          inArray(schema.integrationModel.workspaceId, [
            workspaceId,
            otherWorkspaceId,
          ]),
        )
      expect(parents).toEqual([{ workspaceId: otherWorkspaceId }])
      expect(await workspaceAdsStatus(tx, otherId)).toBe("active")
      await expect(
        integrationFacebookAdsRepository.deleteForWorkspace(workspaceId, tx),
      ).resolves.toBeNull()
    })
  })

  test("removeForIntegration removes only that integration's connection and returns it", async () => {
    await run(async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      await seedMessagingAds(tx, workspaceId)
      await seedMessagingAds(tx, workspaceId)
      const [target, other] =
        await messagingAdsConnectionRepository.listForChannel(
          { workspaceId, channel: "messenger" },
          tx,
        )
      const ref = {
        workspaceId,
        integrationMessengerId: target.integrationMessengerId,
      }

      await expect(
        messagingAdsConnectionRepository.removeForIntegration(
          { ...ref, workspaceId: await seedWorkspace(tx) },
          tx,
        ),
      ).resolves.toBeNull()
      await expect(
        messagingAdsConnectionRepository.removeForIntegration(ref, tx),
      ).resolves.toMatchObject({ id: target.id, auth: OLD_AUTH })
      const left = await messagingAdsConnectionRepository.listForChannel(
        { workspaceId, channel: "messenger" },
        tx,
      )
      expect(left.map(({ id }) => id)).toEqual([other.id])
    })
  })
})
