import { and, type DatabaseClient, db, eq, sql } from "../../client"
import type { AdsOverviewCards, AdsViewColumns } from "../../partials"
import { adsViewPreferenceModel } from "../../schema"

/** Stored values as they are in the row: callers parse them before use. */
export type StoredAdsViewPreference = {
  columns: unknown
  overviewCards: unknown
}

type AdsViewPreferenceKey = { workspaceId: string; userId: string }

const storedColumns = {
  columns: adsViewPreferenceModel.columns,
  overviewCards: adsViewPreferenceModel.overviewCards,
}

export const adsViewPreferenceRepository = {
  /** The user's row in the workspace; null when they never saved one. */
  async find(
    key: AdsViewPreferenceKey,
    tx: DatabaseClient = db,
  ): Promise<StoredAdsViewPreference | null> {
    const [row] = await tx
      .select(storedColumns)
      .from(adsViewPreferenceModel)
      .where(
        and(
          eq(adsViewPreferenceModel.workspaceId, key.workspaceId),
          eq(adsViewPreferenceModel.userId, key.userId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Create-or-update on (workspaceId, userId) in one statement. Only the parts
   * given are written (null clears one back to the default), so saving the
   * columns never resets the cards.
   */
  async upsert(
    input: AdsViewPreferenceKey & {
      columns?: AdsViewColumns | null
      overviewCards?: AdsOverviewCards | null
    },
    tx: DatabaseClient = db,
  ): Promise<StoredAdsViewPreference> {
    const set = {
      ...(input.columns === undefined ? {} : { columns: input.columns }),
      ...(input.overviewCards === undefined
        ? {}
        : { overviewCards: input.overviewCards }),
      updatedAt: sql`CURRENT_TIMESTAMP`,
    }
    const [row] = await tx
      .insert(adsViewPreferenceModel)
      .values({
        workspaceId: input.workspaceId,
        userId: input.userId,
        columns: input.columns ?? null,
        overviewCards: input.overviewCards ?? null,
      })
      .onConflictDoUpdate({
        target: [
          adsViewPreferenceModel.workspaceId,
          adsViewPreferenceModel.userId,
        ],
        set,
      })
      .returning(storedColumns)
    if (!row) {
      throw new Error("AdsViewPreference upsert returned no row")
    }
    return row
  },
}
