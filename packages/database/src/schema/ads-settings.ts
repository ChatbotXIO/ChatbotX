import { pgEnum, pgTable, uniqueIndex } from "drizzle-orm/pg-core"
import {
  type AdsPhoneCountMode,
  adsPhoneCountModes,
} from "../partials/ads-attribution"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

export const adsPhoneCountModeEnum = pgEnum(
  "adsPhoneCountMode",
  adsPhoneCountModes.options as [AdsPhoneCountMode, ...AdsPhoneCountMode[]],
)

/**
 * Workspace-owned Ads options, one row per workspace. No row means every
 * option is at its default. Not copied by templates: it is a workspace
 * preference, not something a user builds and shares.
 */
export const adsSettingsModel = pgTable(
  "AdsSettings",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // NO `.default()` on purpose (AGENTS.md): every insert writes it. No row
    // reads as `perAdClick`.
    phoneCountMode: adsPhoneCountModeEnum().notNull(),
  },
  (table) => [uniqueIndex("AdsSettings_workspaceId_key").on(table.workspaceId)],
)
