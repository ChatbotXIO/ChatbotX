// @vitest-environment node

/**
 * `messengerIntegrationService.updateAuth({ oauthOnly: true })` against a real
 * row: a login may replace a Facebook Login Page's auth but never a pasted
 * System User token, decided in the write's own statement. Rolled-back
 * transactions; skipped unless `DATABASE_URL` points at a reachable database.
 * Run with `pnpm --filter @chatbotx.io/business test:db:parallel messenger-update-auth-oauth-only`.
 */

import type { DatabaseClient } from "@chatbotx.io/database/client"
import { db, eq } from "@chatbotx.io/database/client"
import {
  inboxModel,
  integrationMessengerModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { describe, expect, test } from "vitest"
import { messengerIntegrationService } from "../../src/integration-messenger/service"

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

class RollbackSignal extends Error {}

const withRolledBackTransaction = async (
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

const authWith = (accessToken: string, systemUserId?: string) => ({
  authType: "oauth2",
  clientId: "app-1",
  clientSecret: "secret-1",
  redirectUrl: "",
  tokens: { accessToken },
  metadata: {
    pageId: "page-1",
    pageName: "Page",
    version: "v23.0",
    ...(systemUserId ? { loginType: "systemUser", systemUserId } : {}),
  },
})

const seedPage = async (tx: DatabaseClient, systemUserId?: string) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const [owner] = await tx
    .insert(userModel)
    .values({ email: `oauth-only-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await tx
    .insert(workspaceModel)
    .values({ name: "oauth-only", ownerId: owner.id })
    .returning({ id: workspaceModel.id })
  const [inbox] = await tx
    .insert(inboxModel)
    .values({
      name: "oauth-only",
      channel: "messenger",
      sourceId: `page-${suffix}`,
      workspaceId: workspace.id,
    })
    .returning({ id: inboxModel.id })
  const [row] = await tx
    .insert(integrationMessengerModel)
    .values({
      auth: authWith("old-token", systemUserId),
      pageId: `page-${suffix}`,
      name: "Page",
      workspaceId: workspace.id,
      inboxId: inbox.id,
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
    })
    .returning({ id: integrationMessengerModel.id })
  return { id: row.id, workspaceId: workspace.id }
}

const storedToken = async (tx: DatabaseClient, id: string) => {
  const [row] = await tx
    .select({ auth: integrationMessengerModel.auth })
    .from(integrationMessengerModel)
    .where(eq(integrationMessengerModel.id, id))
  return (row?.auth as { tokens: { accessToken: string } }).tokens.accessToken
}

describe.skipIf(!realDatabaseUrl())(
  "updateAuth oauthOnly against Postgres",
  () => {
    test("a login replaces the auth of a Facebook Login Page", async () => {
      await withRolledBackTransaction(async (tx) => {
        const page = await seedPage(tx)

        const written = await messengerIntegrationService.updateAuth({
          ...page,
          auth: authWith("login-token"),
          oauthOnly: true,
          tx,
        })

        expect(written).toBe(true)
        expect(await storedToken(tx, page.id)).toBe("login-token")
      })
    })

    test("a login never replaces a pasted System User token, with or without a token check", async () => {
      await withRolledBackTransaction(async (tx) => {
        const page = await seedPage(tx, "su-1")

        await expect(
          messengerIntegrationService.updateAuth({
            ...page,
            auth: authWith("login-token"),
            oauthOnly: true,
            tx,
          }),
        ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })
        await expect(
          messengerIntegrationService.updateAuth({
            ...page,
            auth: authWith("login-token"),
            oauthOnly: true,
            expectedAccessToken: "old-token",
            tx,
          }),
        ).rejects.toMatchObject({ code: "connectionManualTokenUpdateRequired" })
        expect(await storedToken(tx, page.id)).toBe("old-token")
      })
    })

    test("a failed token check on a Facebook Login Page is a plain `false`, not a pasted-token refusal", async () => {
      await withRolledBackTransaction(async (tx) => {
        const page = await seedPage(tx)

        const written = await messengerIntegrationService.updateAuth({
          ...page,
          auth: authWith("login-token"),
          oauthOnly: true,
          expectedAccessToken: "some-other-token",
          tx,
        })

        expect(written).toBe(false)
        expect(await storedToken(tx, page.id)).toBe("old-token")
      })
    })

    test("a Page that does not exist is not found", async () => {
      await withRolledBackTransaction(async (tx) => {
        const page = await seedPage(tx)

        await expect(
          messengerIntegrationService.updateAuth({
            id: "1",
            workspaceId: page.workspaceId,
            auth: authWith("login-token"),
            oauthOnly: true,
            tx,
          }),
        ).rejects.toMatchObject({ code: "notFound" })
      })
    })
  },
)
