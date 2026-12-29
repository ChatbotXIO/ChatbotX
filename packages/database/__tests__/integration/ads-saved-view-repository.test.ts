// @vitest-environment node

/**
 * The saved-view table against a real PostgreSQL (needs the `ads_saved_view`
 * migration): who sees which view, names that are unique per scope whatever
 * the case, an update that only applies in the scope and revision the caller
 * read, and the cascades of the user and the workspace. Every case runs in a
 * transaction that is rolled back. Skipped unless `DATABASE_URL` points at a
 * reachable database.
 */

import { describe, expect, test } from "vitest"
import { db, eq, isUniqueViolationError } from "../../src/client"
import { adsSavedViewRepository } from "../../src/repositories/ads-saved-view"
// biome-ignore lint/performance/noNamespaceImport: test seeds use the schema
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const config = { level: "campaign" }
const NAME_KEY = "AdsSavedView_workspaceId_scope_name_key"

const seedSecondUser = async (
  tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0],
  suffix: string,
) => {
  const [other] = await tx
    .insert(schema.userModel)
    .values({ email: `ads-saved-view-other-${suffix}@example.test` })
    .returning({ id: schema.userModel.id })
  return other?.id ?? ""
}

describe.skipIf(!realDatabaseUrl())("ads saved view repository", () => {
  test("a viewer sees the shared views and their own, never another member's personal one", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view",
        suffix,
      })
      const otherId = await seedSecondUser(tx, suffix)
      await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: null, name: "Shared", config },
        tx,
      )
      await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: ownerId, name: "Mine", config },
        tx,
      )
      const theirs = await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: otherId, name: "Theirs", config },
        tx,
      )

      const asOwner = await adsSavedViewRepository.list(
        { workspaceId, viewerUserId: ownerId, limit: 10, offset: 0 },
        tx,
      )
      expect(asOwner.rows.map((row) => row.name)).toEqual(["Mine", "Shared"])
      expect(asOwner.total).toBe(2)
      const asToken = await adsSavedViewRepository.list(
        { workspaceId, viewerUserId: null, limit: 10, offset: 0 },
        tx,
      )
      expect(asToken.rows.map((row) => row.name)).toEqual(["Shared"])
      expect(
        await adsSavedViewRepository.findVisible(
          { workspaceId, viewerUserId: ownerId, id: theirs.id },
          tx,
        ),
      ).toBeNull()
    })
  })

  test("a page of the list never repeats or skips a view", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-page",
        suffix: String(Date.now()),
      })
      for (const name of ["b", "A", "c", "D", "e"]) {
        await adsSavedViewRepository.insert(
          { workspaceId, ownerUserId: null, name, config },
          tx,
        )
      }
      const first = await adsSavedViewRepository.list(
        { workspaceId, viewerUserId: null, limit: 2, offset: 0 },
        tx,
      )
      const second = await adsSavedViewRepository.list(
        { workspaceId, viewerUserId: null, limit: 2, offset: 2 },
        tx,
      )
      const third = await adsSavedViewRepository.list(
        { workspaceId, viewerUserId: null, limit: 2, offset: 4 },
        tx,
      )
      expect(
        [...first.rows, ...second.rows, ...third.rows].map((row) => row.name),
      ).toEqual(["A", "b", "c", "D", "e"])
      expect(first.total).toBe(5)
    })
  })

  test("a name is unique per scope whatever its case, and free in another scope", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-name",
        suffix,
      })
      const otherId = await seedSecondUser(tx, suffix)
      await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: null, name: "Summer", config },
        tx,
      )
      const duplicate = tx.transaction((inner) =>
        adsSavedViewRepository.insert(
          { workspaceId, ownerUserId: null, name: "SUMMER", config },
          inner,
        ),
      )
      await expect(duplicate).rejects.toSatisfy((error) =>
        isUniqueViolationError(error, NAME_KEY),
      )

      // The same name as a personal view of each member, and of the other workspace's shared list.
      for (const ownerUserId of [ownerId, otherId]) {
        await adsSavedViewRepository.insert(
          { workspaceId, ownerUserId, name: "Summer", config },
          tx,
        )
      }
      const another = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-name-b",
        suffix,
      })
      await adsSavedViewRepository.insert(
        {
          workspaceId: another.workspaceId,
          ownerUserId: null,
          name: "Summer",
          config,
        },
        tx,
      )
    })
  })

  test("an update applies only in the scope and revision the caller read", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-update",
        suffix,
      })
      const view = await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: null, name: "Before", config },
        tx,
      )

      // Read as shared, but it was made personal in between: nothing is written.
      await adsSavedViewRepository.update(
        {
          workspaceId,
          id: view.id,
          currentOwnerUserId: null,
          ownerUserId: ownerId,
        },
        tx,
      )
      expect(
        await adsSavedViewRepository.update(
          {
            workspaceId,
            id: view.id,
            currentOwnerUserId: null,
            ownerUserId: null,
            name: "Stale",
          },
          tx,
        ),
      ).toBeNull()

      // A stale revision is refused, the current one is accepted, and a rename leaves the config alone.
      const current = await adsSavedViewRepository.findVisible(
        { workspaceId, viewerUserId: ownerId, id: view.id },
        tx,
      )
      expect(
        await adsSavedViewRepository.update(
          {
            workspaceId,
            id: view.id,
            currentOwnerUserId: ownerId,
            ownerUserId: ownerId,
            expectedUpdatedAt: new Date(0),
            name: "Stale",
          },
          tx,
        ),
      ).toBeNull()
      const renamed = await adsSavedViewRepository.update(
        {
          workspaceId,
          id: view.id,
          currentOwnerUserId: ownerId,
          ownerUserId: ownerId,
          expectedUpdatedAt: current?.updatedAt,
          name: "After",
        },
        tx,
      )
      expect(renamed).toMatchObject({ name: "After", config })
    })
  })

  test("two changes made from the same revision: exactly one applies, and every change advances the revision", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-revision",
        suffix: String(Date.now()),
      })
      const view = await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: null, name: "Base", config },
        tx,
      )
      const fromRevision = (name: string) =>
        adsSavedViewRepository.update(
          {
            workspaceId,
            id: view.id,
            currentOwnerUserId: null,
            ownerUserId: null,
            expectedUpdatedAt: view.updatedAt,
            name,
          },
          tx,
        )

      // Same transaction, so the same clock reading: only the explicit advance tells the revisions apart.
      const first = await fromRevision("First")
      const second = await fromRevision("Second")

      expect(first?.name).toBe("First")
      expect(second).toBeNull()
      expect(first?.updatedAt.getTime()).toBeGreaterThan(
        view.updatedAt.getTime(),
      )
    })
  })

  test("a delete applies only in the scope the caller read, and only in its workspace", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-delete",
        suffix,
      })
      const other = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-delete-b",
        suffix,
      })
      const view = await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: ownerId, name: "Mine", config },
        tx,
      )

      expect(
        await adsSavedViewRepository.delete(
          { workspaceId, id: view.id, ownerUserId: null },
          tx,
        ),
      ).toBe(false)
      expect(
        await adsSavedViewRepository.delete(
          { workspaceId: other.workspaceId, id: view.id, ownerUserId: ownerId },
          tx,
        ),
      ).toBe(false)
      expect(
        await adsSavedViewRepository.delete(
          { workspaceId, id: view.id, ownerUserId: ownerId },
          tx,
        ),
      ).toBe(true)
    })
  })

  test("deleting the member deletes their personal views and keeps the shared ones; deleting the workspace deletes all", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-cascade",
        suffix,
      })
      const memberId = await seedSecondUser(tx, suffix)
      await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: memberId, name: "Personal", config },
        tx,
      )
      await adsSavedViewRepository.insert(
        { workspaceId, ownerUserId: null, name: "Shared", config },
        tx,
      )

      await tx.delete(schema.userModel).where(eq(schema.userModel.id, memberId))
      const afterUser = await tx
        .select({ name: schema.adsSavedViewModel.name })
        .from(schema.adsSavedViewModel)
        .where(eq(schema.adsSavedViewModel.workspaceId, workspaceId))
      expect(afterUser).toEqual([{ name: "Shared" }])

      await tx
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      expect(
        await tx
          .select({ id: schema.adsSavedViewModel.id })
          .from(schema.adsSavedViewModel)
          .where(eq(schema.adsSavedViewModel.workspaceId, workspaceId)),
      ).toEqual([])
    })
  })

  test("the table refuses a blank or padded name", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-saved-view-check",
        suffix: String(Date.now()),
      })
      for (const name of ["", "  ", " padded "]) {
        await expect(
          tx.transaction((inner) =>
            adsSavedViewRepository.insert(
              { workspaceId, ownerUserId: null, name, config },
              inner,
            ),
          ),
        ).rejects.toThrow()
      }
    })
  })
})
