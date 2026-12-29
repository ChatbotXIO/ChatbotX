// @vitest-environment node

/**
 * The `ConnectSession.browserBindingHash` column against real Postgres: a bound
 * session stores only the hash and finishes only for its secret; an unbound or
 * pre-existing (null) row finishes for anyone. The fixtures are committed and
 * removed again; leftovers of a crashed run are cleaned by the email prefix.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 * Run with `pnpm --filter @chatbotx.io/business test:db:parallel connect-session-browser-binding`.
 */

import { db, inArray, like } from "@chatbotx.io/database/client"
import { connectSessionRepository } from "@chatbotx.io/database/repositories"
import {
  connectSessionModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { connectSessionService } from "../../src/connect-session/service"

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

const FIXTURE_PREFIX = "cs-binding-"
const SHA256_HEX = /^[0-9a-f]{64}$/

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

describe.skipIf(!realDatabaseUrl())(
  "ConnectSession browser binding against Postgres",
  () => {
    let workspaceId = ""
    let actorUserId = ""

    beforeAll(async () => {
      await removeFixtures()
      const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const [owner] = await db
        .insert(userModel)
        .values({ email: `${FIXTURE_PREFIX}${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "cs-binding", ownerId: owner.id })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      actorUserId = owner.id
    })

    afterAll(async () => {
      await removeFixtures()
    })

    const start = (bindToBrowser: boolean) =>
      connectSessionService.create({
        workspaceId,
        provider: "messenger",
        purpose: "connect",
        actorUserId,
        originHost: "app.example.com",
        bindToBrowser,
      })

    test("a bound session round-trips only the hash and finishes only for its secret", async () => {
      const { nonce, browserBindingSecret } = await start(true)

      const stored = await connectSessionService.findByNonce(nonce)

      expect(stored?.browserBindingHash).toMatch(SHA256_HEX)
      expect(stored?.browserBindingHash).not.toBe(browserBindingSecret)
      if (!(stored && browserBindingSecret)) {
        throw new Error("the bound session was not stored")
      }
      await expect(
        connectSessionService.browserMayComplete(stored, browserBindingSecret),
      ).resolves.toBe(true)
      await expect(
        connectSessionService.browserMayComplete(stored, undefined),
      ).resolves.toBe(false)
      await expect(
        connectSessionService.browserMayComplete(stored, "another-secret"),
      ).resolves.toBe(false)
    })

    test("an unbound session stores null and finishes without a cookie", async () => {
      const { nonce, browserBindingSecret } = await start(false)

      const stored = await connectSessionService.findByNonce(nonce)

      expect(browserBindingSecret).toBeNull()
      expect(stored?.browserBindingHash).toBeNull()
      await expect(
        connectSessionService.browserMayComplete(
          { browserBindingHash: stored?.browserBindingHash ?? null },
          undefined,
        ),
      ).resolves.toBe(true)
    })

    test("a row written before the column existed (no hash in the insert) finishes without a cookie", async () => {
      const [legacy] = await db
        .insert(connectSessionModel)
        .values({
          workspaceId,
          provider: "messenger",
          purpose: "connect",
          actorUserId,
          stateNonceHash: `legacy-${Date.now()}-${Math.random()}`,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        })
        .returning()

      const stored = await connectSessionRepository.findById({ id: legacy.id })

      expect(stored?.browserBindingHash).toBeNull()
      await expect(
        connectSessionService.browserMayComplete(
          { browserBindingHash: stored?.browserBindingHash ?? null },
          undefined,
        ),
      ).resolves.toBe(true)
    })
  },
)
