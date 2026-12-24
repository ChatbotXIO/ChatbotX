import { describe, expect, test } from "vitest"
import { isTiktokDeleted } from "../src/ads-analytics/tiktok-network-rows"

describe("isTiktokDeleted", () => {
  test.each([
    "CAMPAIGN_STATUS_DELETE",
    "ADGROUP_STATUS_DELETE",
    "ADGROUP_STATUS_CAMPAIGN_DELETE",
    "AD_STATUS_DELETE",
    "AD_STATUS_ADGROUP_DELETE",
    "AD_STATUS_CAMPAIGN_DELETE",
    "STATUS_DELETE",
  ])("%s is deleted", (secondaryStatus) => {
    expect(
      isTiktokDeleted({ operationStatus: "ENABLE", secondaryStatus }),
    ).toBe(true)
  })

  test.each([
    "AD_STATUS_NOT_DELETE",
    "CAMPAIGN_STATUS_NOT_DELETE",
    "AD_STATUS_DELIVERY_OK",
  ])("%s is not deleted", (secondaryStatus) => {
    expect(
      isTiktokDeleted({ operationStatus: "ENABLE", secondaryStatus }),
    ).toBe(false)
  })

  test("the DELETE switch is deleted without a secondary status", () => {
    expect(
      isTiktokDeleted({ operationStatus: "DELETE", secondaryStatus: null }),
    ).toBe(true)
  })
})
