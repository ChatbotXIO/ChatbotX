import {
  type MetaBudget,
  metaMinorToMajor,
} from "@chatbotx.io/integration-facebook-ads"
import {
  type ReadResult,
  readAdSetEntities,
  readCampaignEntities,
  readInventory,
} from "./ad-performance-report-reads"
import type { AdsBudget, AdsLevel } from "./ad-performance-report-schema"
import type { AdsAccountReadScope, AdsEntity } from "./network-adapter"

const budgetOf = (
  owner: { level: "campaign" | "adSet"; id: string },
  budget: MetaBudget | null,
  currency: string,
): AdsBudget | null =>
  budget && {
    ownerLevel: owner.level,
    ownerId: owner.id,
    period: budget.period,
    amount: metaMinorToMajor(budget.amountMinor, currency),
    remaining:
      budget.remainingMinor === null
        ? null
        : metaMinorToMajor(budget.remainingMinor, currency),
    currency,
  }

const NO_ENTITY_DATA: Pick<
  AdsEntity,
  | "campaignId"
  | "campaignName"
  | "adSetId"
  | "adSetName"
  | "reviewFeedback"
  | "schedule"
> = {
  campaignId: null,
  campaignName: null,
  adSetId: null,
  adSetName: null,
  reviewFeedback: [],
  schedule: null,
}

/**
 * Meta's campaigns, ad sets or ads of one account as `AdsEntity`, from the
 * account-scoped inventory reads (cached 10 minutes, keyed by the account's
 * mutation generation). The report's level snapshots read them, and the
 * status change and advice resolve every id through them: an id in this list
 * belongs to this account at this level.
 */
export async function readMetaEntities(
  scope: AdsAccountReadScope,
  level: AdsLevel,
): Promise<ReadResult<AdsEntity[]>> {
  const { currency } = scope
  switch (level) {
    case "campaign": {
      const read = await readCampaignEntities(scope)
      return read.status === "ok"
        ? {
            status: "ok",
            value: read.value.data.map((campaign) => ({
              ...NO_ENTITY_DATA,
              level,
              id: campaign.id,
              name: campaign.name,
              campaignId: campaign.id,
              campaignName: campaign.name,
              configuredStatus: campaign.configuredStatus,
              effectiveStatus: campaign.effectiveStatus,
              issues: campaign.issues,
              budget: budgetOf(
                { level, id: campaign.id },
                campaign.budget,
                currency,
              ),
            })),
          }
        : read
    }
    case "adSet": {
      const read = await readAdSetEntities(scope)
      return read.status === "ok"
        ? {
            status: "ok",
            value: read.value.data.map((adSet) => ({
              ...NO_ENTITY_DATA,
              level,
              id: adSet.id,
              name: adSet.name,
              campaignId: adSet.campaignId,
              adSetId: adSet.id,
              adSetName: adSet.name,
              configuredStatus: adSet.configuredStatus,
              effectiveStatus: adSet.effectiveStatus,
              issues: adSet.issues,
              budget: budgetOf({ level, id: adSet.id }, adSet.budget, currency),
              schedule: { start: adSet.startTime, end: adSet.endTime },
            })),
          }
        : read
    }
    case "ad": {
      const read = await readInventory(scope)
      return read.status === "ok"
        ? {
            status: "ok",
            value: read.value.data.map((ad) => ({
              ...NO_ENTITY_DATA,
              level,
              id: ad.id,
              name: ad.name ?? null,
              campaignId: ad.campaign?.id ?? null,
              campaignName: ad.campaign?.name ?? null,
              adSetId: ad.adset?.id ?? null,
              adSetName: ad.adset?.name ?? null,
              configuredStatus: ad.status ?? null,
              effectiveStatus: ad.effective_status ?? null,
              issues: ad.issues_info,
              reviewFeedback: ad.ad_review_feedback,
              budget: null,
            })),
          }
        : read
    }
    default:
      return level satisfies never
  }
}
