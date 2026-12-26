import type { GoogleAdsChangeStatusRow } from "@chatbotx.io/integration-google-ads"
import { describe, expect, test } from "vitest"
import {
  countPlannedResources,
  isEmptyPlan,
  planChangeReads,
} from "../src/ads-sync/change-feed/change-plan"
import {
  getFailureBackoffMinutes,
  getNextPollIntervalMinutes,
  isPollSlowerThanSchedule,
  MAX_POLL_MINUTES,
  MIN_POLL_MINUTES,
} from "../src/ads-sync/change-feed/poll-schedule"

const C = "customers/1234567890"
const row = (
  over: Partial<GoogleAdsChangeStatusRow>,
): GoogleAdsChangeStatusRow => ({
  resourceType: "CAMPAIGN",
  resourceStatus: "CHANGED",
  campaign: null,
  adGroup: null,
  adGroupAd: null,
  campaignBudget: null,
  ...over,
})

describe("what a window of change rows asks to read again", () => {
  test("nothing changed: an empty plan", () => {
    expect(isEmptyPlan(planChangeReads([]))).toBe(true)
  })

  test("a changed campaign: the campaign and everything under it", () => {
    const plan = planChangeReads([row({ campaign: `${C}/campaigns/11` })])
    expect([...plan.campaignIdsWithDescendants]).toEqual(["11"])
  })

  test("a changed ad: the ad itself, and its ad group and campaign alone (parents)", () => {
    const plan = planChangeReads([
      row({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/21~31`,
        adGroup: `${C}/adGroups/21`,
        campaign: `${C}/campaigns/11`,
      }),
    ])
    expect([...plan.adResourceNames]).toEqual([`${C}/adGroupAds/21~31`])
    expect([...plan.adGroupIdsAlone]).toEqual(["21"])
    expect([...plan.campaignIdsAlone]).toEqual(["11"])
    expect(plan.campaignIdsWithDescendants.size).toBe(0)
  })

  test("an ad whose parent fields Google left out still names its ad group (it is in the ad's own name)", () => {
    const plan = planChangeReads([
      row({
        resourceType: "AD_GROUP_AD",
        adGroupAd: `${C}/adGroupAds/21~31`,
      }),
    ])
    expect([...plan.adGroupIdsAlone]).toEqual(["21"])
  })

  test("a changed ad group: it and its ads, and its campaign alone", () => {
    const plan = planChangeReads([
      row({
        resourceType: "AD_GROUP",
        adGroup: `${C}/adGroups/21`,
        campaign: `${C}/campaigns/11`,
      }),
    ])
    expect([...plan.adGroupIdsWithAds]).toEqual(["21"])
    expect([...plan.campaignIdsAlone]).toEqual(["11"])
  })

  test("a changed campaign budget: the budget is named, the campaigns that share it are read by it", () => {
    const plan = planChangeReads([
      row({
        resourceType: "CAMPAIGN_BUDGET",
        campaignBudget: `${C}/campaignBudgets/900`,
      }),
    ])
    expect([...plan.budgetResourceNames]).toEqual([`${C}/campaignBudgets/900`])
  })

  test("a removed ad is marked removed, not read; its ad group is still read for its new state", () => {
    const plan = planChangeReads([
      row({
        resourceType: "AD_GROUP_AD",
        resourceStatus: "REMOVED",
        adGroupAd: `${C}/adGroupAds/21~31`,
      }),
    ])
    expect([...plan.removed.adKeys]).toEqual(["21~31"])
    expect(plan.adResourceNames.size).toBe(0)
    expect([...plan.adGroupIdsAlone]).toEqual(["21"])
  })

  test("a removed campaign is marked removed and its descendants are still read", () => {
    const plan = planChangeReads([
      row({ resourceStatus: "REMOVED", campaign: `${C}/campaigns/11` }),
    ])
    expect([...plan.removed.campaignKeys]).toEqual(["11"])
    expect([...plan.campaignIdsWithDescendants]).toEqual(["11"])
  })

  test("the same resource named by many rows counts once, and rows of other types are ignored", () => {
    const plan = planChangeReads([
      row({ campaign: `${C}/campaigns/11` }),
      row({ campaign: `${C}/campaigns/11` }),
      row({ resourceType: "AD_GROUP_CRITERION" }),
    ])
    expect(countPlannedResources(plan)).toBe(1)
  })
})

describe("how often an account is polled", () => {
  test("an empty poll doubles the wait up to a ceiling; a change brings it back to the minimum", () => {
    expect(
      getNextPollIntervalMinutes({ currentMinutes: 10, foundChanges: false }),
    ).toBe(20)
    expect(
      getNextPollIntervalMinutes({ currentMinutes: 200, foundChanges: false }),
    ).toBe(MAX_POLL_MINUTES)
    expect(
      getNextPollIntervalMinutes({ currentMinutes: 160, foundChanges: true }),
    ).toBe(MIN_POLL_MINUTES)
  })

  test("a poll interval that is not shorter than the scheduled pass cannot beat it", () => {
    expect(
      isPollSlowerThanSchedule({
        intervalMinutes: 80,
        inventoryCadenceMinutes: 60,
      }),
    ).toBe(true)
    expect(
      isPollSlowerThanSchedule({
        intervalMinutes: 20,
        inventoryCadenceMinutes: 60,
      }),
    ).toBe(false)
  })

  test("a failing poll backs off but never stops", () => {
    expect(getFailureBackoffMinutes(1)).toBe(5)
    expect(getFailureBackoffMinutes(3)).toBe(20)
    expect(getFailureBackoffMinutes(50)).toBe(60)
  })
})
