import { type DatabaseClient, db, eq, sql } from "../../client"
import {
  type AdsPhoneCountMode,
  DEFAULT_ADS_PHONE_COUNT_MODE,
} from "../../partials"
import { adsSettingsModel } from "../../schema"

export type AdsSettingsRow = {
  phoneCountMode: AdsPhoneCountMode
  /** Null: every Meta ad account. */
  metaAdAccountIds: string[] | null
  /** Null: every TikTok advertiser. */
  tiktokAdvertiserIds: string[] | null
}

/** Only the keys that are present change; `null` clears a selection back to "all". */
export type AdsSettingsChange = Partial<AdsSettingsRow>

export const adsSettingsRepository = {
  /** The workspace's saved settings; null when it never saved any. */
  async findSettings(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<AdsSettingsRow | null> {
    const [row] = await tx
      .select({
        phoneCountMode: adsSettingsModel.phoneCountMode,
        metaAdAccountIds: adsSettingsModel.metaAdAccountIds,
        tiktokAdvertiserIds: adsSettingsModel.tiktokAdvertiserIds,
      })
      .from(adsSettingsModel)
      .where(eq(adsSettingsModel.workspaceId, workspaceId))
      .limit(1)
    return row ?? null
  },

  /** Create-or-update on the workspace's unique key; a key left out keeps its saved value (a new row gets the default mode). */
  async upsertSettings(
    input: { workspaceId: string; change: AdsSettingsChange },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const { workspaceId, change } = input
    await tx
      .insert(adsSettingsModel)
      .values({
        workspaceId,
        ...change,
        phoneCountMode: change.phoneCountMode ?? DEFAULT_ADS_PHONE_COUNT_MODE,
      })
      .onConflictDoUpdate({
        target: adsSettingsModel.workspaceId,
        set: { ...change, updatedAt: sql`CURRENT_TIMESTAMP` },
      })
  },
}
