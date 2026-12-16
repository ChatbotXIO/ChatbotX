// @vitest-environment node

/**
 * Requires migrations 20261214151645_meta_ads_grant_facebook_user_id (columns),
 * 20261214151646_meta_ads_grant_facebook_user_id_indexes and
 * 20261214162043_meta_ads_grant_holder_indexes. Run with
 * `pnpm --filter @chatbotx.io/database test:db:parallel meta-ads-grant-repository`
 * against a migrated database. Every case runs in a transaction that rolls back.
 *
 * The lookup is platform-wide, so each case first neutralises the unknown-owner
 * rows and Lead Ads automations already in the database (inside the rolled
 * back transaction): they would otherwise count as holders.
 */
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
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

let counter = 0

describe.skipIf(!databaseUrl)(
  "isAdsGrantHeldElsewhere against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
      withRolledBackTransaction(createDatabase(client), async (tx) => {
        await tx
          .update(schema.integrationFacebookAdsModel)
          .set({ status: "invalid" })
        await tx.update(schema.messagingAdsConnectionModel).set({
          status: "invalid",
        })
        await tx.update(schema.facebookMarketingMessagesAuthModel).set({
          status: "invalid",
        })
        await tx.delete(schema.facebookLeadAdsAutomationModel)
        await fn(tx)
      })

    const uniqueUser = () => `fbu-${Date.now()}-${++counter}`

    const seedWorkspace = async (tx: DatabaseClient) => {
      const suffix = `${Date.now()}-${++counter}`
      const [owner] = await tx
        .insert(schema.userModel)
        .values({ email: `grant-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [workspace] = await tx
        .insert(schema.workspaceModel)
        .values({ name: `grant-${suffix}`, ownerId: owner.id })
        .returning({ id: schema.workspaceModel.id })
      return workspace.id
    }

    type RowState = {
      facebookUserId: string | null
      status?: "active" | "invalid"
    }

    const seedWorkspaceAds = async (
      tx: DatabaseClient,
      workspaceId: string,
      state: RowState,
    ) => {
      const [integration] = await tx
        .insert(schema.integrationModel)
        .values({ workspaceId, integrationType: "facebookAds" })
        .returning({ id: schema.integrationModel.id })
      const [row] = await tx
        .insert(schema.integrationFacebookAdsModel)
        .values({
          workspaceId,
          integrationId: integration.id,
          auth: {},
          facebookUserId: state.facebookUserId,
          status: state.status ?? "active",
        })
        .returning({ id: schema.integrationFacebookAdsModel.id })
      return row.id
    }

    const seedMessenger = async (
      tx: DatabaseClient,
      workspaceId: string,
      userInfo?: { userId: string },
    ) => {
      const n = ++counter
      const [inbox] = await tx
        .insert(schema.inboxModel)
        .values({
          name: `inbox-${n}`,
          channel: "webchat",
          sourceId: `grant-${Date.now()}-${n}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      const pageId = `page-${Date.now()}-${n}`
      const [messenger] = await tx
        .insert(schema.integrationMessengerModel)
        .values({
          auth: {},
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
          pageId,
          name: `Page ${n}`,
          workspaceId,
          inboxId: inbox.id,
          userInfo: userInfo
            ? { userId: userInfo.userId, userName: "n", userAccessToken: "t" }
            : null,
        })
        .returning({ id: schema.integrationMessengerModel.id })
      return { id: messenger.id, pageId }
    }

    const seedMessagingAds = async (
      tx: DatabaseClient,
      workspaceId: string,
      state: RowState,
    ) => {
      const messenger = await seedMessenger(tx, workspaceId)
      const [row] = await tx
        .insert(schema.messagingAdsConnectionModel)
        .values({
          workspaceId,
          channel: "messenger",
          integrationMessengerId: messenger.id,
          auth: {},
          facebookUserId: state.facebookUserId,
          status: state.status ?? "active",
        })
        .returning({ id: schema.messagingAdsConnectionModel.id })
      return row.id
    }

    const seedMarketingMessages = async (
      tx: DatabaseClient,
      workspaceId: string,
      state: RowState,
    ) => {
      const [row] = await tx
        .insert(schema.facebookMarketingMessagesAuthModel)
        .values({
          workspaceId,
          auth: {},
          facebookUserId: state.facebookUserId,
          status: state.status ?? "active",
        })
        .returning({ id: schema.facebookMarketingMessagesAuthModel.id })
      return row.id
    }

    const seedLeadAds = async (
      tx: DatabaseClient,
      workspaceId: string,
      pageId: string,
    ) => {
      await tx.insert(schema.facebookLeadAdsAutomationModel).values({
        name: "lead",
        workspaceId,
        pageId,
        formId: "*",
      })
    }

    /** The row being disconnected: a workspace Ads connection of `user`. */
    const seedSelf = async (tx: DatabaseClient, user: string) => {
      const workspaceId = await seedWorkspace(tx)
      const id = await seedWorkspaceAds(tx, workspaceId, {
        facebookUserId: user,
      })
      return { table: "integrationFacebookAds", id, workspaceId } as const
    }

    const held = (
      tx: DatabaseClient,
      facebookUserId: string,
      exclude: Parameters<
        typeof metaAdsGrantRepository.isAdsGrantHeldElsewhere
      >[0]["exclude"],
    ) =>
      metaAdsGrantRepository.isAdsGrantHeldElsewhere(
        { facebookUserId, exclude },
        tx,
      )

    test("the row being disconnected never holds the grant against itself", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)

        expect(await held(tx, user, exclude)).toBe(false)
      }))

    test("another workspace's row of any kind, of the same user, holds it", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)

        const otherWorkspace = await seedWorkspace(tx)
        const messagingId = await seedMessagingAds(tx, otherWorkspace, {
          facebookUserId: user,
          status: "invalid",
        })
        expect(await held(tx, user, exclude)).toBe(true)

        await tx
          .delete(schema.messagingAdsConnectionModel)
          .where(eq(schema.messagingAdsConnectionModel.id, messagingId))
        expect(await held(tx, user, exclude)).toBe(false)

        await seedMarketingMessages(tx, await seedWorkspace(tx), {
          facebookUserId: user,
        })
        expect(await held(tx, user, exclude)).toBe(true)
      }))

    test("a second row of the same table (another workspace) holds it, excluding only the given id", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)
        await seedWorkspaceAds(tx, await seedWorkspace(tx), {
          facebookUserId: user,
        })

        expect(await held(tx, user, exclude)).toBe(true)
      }))

    test("an active row of an unknown user blocks only in the workspace being disconnected; an invalid one never does", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)

        await seedMessagingAds(tx, exclude.workspaceId, {
          facebookUserId: null,
          status: "invalid",
        })
        await seedMessagingAds(tx, await seedWorkspace(tx), {
          facebookUserId: null,
        })
        await seedMarketingMessages(tx, await seedWorkspace(tx), {
          facebookUserId: null,
        })
        expect(await held(tx, user, exclude)).toBe(false)

        await seedMessagingAds(tx, exclude.workspaceId, {
          facebookUserId: null,
        })
        expect(await held(tx, user, exclude)).toBe(true)
      }))

    test("a different Facebook user does not hold it", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)
        await seedMessagingAds(tx, await seedWorkspace(tx), {
          facebookUserId: uniqueUser(),
        })
        await seedMarketingMessages(tx, await seedWorkspace(tx), {
          facebookUserId: uniqueUser(),
        })

        expect(await held(tx, user, exclude)).toBe(false)
      }))

    test("a Lead Ads automation on a Page authorized by the user holds it platform-wide", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)
        const otherWorkspace = await seedWorkspace(tx)

        const otherUsersPage = await seedMessenger(tx, otherWorkspace, {
          userId: uniqueUser(),
        })
        await seedLeadAds(tx, otherWorkspace, otherUsersPage.pageId)
        expect(await held(tx, user, exclude)).toBe(false)

        const usersPage = await seedMessenger(tx, otherWorkspace, {
          userId: user,
        })
        await seedLeadAds(tx, otherWorkspace, usersPage.pageId)
        expect(await held(tx, user, exclude)).toBe(true)
      }))

    test("a Lead Ads automation of an unknown user holds it only in the same workspace", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)

        const otherWorkspace = await seedWorkspace(tx)
        const otherPage = await seedMessenger(tx, otherWorkspace)
        await seedLeadAds(tx, otherWorkspace, otherPage.pageId)
        expect(await held(tx, user, exclude)).toBe(false)

        const samePage = await seedMessenger(tx, exclude.workspaceId)
        await seedLeadAds(tx, exclude.workspaceId, samePage.pageId)
        expect(await held(tx, user, exclude)).toBe(true)
      }))

    test("a Lead Ads automation does not reach a Page of another workspace", () =>
      run(async (tx) => {
        const user = uniqueUser()
        const exclude = await seedSelf(tx, user)
        const usersPage = await seedMessenger(tx, await seedWorkspace(tx), {
          userId: user,
        })

        await seedLeadAds(tx, await seedWorkspace(tx), usersPage.pageId)

        expect(await held(tx, user, exclude)).toBe(false)
      }))

    test("the backfill setters are compare-and-set on the auth they read", () =>
      run(async (tx) => {
        const read = { facebookUserId: null }
        const wsAds = await seedWorkspaceAds(tx, await seedWorkspace(tx), read)
        const msgAds = await seedMessagingAds(tx, await seedWorkspace(tx), read)
        const mmWorkspaceId = await seedWorkspace(tx)
        const mm = await seedMarketingMessages(tx, mmWorkspaceId, read)
        // Rows were seeded with `auth: {}`; a re-grant stores a different blob.
        const stale = { blob: "token-read-before-the-regrant" }
        const input = (id: string, authSnapshot: unknown) => ({
          id,
          facebookUserId: "old-user",
          authSnapshot,
        })

        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "integrationFacebookAds",
            input(wsAds, stale),
            tx,
          ),
        ).toBe(false)
        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "messagingAdsConnection",
            input(msgAds, stale),
            tx,
          ),
        ).toBe(false)
        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "facebookMarketingMessagesAuth",
            input(mm, stale),
            tx,
          ),
        ).toBe(false)
        expect(
          await metaAdsGrantRepository.markInvalidIfUnchanged(
            "facebookMarketingMessagesAuth",
            { id: mm, workspaceId: mmWorkspaceId, authSnapshot: stale },
            tx,
          ),
        ).toBe(false)

        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "integrationFacebookAds",
            input(wsAds, {}),
            tx,
          ),
        ).toBe(true)
        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "messagingAdsConnection",
            input(msgAds, {}),
            tx,
          ),
        ).toBe(true)
        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "facebookMarketingMessagesAuth",
            input(mm, {}),
            tx,
          ),
        ).toBe(true)
        // Already filled: a second compare-and-set with the same auth is a no-op.
        expect(
          await metaAdsGrantRepository.setFacebookUserIdIfUnchanged(
            "integrationFacebookAds",
            input(wsAds, {}),
            tx,
          ),
        ).toBe(false)
      }))
  },
)
