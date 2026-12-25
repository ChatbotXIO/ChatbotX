// @vitest-environment node

/**
 * Concurrency of the System User paths against a real Postgres, with committed
 * fixtures (two connections are needed): cleaned up by email prefix in
 * `beforeAll`/`afterAll`. Skipped unless `DATABASE_URL` points at a reachable
 * database. Run with
 * `pnpm --filter @chatbotx.io/business test:db:parallel messenger-system-user-concurrency`.
 *
 * - two FIRST saves of an owner's own Meta app serialize instead of racing;
 * - the System User token replacement locks credential, Connection, Page row
 *   (the order a disconnect uses: Connection, Page row), so running one against
 *   the other never deadlocks (SQLSTATE 40P01);
 * - a refresh failure is recorded only while the Page still holds the token the
 *   failed attempt started from, and never on a System User Page.
 */

import { db, eq, like, sql } from "@chatbotx.io/database/client"
import {
  connectionModel,
  inboxModel,
  integrationMessengerModel,
  platformCredentialModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { messengerIntegrationService } from "../../src/integration-messenger/service"
import { platformCredentialService } from "../../src/platform-credential/service"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const PREFIX = "su-conc-"
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

const removeFixtures = async () => {
  const owners = db
    .select({ id: userModel.id })
    .from(userModel)
    .where(like(userModel.email, `${PREFIX}%@example.test`))
  await db
    .delete(workspaceModel)
    .where(sql`${workspaceModel.ownerId} in (${owners})`)
  await db
    .delete(userModel)
    .where(like(userModel.email, `${PREFIX}%@example.test`))
}

const authOf = (accessToken: string, systemUserId?: string) => ({
  authType: "oauth2",
  clientId: "own-app",
  clientSecret: "own-secret",
  redirectUrl: "",
  tokens: { accessToken },
  metadata: {
    pageId: "ignored",
    pageName: "Page",
    version: "v23.0",
    ...(systemUserId
      ? { loginType: "systemUser", systemUserId }
      : { loginType: "facebookLogin" }),
  },
})

const seedPage = async (systemUserId?: string) => {
  const suffix = unique()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `${PREFIX}${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: "su-conc", ownerId: owner.id })
    .returning({ id: workspaceModel.id })
  await db
    .insert(workspaceMemberModel)
    .values({ workspaceId: workspace.id, userId: owner.id, role: "owner" })
  const pageId = `page-${suffix}`
  const [inbox] = await db
    .insert(inboxModel)
    .values({
      name: "su-conc",
      channel: "messenger",
      sourceId: pageId,
      workspaceId: workspace.id,
    })
    .returning({ id: inboxModel.id })
  const [row] = await db
    .insert(integrationMessengerModel)
    .values({
      auth: authOf("token-0", systemUserId),
      pageId,
      name: "Page",
      workspaceId: workspace.id,
      inboxId: inbox.id,
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
    })
    .returning({ id: integrationMessengerModel.id })
  const [connection] = await db
    .insert(connectionModel)
    .values({
      workspaceId: workspace.id,
      provider: "messenger",
      kind: "channel",
      channel: "messenger",
      inboxId: inbox.id,
      sourceId: pageId,
      displayName: "Page",
      status: "connected",
    })
    .returning({ id: connectionModel.id })
  return {
    ownerId: owner.id,
    workspaceId: workspace.id,
    pageId,
    integrationId: row.id,
    connectionId: connection.id,
  }
}

const storedToken = async (integrationId: string) => {
  const [row] = await db
    .select({ auth: integrationMessengerModel.auth })
    .from(integrationMessengerModel)
    .where(eq(integrationMessengerModel.id, integrationId))
  return (row?.auth as { tokens: { accessToken: string } }).tokens.accessToken
}

describe.skipIf(!realDatabaseUrl())(
  "Messenger System User concurrency against Postgres",
  () => {
    beforeAll(removeFixtures)
    afterAll(removeFixtures)

    test("two concurrent first saves of the owner's own Meta app serialize: both succeed, one row, one verify token", async () => {
      const [owner] = await db
        .insert(userModel)
        .values({ email: `${PREFIX}first-${unique()}@example.test` })
        .returning({ id: userModel.id })
      const save = (appId: string) =>
        platformCredentialService.saveOwnerApp({
          ownerId: owner.id,
          credentialOwnerId: owner.id,
          credentialType: "messenger",
          appId,
          defaultVersion: "v23.0",
        })

      const results = await Promise.allSettled([
        save("1000001"),
        save("1000002"),
        save("1000003"),
      ])

      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
        "fulfilled",
      ])
      const rows = await db
        .select({ id: platformCredentialModel.id })
        .from(platformCredentialModel)
        .where(eq(platformCredentialModel.userId, owner.id))
      expect(rows).toHaveLength(1)
    })

    test("replacing a token while a disconnect-ordered transaction runs never deadlocks", async () => {
      const page = await seedPage("su-1")
      const own = await platformCredentialService.saveOwnerApp({
        ownerId: page.ownerId,
        credentialOwnerId: page.ownerId,
        credentialType: "messenger",
        appId: "own-app",
        defaultVersion: "v23.0",
      })
      if (!own) {
        throw new Error("The own app was not saved")
      }

      for (let iteration = 0; iteration < 6; iteration++) {
        const current = await storedToken(page.integrationId)
        const results = await Promise.allSettled([
          messengerIntegrationService.replaceSystemUserAuth({
            id: page.integrationId,
            workspaceId: page.workspaceId,
            auth: authOf(`token-${iteration + 1}`, "su-1"),
            pageName: "Page",
            expectedAccessToken: current,
            ownAppCredentialId: own.id,
            inTransaction: async () => undefined,
          }),
          // What a generic disconnect does: the Connection row, then the Page row.
          db.transaction(async (tx) => {
            await tx
              .select({ id: connectionModel.id })
              .from(connectionModel)
              .where(eq(connectionModel.id, page.connectionId))
              .for("update")
            await tx.execute(sql`select pg_sleep(0.05)`)
            await tx
              .select({ id: integrationMessengerModel.id })
              .from(integrationMessengerModel)
              .where(eq(integrationMessengerModel.id, page.integrationId))
              .for("update")
          }),
        ])

        for (const result of results) {
          if (result.status === "rejected") {
            expect(String(result.reason)).not.toContain("deadlock")
            expect((result.reason as { code?: string }).code).not.toBe("40P01")
          }
        }
        expect(results[1].status).toBe("fulfilled")
        expect(results[0]).toMatchObject({
          status: "fulfilled",
          value: { replaced: true },
        })
      }
    })

    test("a refresh failure is recorded only for the token it started from, and never on a System User Page", async () => {
      const page = await seedPage()
      const failure = (expectedAccessToken?: string) =>
        messengerIntegrationService.markTokenRefreshError({
          id: page.integrationId,
          workspaceId: page.workspaceId,
          error: "boom",
          isRevoked: false,
          expectedAccessToken,
        })
      const state = async () => {
        const [row] = await db
          .select({
            error: integrationMessengerModel.tokenRefreshError,
            status: connectionModel.status,
          })
          .from(integrationMessengerModel)
          .innerJoin(
            connectionModel,
            eq(connectionModel.inboxId, integrationMessengerModel.inboxId),
          )
          .where(eq(integrationMessengerModel.id, page.integrationId))
        return row
      }

      await failure("stale-token")
      expect(await state()).toEqual({ error: null, status: "connected" })

      await failure("token-0")
      expect(await state()).toEqual({ error: "boom", status: "degraded" })

      const systemUser = await seedPage("su-9")
      await messengerIntegrationService.markTokenRefreshError({
        id: systemUser.integrationId,
        workspaceId: systemUser.workspaceId,
        error: "boom",
        isRevoked: true,
        expectedAccessToken: "token-0",
      })
      const [untouched] = await db
        .select({
          error: integrationMessengerModel.tokenRefreshError,
          status: connectionModel.status,
        })
        .from(integrationMessengerModel)
        .innerJoin(
          connectionModel,
          eq(connectionModel.inboxId, integrationMessengerModel.inboxId),
        )
        .where(eq(integrationMessengerModel.id, systemUser.integrationId))
      expect(untouched).toEqual({ error: null, status: "connected" })
    })

    test("a refreshed token is saved, and the health projection applied, only while the Page still holds the token it started from", async () => {
      const page = await seedPage()
      await db
        .update(connectionModel)
        .set({ status: "degraded", statusReason: "refresh_failed" })
        .where(eq(connectionModel.id, page.connectionId))
      const status = async () => {
        const [row] = await db
          .select({ status: connectionModel.status })
          .from(connectionModel)
          .where(eq(connectionModel.id, page.connectionId))
        return row?.status
      }
      const save = (expectedAccessToken: string) =>
        messengerIntegrationService.saveRefreshedAuth({
          id: page.integrationId,
          workspaceId: page.workspaceId,
          auth: authOf("token-1"),
          expectedAccessToken,
        })

      // The refresh started from a token the Page no longer holds: nothing is
      // written and the degraded state is not restored to connected.
      await expect(save("stale-token")).resolves.toBe(false)
      expect(await storedToken(page.integrationId)).toBe("token-0")
      expect(await status()).toBe("degraded")

      await expect(save("token-0")).resolves.toBe(true)
      expect(await storedToken(page.integrationId)).toBe("token-1")
      expect(await status()).toBe("connected")
    })
  },
)
