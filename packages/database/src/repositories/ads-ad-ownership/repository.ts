import { sql } from "drizzle-orm"
import { type DatabaseClient, db } from "../../client"
import type { AdsAdOwnershipNetwork } from "../../partials"
import { adsAdOwnershipModel } from "../../schema"

export type AdOwnership = {
  network: AdsAdOwnershipNetwork
  adKey: string
  adAccountId: string
  campaignId: string | null
}

/** Rows per statement: 5 bound values each (up to 5,000 per statement), far under the 65,535 parameter limit. */
export const OWNERSHIP_UPSERT_BATCH = 1000

/**
 * The rows an upsert writes: one per (network, adKey) (the last entry wins),
 * without an empty key or account, in one fixed order. The fixed order is the
 * lock order, so two concurrent standalone calls cannot deadlock each other;
 * it also makes the list a stable identity of what a call records.
 */
export const canonicalAdOwnership = (
  ads: readonly AdOwnership[],
): AdOwnership[] => {
  const unique = new Map<string, AdOwnership>()
  for (const ad of ads) {
    if (ad.adKey && ad.adAccountId) {
      unique.set(`${ad.network}\u0000${ad.adKey}`, ad)
    }
  }
  return [...unique.entries()]
    .sort(([a], [b]) => Number(a > b) - Number(a < b))
    .map(([, ad]) => ad)
}

export const adsAdOwnershipRepository = {
  /**
   * Records which ad account (and campaign) each ad belongs to, one statement
   * per batch. A row that already says the same is left untouched (a report
   * read must not rewrite the table); a changed one is updated. Rows are
   * written in {@link canonicalAdOwnership} order. A caller must not wrap
   * several calls in one transaction in conflicting order: the only production
   * caller passes no transaction.
   */
  async upsertMany(
    input: { workspaceId: string; ads: readonly AdOwnership[] },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const ads = canonicalAdOwnership(input.ads)
    for (let from = 0; from < ads.length; from += OWNERSHIP_UPSERT_BATCH) {
      await tx
        .insert(adsAdOwnershipModel)
        .values(
          ads.slice(from, from + OWNERSHIP_UPSERT_BATCH).map((ad) => ({
            workspaceId: input.workspaceId,
            ...ad,
          })),
        )
        .onConflictDoUpdate({
          target: [
            adsAdOwnershipModel.workspaceId,
            adsAdOwnershipModel.network,
            adsAdOwnershipModel.adKey,
          ],
          set: {
            adAccountId: sql`excluded."adAccountId"`,
            campaignId: sql`excluded."campaignId"`,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          },
          setWhere: sql`${adsAdOwnershipModel.adAccountId} IS DISTINCT FROM excluded."adAccountId"
            OR ${adsAdOwnershipModel.campaignId} IS DISTINCT FROM excluded."campaignId"`,
        })
    }
  },

  /** The ad account an ad is recorded under, or null while the ad's owner is not known. */
  async findAdAccountId(input: {
    workspaceId: string
    network: AdsAdOwnershipNetwork
    adKey: string
  }): Promise<string | null> {
    const row = await db.query.adsAdOwnershipModel.findFirst({
      columns: { adAccountId: true },
      where: {
        workspaceId: input.workspaceId,
        network: input.network,
        adKey: input.adKey,
      },
    })
    return row?.adAccountId ?? null
  },
}
