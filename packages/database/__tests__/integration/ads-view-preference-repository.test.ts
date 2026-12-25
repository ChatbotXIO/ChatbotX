// @vitest-environment node

/**
 * The Ads view preference row against a real PostgreSQL (needs the
 * `ads_view_preference` migration): no row reads as null, an upsert writes
 * only the parts given and null resets one, a row is per (workspace, user),
 * and deleting the user or the workspace deletes it. Every case runs in a
 * transaction that is rolled back. Skipped unless `DATABASE_URL` points at a
 * reachable database.
 */

import { describe, expect, test } from "vitest"
import { db, eq } from "../../src/client"
import { adsViewPreferenceRepository } from "../../src/repositories/ads-view-preference"
// biome-ignore lint/performance/noNamespaceImport: test seeds use the schema
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const columns = { version: 1, visible: ["spend", "reach"] } as const
const overviewCards = { version: 1, visible: ["conv", "phone"] } as const

describe.skipIf(!realDatabaseUrl())("ads view preference repository", () => {
  test("round-trips each part on its own and null resets one", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, ownerId: userId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-view",
        suffix: String(Date.now()),
      })
      const key = { workspaceId, userId }

      expect(await adsViewPreferenceRepository.find(key, tx)).toBeNull()

      await adsViewPreferenceRepository.upsert({ ...key, columns }, tx)
      expect(
        await adsViewPreferenceRepository.upsert({ ...key, overviewCards }, tx),
      ).toEqual({ columns, overviewCards })

      await adsViewPreferenceRepository.upsert({ ...key, columns: null }, tx)
      expect(await adsViewPreferenceRepository.find(key, tx)).toEqual({
        columns: null,
        overviewCards,
      })
    })
  })

  test("another user or workspace does not see the row", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const first = await seedOwnerWorkspace(tx, {
        prefix: "ads-view-a",
        suffix,
      })
      const second = await seedOwnerWorkspace(tx, {
        prefix: "ads-view-b",
        suffix,
      })
      await adsViewPreferenceRepository.upsert(
        { workspaceId: first.workspaceId, userId: first.ownerId, columns },
        tx,
      )

      expect(
        await adsViewPreferenceRepository.find(
          { workspaceId: first.workspaceId, userId: second.ownerId },
          tx,
        ),
      ).toBeNull()
      expect(
        await adsViewPreferenceRepository.find(
          { workspaceId: second.workspaceId, userId: first.ownerId },
          tx,
        ),
      ).toBeNull()
    })
  })

  test("deleting the user or the workspace deletes the row", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const owner = await seedOwnerWorkspace(tx, {
        prefix: "ads-view-owner",
        suffix,
      })
      const [member] = await tx
        .insert(schema.userModel)
        .values({ email: `ads-view-member-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const memberKey = { workspaceId: owner.workspaceId, userId: member.id }
      const ownerKey = { workspaceId: owner.workspaceId, userId: owner.ownerId }
      await adsViewPreferenceRepository.upsert({ ...memberKey, columns }, tx)
      await adsViewPreferenceRepository.upsert({ ...ownerKey, columns }, tx)

      await tx
        .delete(schema.userModel)
        .where(eq(schema.userModel.id, member.id))
      expect(await adsViewPreferenceRepository.find(memberKey, tx)).toBeNull()

      await tx
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, owner.workspaceId))
      expect(await adsViewPreferenceRepository.find(ownerKey, tx)).toBeNull()
    })
  })
})
