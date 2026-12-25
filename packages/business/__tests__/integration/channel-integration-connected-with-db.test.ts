// @vitest-environment node

/**
 * `channelIntegrationService.list` reads `connectedWith` of a Messenger page in
 * SQL from the stored auth (never selecting it). It reads through the shared
 * client, so the fixtures are committed and removed again; leftovers of a
 * crashed run are cleaned by the email prefix. Skipped unless `DATABASE_URL`
 * points at a reachable database.
 * Run with `pnpm --filter @chatbotx.io/business test:db:parallel channel-integration-connected-with`.
 */

import { db, inArray, like } from "@chatbotx.io/database/client"
import {
  inboxModel,
  integrationMessengerModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { channelIntegrationService } from "../../src/channel-integration/service"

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

const FIXTURE_PREFIX = "cw-connected-with-"

const removeFixtures = async () => {
  const owners = db
    .select({ id: userModel.id })
    .from(userModel)
    .where(like(userModel.email, `${FIXTURE_PREFIX}%@example.test`))
  await db.delete(workspaceModel).where(inArray(workspaceModel.ownerId, owners))
  await db
    .delete(userModel)
    .where(like(userModel.email, `${FIXTURE_PREFIX}%@example.test`))
}

const authWith = (metadata: Record<string, string>) => ({
  authType: "oauth2",
  clientId: "app-1",
  clientSecret: "secret-1",
  redirectUrl: "",
  tokens: { accessToken: "token" },
  metadata: { pageName: "Page", version: "v23.0", ...metadata },
})

describe.skipIf(!realDatabaseUrl())(
  "channelIntegrationService connectedWith against Postgres",
  () => {
    let workspaceId = ""

    beforeAll(async () => {
      await removeFixtures()
      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const [owner] = await db
        .insert(userModel)
        .values({ email: `${FIXTURE_PREFIX}${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "connected-with", ownerId: owner.id })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      const pages = [
        ["legacy", authWith({ pageId: "legacy" })],
        ["login", authWith({ pageId: "login", loginType: "facebookLogin" })],
        [
          "system",
          authWith({
            pageId: "system",
            loginType: "systemUser",
            systemUserId: "su-1",
          }),
        ],
      ] as const
      for (const [pageId, auth] of pages) {
        const [inbox] = await db
          .insert(inboxModel)
          .values({
            name: pageId,
            channel: "messenger",
            sourceId: `${FIXTURE_PREFIX}${suffix}-${pageId}`,
            workspaceId,
          })
          .returning({ id: inboxModel.id })
        await db.insert(integrationMessengerModel).values({
          auth,
          pageId: `${FIXTURE_PREFIX}${suffix}-${pageId}`,
          name: pageId,
          workspaceId,
          inboxId: inbox.id,
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
        })
      }
    })

    afterAll(async () => {
      await removeFixtures()
    })

    test("a page with no stored login type is Facebook Login, a System User page says so", async () => {
      const rows = await channelIntegrationService.list({
        workspaceId,
        channel: "messenger",
      })

      expect(
        Object.fromEntries(rows.map((row) => [row.name, row.connectedWith])),
      ).toEqual({
        legacy: "facebook_login",
        login: "facebook_login",
        system: "system_user",
      })
      expect(JSON.stringify(rows)).not.toContain("secret-1")
    })
  },
)
