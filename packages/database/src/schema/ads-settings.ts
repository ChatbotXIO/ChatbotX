import { jsonb, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import {
  type AdsPhoneCountMode,
  adsPhoneCountModes,
} from "../partials/ads-attribution"
import type { AdsApprovalCategory } from "../partials/ads-staged-change"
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
    // The ad accounts the Ads menu works with, per network. NULL (and no row)
    // means every account the connection lists. A list is an explicit choice:
    // accounts added later are not in it. Reads filter by it; facts and
    // attribution are never stopped for the accounts left out.
    metaAdAccountIds: text().array(),
    tiktokAdvertiserIds: text().array(),
    // Spend guard rails (Stage 3). NULL ratio = the default (2x); NULL maximums =
    // no enforced maximum. `spendMaximums` maps a currency code to the largest
    // daily budget as an exact decimal string; a currency left out has none.
    spendWarningRatio: text(),
    spendMaximums: jsonb().$type<Record<string, string>>(),
    // Which kinds of change need a second person to approve them (`money`, `delete`). NULL (and no row) = none: the policy is off by default.
    approvalRequiredFor: text().$type<AdsApprovalCategory>().array(),
  },
  (table) => [uniqueIndex("AdsSettings_workspaceId_key").on(table.workspaceId)],
)
