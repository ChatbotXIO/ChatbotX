import { describe, expect, test } from "vitest"
import {
  toGoogleAccountStatus,
  toGoogleEntityStatus,
  toMetaAccountStatus,
  toMetaEntityStatus,
  toTiktokAccountStatus,
  toTiktokEntityStatus,
} from "../src/ads-sync/status-map"

const tiktok = (secondaryStatus: string | null, operationStatus = "ENABLE") =>
  toTiktokEntityStatus({ isDeleted: false, operationStatus, secondaryStatus })

describe("TikTok entity status (the documented secondary_status words)", () => {
  test("only the serving words are active", () => {
    for (const word of [
      "CAMPAIGN_STATUS_ENABLE",
      "ADGROUP_STATUS_DELIVERY_OK",
      "AD_STATUS_DELIVERY_OK",
      "ADGROUP_STATUS_PARTIAL_AUDIT_DELIVERY_OK",
      "AD_STATUS_PARTIAL_AUDIT_DELIVERY_OK",
    ]) {
      expect(tiktok(word)).toBe("active")
    }
  })

  test("the ON switch never makes an object active: a blocked, ended or unknown word is not active", () => {
    const notServing = [
      "ADGROUP_STATUS_BALANCE_EXCEED",
      "AD_STATUS_BUDGET_EXCEED",
      "CAMPAIGN_STATUS_BUDGET_EXCEED",
      "AD_STATUS_CAMPAIGN_EXCEED",
      "ADGROUP_STATUS_NOT_START",
      "ADGROUP_STATUS_TIME_DONE",
      "AD_STATUS_DONE",
      "AD_STATUS_CAMPAIGN_DISABLE",
      "AD_STATUS_ADGROUP_DISABLE",
      "ADGROUP_STATUS_CAMPAIGN_DISABLE",
      "ADGROUP_STATUS_PIXEL_UNBIND",
      "ADGROUP_STATUS_INDUSTRY_QUALIFICATION_MISSING",
      "ADGROUP_STATUS_INDUSTRY_QUALIFICATION_DENY",
      "AD_STATUS_TRANSCODING_FAIL",
      "ADVERTISER_ACCOUNT_PUNISH",
      "AD_STATUS_REVIEW_PARTIALLY_APPROVED",
      "AD_STATUS_REAUDIT",
      "AD_STATUS_DELIVERY_AND_REAUDIT",
      "CAMPAIGN_STATUS_REVIEW_DISAPPROVED",
      "AD_STATUS_PRIVACY_POLICY_REJECTED",
      "SOME_NEW_WORD_TIKTOK_ADDS_LATER",
      "AD_STATUS_DELIVERY_OK_PLUS_SOMETHING",
    ]
    for (const word of notServing) {
      expect(tiktok(word), word).not.toBe("active")
    }
    expect(tiktok(null)).toBe("other")
    expect(tiktok("")).toBe("other")
  })

  test("each documented family maps to its neutral status", () => {
    expect(tiktok("AD_STATUS_REAUDIT")).toBe("inReview")
    expect(tiktok("ADGROUP_STATUS_SHADOW_ADGROUP_REAUDIT")).toBe("inReview")
    expect(tiktok("AD_STATUS_AUDIT")).toBe("inReview")
    expect(tiktok("AD_STATUS_AUDIT_DENY")).toBe("rejected")
    expect(tiktok("CAMPAIGN_STATUS_REVIEW_DISAPPROVED")).toBe("rejected")
    expect(tiktok("AD_STATUS_PRIVACY_POLICY_REJECTED")).toBe("rejected")
    expect(tiktok("AD_STATUS_CAMPAIGN_DISABLE")).toBe("paused")
    expect(tiktok("ADGROUP_STATUS_BALANCE_EXCEED")).toBe("withIssues")
    expect(tiktok("ADGROUP_STATUS_TIME_DONE")).toBe("other")
    expect(tiktok("ADGROUP_STATUS_NOT_START")).toBe("other")
  })

  test("a switch that is OFF with no listed word is paused; a deleted object is deleted", () => {
    expect(tiktok(null, "DISABLE")).toBe("paused")
    expect(tiktok("SOMETHING_UNKNOWN", "DISABLE")).toBe("paused")
    expect(tiktok(null, "FROZEN")).toBe("other")
    expect(
      toTiktokEntityStatus({
        isDeleted: true,
        operationStatus: "ENABLE",
        secondaryStatus: "AD_STATUS_DELIVERY_OK",
      }),
    ).toBe("deleted")
  })
})

describe("Google entity status", () => {
  const google = (input: {
    primary?: string | null
    status?: string | null
    approval?: string | null
    review?: string | null
  }) =>
    toGoogleEntityStatus({
      status: input.status ?? null,
      primaryStatus: input.primary ?? null,
      approvalStatus: input.approval ?? null,
      reviewStatus: input.review ?? null,
    })

  test("primary_status: LEARNING serves; PENDING and ENDED are not a review; unknown is never active", () => {
    expect(google({ primary: "ELIGIBLE" })).toBe("active")
    expect(google({ primary: "LEARNING" })).toBe("active")
    expect(google({ primary: "PENDING" })).toBe("other")
    expect(google({ primary: "ENDED" })).toBe("other")
    expect(google({ primary: "PAUSED" })).toBe("paused")
    expect(google({ primary: "NOT_ELIGIBLE" })).toBe("withIssues")
    expect(google({ primary: "LIMITED" })).toBe("withIssues")
    expect(google({ primary: "MISCONFIGURED" })).toBe("withIssues")
    expect(google({ primary: "REMOVED" })).toBe("deleted")
    expect(google({ primary: "UNKNOWN" })).toBe("other")
    expect(google({ status: "ENABLED" })).toBe("other")
  })

  test("an ad's policy fields come first", () => {
    expect(google({ primary: "ELIGIBLE", approval: "DISAPPROVED" })).toBe(
      "rejected",
    )
    expect(
      google({ primary: "ELIGIBLE", approval: "AREA_OF_INTEREST_ONLY" }),
    ).toBe("withIssues")
    expect(google({ primary: "ELIGIBLE", approval: "APPROVED_LIMITED" })).toBe(
      "withIssues",
    )
    expect(google({ primary: "ELIGIBLE", review: "REVIEW_IN_PROGRESS" })).toBe(
      "inReview",
    )
    expect(
      google({ primary: "ELIGIBLE", approval: "APPROVED", review: "REVIEWED" }),
    ).toBe("active")
  })

  test("an ad in a paused ad group reads paused (primary_status folds the parent in)", () => {
    expect(
      google({ primary: "PAUSED", status: "ENABLED", approval: "APPROVED" }),
    ).toBe("paused")
  })
})

describe("Meta entity and account status", () => {
  test("archived and deleted are what Meta says; unknown words are other", () => {
    expect(toMetaEntityStatus("ARCHIVED", "ARCHIVED")).toBe("archived")
    expect(toMetaEntityStatus("DELETED", null)).toBe("deleted")
    expect(toMetaEntityStatus("SOMETHING_NEW", null)).toBe("other")
  })

  test("account_status keeps the states that cannot serve", () => {
    expect(toMetaAccountStatus(1)).toBe("active")
    expect(toMetaAccountStatus(2)).toBe("disabled")
    expect(toMetaAccountStatus(100)).toBe("disabled")
    expect(toMetaAccountStatus(101)).toBe("closed")
    expect(toMetaAccountStatus(201)).toBe("other")
  })
})

describe("account status of Google and TikTok", () => {
  test("Google SUSPENDED, CANCELED and CLOSED are not active", () => {
    expect(toGoogleAccountStatus("ENABLED")).toBe("active")
    expect(toGoogleAccountStatus("SUSPENDED")).toBe("disabled")
    expect(toGoogleAccountStatus("CANCELED")).toBe("closed")
    expect(toGoogleAccountStatus("CLOSED")).toBe("closed")
    expect(toGoogleAccountStatus(null)).toBe("other")
  })

  test("TikTok advertiser status", () => {
    expect(toTiktokAccountStatus("STATUS_ENABLE")).toBe("active")
    expect(toTiktokAccountStatus("STATUS_DISABLE")).toBe("closed")
    expect(toTiktokAccountStatus("STATUS_LIMIT")).toBe("disabled")
    expect(toTiktokAccountStatus("STATUS_CONFIRM_FAIL")).toBe("rejected")
    expect(toTiktokAccountStatus("STATUS_PENDING_CONFIRM")).toBe("inReview")
    expect(toTiktokAccountStatus("STATUS_FROM_THE_FUTURE")).toBe("other")
    expect(toTiktokAccountStatus(null)).toBe("other")
  })
})
