import { type DatabaseClient, db, eq, sql } from "../../client"
import {
  type AdsApprovalCategory,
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
  /** Exact decimal text; null: the default ratio. */
  spendWarningRatio: string | null
  /** Currency code -> largest daily budget (decimal text); null: no enforced maximum. */
  spendMaximums: Record<string, string> | null
  /** The kinds of change that need a second person's approval; null or empty: none (the default). */
  approvalRequiredFor: AdsApprovalCategory[] | null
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
        spendWarningRatio: adsSettingsModel.spendWarningRatio,
        spendMaximums: adsSettingsModel.spendMaximums,
        approvalRequiredFor: adsSettingsModel.approvalRequiredFor,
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

  /**
   * Changes the spend guard rails under the row's lock: a ratio (`null` returns
   * to the default) and per-currency maximums merged into the saved map (`null`
   * removes a currency), so two saves for different currencies never undo each
   * other. Creates the row (default phone mode) when there is none.
   */
  async changeSpendGuardRails(
    input: {
      workspaceId: string
      warningRatio?: string | null
      maximums?: Record<string, string | null>
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx.transaction(async (client) => {
      await client
        .insert(adsSettingsModel)
        .values({
          workspaceId: input.workspaceId,
          phoneCountMode: DEFAULT_ADS_PHONE_COUNT_MODE,
        })
        .onConflictDoNothing({ target: adsSettingsModel.workspaceId })
      const [row] = await client
        .select({ spendMaximums: adsSettingsModel.spendMaximums })
        .from(adsSettingsModel)
        .where(eq(adsSettingsModel.workspaceId, input.workspaceId))
        .for("update")
        .limit(1)
      const merged = { ...(row?.spendMaximums ?? {}) }
      for (const [currency, amount] of Object.entries(input.maximums ?? {})) {
        if (amount === null) {
          delete merged[currency]
        } else {
          merged[currency] = amount
        }
      }
      await client
        .update(adsSettingsModel)
        .set({
          ...(input.warningRatio === undefined
            ? {}
            : { spendWarningRatio: input.warningRatio }),
          ...(input.maximums === undefined
            ? {}
            : {
                spendMaximums: Object.keys(merged).length > 0 ? merged : null,
              }),
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(adsSettingsModel.workspaceId, input.workspaceId))
    })
  },
}
