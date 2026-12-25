// @vitest-environment node

/**
 * The Click-to-Message ads list against a real PostgreSQL: a deleted ad keeps
 * its row (history, idempotency key) but is no longer listed, while a failed or
 * deleting one still is. Rolled back; skipped without `DATABASE_URL`.
 */

import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { messagingAdOperationRepository } from "../../src/repositories/messaging-ad-operation"
import { messagingAdOperationModel } from "../../src/schema"
import {
  seedInbox,
  seedMessengerIntegration,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

describe.skipIf(!realDatabaseUrl())("messaging ad operation list", () => {
  test("a deleted ad is not listed; failed and deleting ones are", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = `${Date.now()}-${Math.random()}`
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ad-op-list",
        suffix,
      })
      const inboxId = await seedInbox(tx, {
        name: "ad-op-list",
        channel: "webchat",
        sourceId: `ad-op-list-${suffix}`,
        workspaceId,
      })
      const integrationMessengerId = await seedMessengerIntegration(tx, {
        pageId: `page-${suffix}`,
        name: "Page",
        workspaceId,
        inboxId,
      })
      const row = (
        name: string,
        states: Partial<typeof messagingAdOperationModel.$inferInsert>,
      ) => ({
        workspaceId,
        channel: "messenger" as const,
        integrationMessengerId,
        adAccountId: "act_1",
        name,
        input: {} as (typeof messagingAdOperationModel.$inferInsert)["input"],
        ...states,
      })
      await tx
        .insert(messagingAdOperationModel)
        .values([
          row("failed", { createState: "failed" }),
          row("deleting", { publishState: "deleting" }),
          row("deleted", { createState: "failed", publishState: "deleted" }),
        ])

      const listed = await messagingAdOperationRepository.listByWorkspaceId(
        { workspaceId, channel: "messenger", integrationMessengerId },
        tx,
      )

      expect(listed.map((operation) => operation.name).sort()).toEqual([
        "deleting",
        "failed",
      ])
    })
  })
})
