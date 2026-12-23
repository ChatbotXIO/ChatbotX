import { type DatabaseClient, db, eq, sql } from "../../client"
import type { AdsPhoneCountMode } from "../../partials"
import { adsSettingsModel } from "../../schema"

export const adsSettingsRepository = {
  /** The workspace's phone counting mode; null when it never saved one. */
  async findPhoneCountMode(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<AdsPhoneCountMode | null> {
    const [row] = await tx
      .select({ phoneCountMode: adsSettingsModel.phoneCountMode })
      .from(adsSettingsModel)
      .where(eq(adsSettingsModel.workspaceId, workspaceId))
      .limit(1)
    return row?.phoneCountMode ?? null
  },

  /** Create-or-replace on the workspace's unique key. */
  async upsertPhoneCountMode(
    input: { workspaceId: string; phoneCountMode: AdsPhoneCountMode },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .insert(adsSettingsModel)
      .values(input)
      .onConflictDoUpdate({
        target: adsSettingsModel.workspaceId,
        set: {
          phoneCountMode: input.phoneCountMode,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })
  },
}
