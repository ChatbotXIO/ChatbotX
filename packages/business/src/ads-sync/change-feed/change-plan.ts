import type { GoogleAdsChangeStatusRow } from "@chatbotx.io/integration-google-ads"

/**
 * What a window of `change_status` rows means for the inventory: which
 * resources to read again, never what their values are. The dependencies come
 * from the stored status being derived: an ad's `primary_status` folds in a
 * paused ad group or campaign, and a campaign's folds in its ads and budget.
 *
 * - a campaign row (also one Google fills for a change below it): the campaign
 *   and everything under it, by campaign id;
 * - an ad group row: the ad group and its ads, by ad group id, and its campaign;
 * - an ad row: the ad, and its ad group and campaign (parents are read alone);
 * - a budget row: every campaign that uses the budget (a shared budget has several).
 * A REMOVED resource is also marked deleted; the inventory queries leave removed
 * resources out, so it is never "read again".
 */
export type ChangeReadPlan = {
  /** Read each campaign with its ad groups and ads. */
  campaignIdsWithDescendants: Set<string>
  /** Read each ad group with its ads. */
  adGroupIdsWithAds: Set<string>
  /** Read the campaign alone (a child below it changed). */
  campaignIdsAlone: Set<string>
  /** Read the ad group alone (an ad below it changed). */
  adGroupIdsAlone: Set<string>
  /** Resource names of changed ads (`customers/1/adGroupAds/2~3`). */
  adResourceNames: Set<string>
  /** Resource names of changed campaign budgets. */
  budgetResourceNames: Set<string>
  removed: {
    campaignKeys: Set<string>
    adSetKeys: Set<string>
    adKeys: Set<string>
  }
}

const CAMPAIGN_NAME = /^customers\/\d+\/campaigns\/(\d+)$/
const AD_GROUP_NAME = /^customers\/\d+\/adGroups\/(\d+)$/
const AD_NAME = /^customers\/\d+\/adGroupAds\/(\d+)~(\d+)$/
const BUDGET_NAME = /^customers\/\d+\/campaignBudgets\/\d+$/

const idOf = (name: string | null, pattern: RegExp): string | null =>
  name?.match(pattern)?.[1] ?? null

export function planChangeReads(
  rows: readonly GoogleAdsChangeStatusRow[],
): ChangeReadPlan {
  const plan: ChangeReadPlan = {
    campaignIdsWithDescendants: new Set(),
    adGroupIdsWithAds: new Set(),
    campaignIdsAlone: new Set(),
    adGroupIdsAlone: new Set(),
    adResourceNames: new Set(),
    budgetResourceNames: new Set(),
    removed: {
      campaignKeys: new Set(),
      adSetKeys: new Set(),
      adKeys: new Set(),
    },
  }
  for (const row of rows) {
    const isRemoved = row.resourceStatus === "REMOVED"
    const campaignId = idOf(row.campaign, CAMPAIGN_NAME)
    const adGroupId = idOf(row.adGroup, AD_GROUP_NAME)
    switch (row.resourceType) {
      case "CAMPAIGN": {
        if (campaignId) {
          plan.campaignIdsWithDescendants.add(campaignId)
          if (isRemoved) {
            plan.removed.campaignKeys.add(campaignId)
          }
        }
        break
      }
      case "AD_GROUP": {
        if (adGroupId) {
          plan.adGroupIdsWithAds.add(adGroupId)
          if (isRemoved) {
            plan.removed.adSetKeys.add(adGroupId)
          }
        }
        if (campaignId) {
          plan.campaignIdsAlone.add(campaignId)
        }
        break
      }
      case "AD_GROUP_AD": {
        const match = row.adGroupAd?.match(AD_NAME)
        if (match?.[1] && row.adGroupAd) {
          const adKey = `${match[1]}~${match[2]}`
          // The ad group is in the ad's own name, so a missing parent field costs nothing.
          plan.adGroupIdsAlone.add(match[1])
          if (isRemoved) {
            plan.removed.adKeys.add(adKey)
          } else {
            plan.adResourceNames.add(row.adGroupAd)
          }
        }
        if (campaignId) {
          plan.campaignIdsAlone.add(campaignId)
        }
        break
      }
      case "CAMPAIGN_BUDGET": {
        if (row.campaignBudget && BUDGET_NAME.test(row.campaignBudget)) {
          plan.budgetResourceNames.add(row.campaignBudget)
        }
        break
      }
      default:
        break
    }
  }
  return plan
}

/** Distinct resources the plan names: the poll's own bound on one window's work. */
export const countPlannedResources = (plan: ChangeReadPlan): number =>
  plan.campaignIdsWithDescendants.size +
  plan.adGroupIdsWithAds.size +
  plan.campaignIdsAlone.size +
  plan.adGroupIdsAlone.size +
  plan.adResourceNames.size +
  plan.budgetResourceNames.size

export const isEmptyPlan = (plan: ChangeReadPlan): boolean =>
  countPlannedResources(plan) === 0 &&
  plan.removed.campaignKeys.size +
    plan.removed.adSetKeys.size +
    plan.removed.adKeys.size ===
    0
