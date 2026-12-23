// @vitest-environment node

/**
 * The Ads settings row against a real PostgreSQL: no row reads as unset, an
 * upsert creates the row once and later ones replace the mode, and a workspace
 * never sees another's. Every case runs in a transaction that is rolled back.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { adsSettingsRepository } from "../../src/repositories/ads-settings"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

describe.skipIf(!realDatabaseUrl())("ads settings repository", () => {
  test("no row is null, an upsert saves the mode and a second one replaces it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-settings",
        suffix: String(Date.now()),
      })

      expect(
        await adsSettingsRepository.findPhoneCountMode(workspaceId, tx),
      ).toBeNull()

      await adsSettingsRepository.upsertPhoneCountMode(
        { workspaceId, phoneCountMode: "perContact" },
        tx,
      )
      expect(
        await adsSettingsRepository.findPhoneCountMode(workspaceId, tx),
      ).toBe("perContact")

      await adsSettingsRepository.upsertPhoneCountMode(
        { workspaceId, phoneCountMode: "perMessage" },
        tx,
      )
      expect(
        await adsSettingsRepository.findPhoneCountMode(workspaceId, tx),
      ).toBe("perMessage")
    })
  })

  test("a workspace does not see another workspace's mode", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const first = await seedOwnerWorkspace(tx, {
        prefix: "ads-settings-a",
        suffix,
      })
      const second = await seedOwnerWorkspace(tx, {
        prefix: "ads-settings-b",
        suffix,
      })

      await adsSettingsRepository.upsertPhoneCountMode(
        { workspaceId: first.workspaceId, phoneCountMode: "perMessage" },
        tx,
      )

      expect(
        await adsSettingsRepository.findPhoneCountMode(second.workspaceId, tx),
      ).toBeNull()
    })
  })
})
