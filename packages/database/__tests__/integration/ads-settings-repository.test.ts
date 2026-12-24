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
  test("no row is null; an upsert saves, a later one changes only the keys it names", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-settings",
        suffix: String(Date.now()),
      })
      expect(
        await adsSettingsRepository.findSettings(workspaceId, tx),
      ).toBeNull()

      // A selection saved first creates the row with the default mode.
      await adsSettingsRepository.upsertSettings(
        { workspaceId, change: { metaAdAccountIds: ["act_1", "act_2"] } },
        tx,
      )
      expect(await adsSettingsRepository.findSettings(workspaceId, tx)).toEqual(
        {
          phoneCountMode: "perAdClick",
          metaAdAccountIds: ["act_1", "act_2"],
          tiktokAdvertiserIds: null,
        },
      )

      await adsSettingsRepository.upsertSettings(
        { workspaceId, change: { phoneCountMode: "perMessage" } },
        tx,
      )
      expect(await adsSettingsRepository.findSettings(workspaceId, tx)).toEqual(
        {
          phoneCountMode: "perMessage",
          metaAdAccountIds: ["act_1", "act_2"],
          tiktokAdvertiserIds: null,
        },
      )

      // null returns a network to every account.
      await adsSettingsRepository.upsertSettings(
        { workspaceId, change: { metaAdAccountIds: null } },
        tx,
      )
      expect(
        (await adsSettingsRepository.findSettings(workspaceId, tx))
          ?.metaAdAccountIds,
      ).toBeNull()
    })
  })

  test("a workspace does not see another workspace's settings", async () => {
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

      await adsSettingsRepository.upsertSettings(
        {
          workspaceId: first.workspaceId,
          change: { phoneCountMode: "perMessage" },
        },
        tx,
      )

      expect(
        await adsSettingsRepository.findSettings(second.workspaceId, tx),
      ).toBeNull()
    })
  })
})
