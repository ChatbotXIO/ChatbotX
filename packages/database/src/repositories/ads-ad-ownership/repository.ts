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

export const adsAdOwnershipRepository = {
  /**
   * Records which ad account (and campaign) each ad belongs to, one statement
   * per batch. A row that already says the same is left untouched (a report
   * read must not rewrite the table); a changed one is updated. The last
   * entry for a key wins inside a call.
   */
  async upsertMany(
    input: { workspaceId: string; ads: readonly AdOwnership[] },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const unique = new Map<string, AdOwnership>()
    for (const ad of input.ads) {
      if (ad.adKey && ad.adAccountId) {
        unique.set(`${ad.network}\u0000${ad.adKey}`, ad)
      }
    }
    // One lock order for every call, so two concurrent standalone calls cannot deadlock each other. A caller must not wrap several calls in one transaction in conflicting order.
    const ads = [...unique.entries()]
      .sort(([a], [b]) => Number(a > b) - Number(a < b))
      .map(([, ad]) => ad)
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
