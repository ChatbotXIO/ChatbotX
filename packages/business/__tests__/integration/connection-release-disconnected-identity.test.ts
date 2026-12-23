// @vitest-environment node

/**
 * A TikTok account disconnected in one workspace must be connectable in
 * another. `IntegrationTiktok` keeps its row after a disconnect (`keep_row`)
 * and `openId` is unique across workspaces, so `saveOrInsertSatellite` first
 * releases the leftover row — but only one whose connection is `disconnected`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel <this file>`.
 */

import type { DatabaseClient } from "@chatbotx.io/database/client"
import { and, db, eq } from "@chatbotx.io/database/client"
import {
  connectionModel,
  inboxModel,
  integrationTiktokModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { AuthType, type SecretTextAuthValue } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import type { ConnectionStatus } from "@chatbotx.io/utils/connection"
import { describe, expect, test } from "vitest"
import { CONNECTION_STORE_BINDINGS } from "../../src/connection/store-bindings"
import { saveOrInsertSatellite } from "../../src/connection/upsert"
import { ChatbotXException } from "../../src/errors"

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

const databaseUrl = realDatabaseUrl()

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

const testAuth: SecretTextAuthValue = {
  authType: AuthType.secretText,
  secretText: "test-token",
}

const seedWorkspace = async (tx: DatabaseClient): Promise<string> => {
  const ownerId = createId()
  const workspaceId = createId()
  await tx.insert(userModel).values({
    id: ownerId,
    email: `tiktok-release-${ownerId}@example.test`,
    name: "TikTok release test owner",
  })
  await tx.insert(workspaceModel).values({
    id: workspaceId,
    ownerId,
    name: "TikTok release test workspace",
  })
  return workspaceId
}

const seedTiktokInbox = async (
  tx: DatabaseClient,
  workspaceId: string,
  openId: string,
) => {
  const [inbox] = await tx
    .insert(inboxModel)
    .values({
      workspaceId,
      name: "TikTok",
      channel: "tiktok",
      sourceId: `${openId}-${createId()}`,
    })
    .returning({ id: inboxModel.id })
  return inbox.id
}

/** A workspace that once connected `openId` and still keeps its satellite row. */
const seedHolder = async (
  tx: DatabaseClient,
  openId: string,
  status: ConnectionStatus,
) => {
  const workspaceId = await seedWorkspace(tx)
  const inboxId = await seedTiktokInbox(tx, workspaceId, openId)
  await tx.insert(integrationTiktokModel).values({
    workspaceId,
    inboxId,
    openId,
    name: "Banana Agency",
    auth: testAuth,
  })
  await tx.insert(connectionModel).values({
    workspaceId,
    provider: "tiktok",
    kind: "channel",
    channel: "tiktok",
    inboxId,
    sourceId: openId,
    displayName: "Banana Agency",
    status,
    // `Connection_status_reason_check`: a reason exactly when not connected.
    statusReason: status === "connected" ? null : "manual",
    // `Connection_disconnectedAt_check`: set exactly when disconnected.
    disconnectedAt: status === "disconnected" ? new Date() : null,
  })
  return workspaceId
}

const connectIn = async (
  tx: DatabaseClient,
  workspaceId: string,
  openId: string,
) => {
  const inboxId = await seedTiktokInbox(tx, workspaceId, openId)
  const store = CONNECTION_STORE_BINDINGS.tiktok
  if (!store) {
    throw new Error("No tiktok store binding")
  }
  await saveOrInsertSatellite({
    tx,
    workspaceId,
    kind: "channel",
    inboxId,
    auth: testAuth,
    descriptor: { sourceId: openId, displayName: "Banana Agency" },
    extraConfig: {},
    store,
  })
}

const rowsFor = async (tx: DatabaseClient, openId: string) =>
  await tx
    .select({ workspaceId: integrationTiktokModel.workspaceId })
    .from(integrationTiktokModel)
    .where(eq(integrationTiktokModel.openId, openId))

describe.skipIf(!databaseUrl)(
  "releasing a TikTok account a disconnected workspace still holds",
  () => {
    test("a disconnected holder's leftover row is released and the account moves", async () => {
      await withRolledBackTransaction(async (tx) => {
        const openId = `open-${createId()}`
        const oldWorkspaceId = await seedHolder(tx, openId, "disconnected")
        const newWorkspaceId = await seedWorkspace(tx)

        await connectIn(tx, newWorkspaceId, openId)

        expect(await rowsFor(tx, openId)).toEqual([
          { workspaceId: newWorkspaceId },
        ])
        // The old workspace keeps its disconnected Connection and inbox.
        const [oldConnection] = await tx
          .select({ status: connectionModel.status })
          .from(connectionModel)
          .where(
            and(
              eq(connectionModel.workspaceId, oldWorkspaceId),
              eq(connectionModel.sourceId, openId),
            ),
          )
        expect(oldConnection?.status).toBe("disconnected")
      })
    })

    test.each([
      "connected",
      "needs_reauth",
      "paused",
    ] as const)("a holder whose connection is %s keeps the account", async (status) => {
      await withRolledBackTransaction(async (tx) => {
        const openId = `open-${createId()}`
        const oldWorkspaceId = await seedHolder(tx, openId, status)
        const newWorkspaceId = await seedWorkspace(tx)

        // A savepoint: the unique violation must not abort the outer fixture.
        await expect(
          tx.transaction((savepoint) =>
            connectIn(savepoint, newWorkspaceId, openId),
          ),
        ).rejects.toThrow(ChatbotXException)
        expect(await rowsFor(tx, openId)).toEqual([
          { workspaceId: oldWorkspaceId },
        ])
      })
    })

    test("a disconnected row in the connecting workspace itself is never released", async () => {
      await withRolledBackTransaction(async (tx) => {
        const openId = `open-${createId()}`
        const workspaceId = await seedHolder(tx, openId, "disconnected")

        await expect(
          tx.transaction((savepoint) =>
            connectIn(savepoint, workspaceId, openId),
          ),
        ).rejects.toThrow(ChatbotXException)
        expect(await rowsFor(tx, openId)).toEqual([{ workspaceId }])
      })
    })
  },
)
