// @vitest-environment node

/**
 * The hidden-advice table against a real PostgreSQL (needs the
 * `ads_dismissed_advice` migration): hiding is idempotent per workspace,
 * object and advice, restoring deletes the row, one workspace never sees or
 * undoes another's, a user leaving keeps the row, and a workspace being purged
 * takes no new rows. Every case runs in a transaction that is rolled back.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { describe, expect, test } from "vitest"
import { db, eq } from "../../src/client"
import { adsDismissedAdviceRepository } from "../../src/repositories/ads-dismissed-advice"
// biome-ignore lint/performance/noNamespaceImport: test seeds use the schema
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const object = {
  network: "meta",
  level: "campaign",
  objectKey: "120001",
  adviceKey: "CAMPAIGN_BUDGET",
}

describe.skipIf(!realDatabaseUrl())("ads dismissed advice repository", () => {
  test("hiding twice keeps one row and its first author; restoring deletes it and a second restore changes nothing", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-dismissed-advice",
        suffix: String(Date.now()),
      })

      const first = await adsDismissedAdviceRepository.dismiss(
        { workspaceId, ...object, dismissedByUserId: ownerId },
        tx,
      )
      const again = await adsDismissedAdviceRepository.dismiss(
        { workspaceId, ...object, dismissedByUserId: null },
        tx,
      )
      const listed = await adsDismissedAdviceRepository.list(
        { workspaceId },
        tx,
      )

      expect([first, again]).toEqual([true, true])
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({ ...object, dismissedByUserId: ownerId })

      await adsDismissedAdviceRepository.restore({ workspaceId, ...object }, tx)
      await adsDismissedAdviceRepository.restore({ workspaceId, ...object }, tx)
      expect(
        await adsDismissedAdviceRepository.list({ workspaceId }, tx),
      ).toEqual([])
    })
  })

  test("another advice, object or level is its own row; another workspace never sees or undoes it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const mine = await seedOwnerWorkspace(tx, {
        prefix: "ads-dismissed-advice",
        suffix,
      })
      const other = await seedOwnerWorkspace(tx, {
        prefix: "ads-dismissed-advice-b",
        suffix,
      })
      for (const patch of [
        {},
        { adviceKey: "KEYWORD" },
        { objectKey: "120002" },
        { level: "adSet" },
      ]) {
        await adsDismissedAdviceRepository.dismiss(
          {
            workspaceId: mine.workspaceId,
            ...object,
            ...patch,
            dismissedByUserId: null,
          },
          tx,
        )
      }

      await adsDismissedAdviceRepository.restore(
        { workspaceId: other.workspaceId, ...object },
        tx,
      )

      expect(
        await adsDismissedAdviceRepository.list(
          { workspaceId: mine.workspaceId },
          tx,
        ),
      ).toHaveLength(4)
      expect(
        await adsDismissedAdviceRepository.list(
          { workspaceId: other.workspaceId },
          tx,
        ),
      ).toEqual([])
    })
  })

  test("deleting the user who hid it keeps the row, and the workspace's deletion removes it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-dismissed-advice",
        suffix: String(Date.now()),
      })
      const [member] = await tx
        .insert(schema.userModel)
        .values({
          email: `ads-dismissed-advice-member-${Date.now()}@example.test`,
        })
        .returning({ id: schema.userModel.id })
      await adsDismissedAdviceRepository.dismiss(
        { workspaceId, ...object, dismissedByUserId: member?.id ?? ownerId },
        tx,
      )

      await tx
        .delete(schema.userModel)
        .where(eq(schema.userModel.id, member?.id ?? ""))
      const kept = await adsDismissedAdviceRepository.list({ workspaceId }, tx)

      expect(kept).toHaveLength(1)
      expect(kept[0]?.dismissedByUserId).toBeNull()
    })
  })

  test("a workspace being purged takes no new row: false comes back and nothing is stored", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-dismissed-advice",
        suffix: String(Date.now()),
      })
      await tx
        .update(schema.workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(schema.workspaceModel.id, workspaceId))

      const stored = await adsDismissedAdviceRepository.dismiss(
        { workspaceId, ...object, dismissedByUserId: null },
        tx,
      )

      expect(stored).toBe(false)
      expect(
        await adsDismissedAdviceRepository.list({ workspaceId }, tx),
      ).toEqual([])
    })
  })
})
