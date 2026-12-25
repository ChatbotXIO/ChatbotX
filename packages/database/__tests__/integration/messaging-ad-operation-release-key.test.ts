// @vitest-environment node

/**
 * Freeing a deleted Click-to-Message ad's idempotency key against a real
 * PostgreSQL: only a deleted or deleting row loses its key, so a live ad's
 * draft is never re-created. Rolled back; skipped without `DATABASE_URL`.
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

describe.skipIf(!realDatabaseUrl())(
  "release a deleted ad's idempotency key",
  () => {
    test("frees the key of a deleted row only", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const suffix = `${Date.now()}-${Math.random()}`
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ad-op-key",
          suffix,
        })
        const inboxId = await seedInbox(tx, {
          name: "ad-op-key",
          channel: "webchat",
          sourceId: `ad-op-key-${suffix}`,
          workspaceId,
        })
        const integrationMessengerId = await seedMessengerIntegration(tx, {
          pageId: `page-${suffix}`,
          name: "Page",
          workspaceId,
          inboxId,
        })
        const rows = await tx
          .insert(messagingAdOperationModel)
          .values(
            (["deleted", "published"] as const).map((publishState) => ({
              workspaceId,
              channel: "messenger" as const,
              integrationMessengerId,
              adAccountId: "act_1",
              name: publishState,
              input:
                {} as (typeof messagingAdOperationModel.$inferInsert)["input"],
              publishState,
              idempotencyKey: `key-${publishState}`,
            })),
          )
          .returning({ id: messagingAdOperationModel.id })

        for (const row of rows) {
          await messagingAdOperationRepository.releaseDeletedIdempotencyKey(
            { id: row.id, workspaceId },
            tx,
          )
        }

        expect(
          await messagingAdOperationRepository.findByIdempotencyKey(
            { workspaceId, idempotencyKey: "key-deleted" },
            tx,
          ),
        ).toBeNull()
        expect(
          await messagingAdOperationRepository.findByIdempotencyKey(
            { workspaceId, idempotencyKey: "key-published" },
            tx,
          ),
        ).not.toBeNull()
      })
    })
  },
)
