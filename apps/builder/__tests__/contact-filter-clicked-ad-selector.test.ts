import { describe, expect, test } from "vitest"
import { buildClickedAdContactsHref } from "@/features/ads/lib/build-clicked-ad-contacts-href"
import {
  formatClickedAdSelectorLabel,
  formatClickedAdSelectorRange,
} from "@/features/contact-filter/components/contact-filter-config"
import {
  singleContactFilterConditionSchema,
  singleFlowConditionFilterConditionSchema,
} from "@/features/contact-filter/schema"
import { channelLabel } from "@/features/inboxes/lib/channel-label"

const VN = "Asia/Ho_Chi_Minh"
const NEW_YORK = "America/New_York"

const adClick = {
  network: "google",
  adKey: "155~700123",
  from: "2026-12-01T00:00:00+07:00",
  to: "2026-12-08T00:00:00+07:00",
}

const parse = (condition: Record<string, unknown>) =>
  singleContactFilterConditionSchema.safeParse(condition)

describe("clickedAd exact selector (adClick)", () => {
  test("an old numeric condition parses unchanged", () => {
    const old = { field: "clickedAd", operator: "in", value: ["120250910339"] }
    const result = parse(old)
    expect(result.success).toBe(true)
    expect(result.data).toEqual(old)
    expect(parse({ field: "clickedAd", operator: "isEmpty" }).success).toBe(
      true,
    )
  })

  test("an old condition still needs numeric ids", () => {
    expect(
      parse({ field: "clickedAd", operator: "in", value: ["abc"] }).success,
    ).toBe(false)
  })

  test("accepts the selector with operator in, keeping every part", () => {
    const condition = {
      field: "clickedAd",
      operator: "in",
      adClick: { ...adClick, channel: "zalo", inboxIds: ["11"] },
    }
    const result = parse(condition)
    expect(result.success).toBe(true)
    expect(result.data).toEqual(condition)
  })

  test("accepts the unknown ad and non-numeric ids", () => {
    expect(
      parse({
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, network: "meta", adKey: null },
      }).success,
    ).toBe(true)
    expect(
      parse({
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, network: "tiktok", adKey: "ad_7A-x" },
      }).success,
    ).toBe(true)
  })

  test.each([
    ["value and adClick together", { value: ["1"] }, {}],
    ["another operator", { operator: "notIn" }, {}],
    ["a Google key without its ad group", {}, { adKey: "700123" }],
    ["an empty range", {}, { to: adClick.from }],
    ["a window over 366 days", {}, { from: "2025-12-01T00:00:00+07:00" }],
    ["a time without offset", {}, { from: "2026-12-01T00:00:00" }],
    ["an unknown network", {}, { network: "bing" }],
    ["a non-numeric inbox id", {}, { inboxIds: ["x"] }],
    ["an unknown key", {}, { adSetId: "1" }],
    ["an empty campaign id", {}, { campaignId: "" }],
  ])("rejects %s", (_name, conditionPatch, selectorPatch) => {
    expect(
      parse({
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, ...selectorPatch },
        ...conditionPatch,
      }).success,
    ).toBe(false)
  })

  test("accepts a campaign the click carried, or none (null)", () => {
    for (const campaignId of ["camp-a", null]) {
      const condition = {
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, adKey: null, campaignId },
      }
      expect(parse(condition).data).toEqual(condition)
    }
  })

  test("adKeys (a TikTok Smart+ ad's creative ids) is kept beside the ad's own key", () => {
    const condition = {
      field: "clickedAd",
      operator: "in",
      adClick: {
        ...adClick,
        network: "tiktok",
        adKey: "ad_1",
        adKeys: ["c1", "c2"],
      },
    }
    expect(parse(condition).data).toEqual(condition)
  })

  test.each([
    [
      "adKeys without an ad key (the unknown ad)",
      { network: "tiktok", adKey: null, adKeys: ["c1"] },
    ],
    ["an empty adKeys", { network: "tiktok", adKey: "ad_1", adKeys: [] }],
    [
      "more than 100 adKeys",
      {
        network: "tiktok",
        adKey: "ad_1",
        adKeys: Array.from({ length: 101 }, (_, index) => `c${index}`),
      },
    ],
    ["a Google adKeys without its ad group", { adKeys: ["700123"] }],
  ])("rejects %s", (_name, selectorPatch) => {
    expect(
      parse({
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, ...selectorPatch },
      }).success,
    ).toBe(false)
  })

  test("rejects more than 50 inboxes", () => {
    const inboxIds = Array.from({ length: 51 }, (_, index) => `${index + 1}`)
    expect(
      parse({
        field: "clickedAd",
        operator: "in",
        adClick: { ...adClick, inboxIds },
      }).success,
    ).toBe(false)
  })

  test("is not accepted on the flow Condition step", () => {
    expect(
      singleFlowConditionFilterConditionSchema.safeParse({
        field: "clickedAd",
        operator: "in",
        adClick,
      }).success,
    ).toBe(false)
  })

  test("chip label names network, ad, range, channel and inboxes", () => {
    const t = (key: string, values?: Record<string, number>) =>
      values ? `${key}(${values.count})` : key
    expect(
      formatClickedAdSelectorLabel(
        {
          network: "google",
          adKey: null,
          from: adClick.from,
          to: adClick.to,
          channel: "zalo",
          inboxIds: ["1", "2"],
        },
        t,
        "en-US",
        VN,
      ),
    ).toBe(
      // "Ad unknown" in the Ads report's own words; the exclusive end shown as its last day.
      `condition.fields.clickedAd: condition.fields.adProviders.google · ads.attributed.row.unknownAd · Dec 1 – 7, 2026 · ${channelLabel("zalo")} · condition.clickedAdSelector.inboxCount(2)`,
    )
  })

  test('chip label names the click\'s campaign when set, "Campaign unknown" for none', () => {
    const t = (key: string) => key
    const label = (campaignId: string | null) =>
      formatClickedAdSelectorLabel(
        { ...adClick, network: "meta", adKey: null, campaignId },
        t,
        "en-US",
        VN,
      )
    expect(label("camp-a")).toContain(
      "condition.fields.adProviders.meta · ads.attributed.row.unknownAd · camp-a · Dec 1",
    )
    expect(label(null)).toContain(
      "ads.attributed.row.unknownAd · ads.attributed.row.unknownCampaign · ",
    )
  })

  test("range: whole days in the workspace timezone show the inclusive last day as dates", () => {
    expect(
      formatClickedAdSelectorRange(
        { from: "2026-11-26T17:00:00.000Z", to: "2026-12-23T17:00:00.000Z" },
        "en-US",
        VN,
      ),
    ).toBe("Nov 27 – Dec 23, 2026")
    expect(
      formatClickedAdSelectorRange(
        { from: "2026-12-23T00:00:00+07:00", to: "2026-12-24T00:00:00+07:00" },
        "en-US",
        VN,
      ),
    ).toBe("Dec 23, 2026")
  })

  test("range: hours show date and time in the workspace timezone, ending 1 ms before `to`", () => {
    const label = formatClickedAdSelectorRange(
      { from: "2026-11-27T02:00:00.000Z", to: "2026-12-23T10:00:00.000Z" },
      "en-US",
      VN,
    )
    expect(label).toContain("Nov 27, 2026")
    expect(label).toContain("9:00")
    expect(label).toContain("Dec 23, 2026")
    expect(label).toContain("4:59")
  })

  // The Ads report's `effectiveRange` is UTC instants of the workspace's day
  // starts; the chip must read them back as those days, not as UTC clocks.
  test.each([
    [
      VN,
      { from: "2026-12-09T17:00:00.000Z", to: "2026-12-11T17:00:00.000Z" },
      "Dec 10 – 11, 2026",
    ],
    [
      // Spans the 2026-11-01 fall-back: the two ends have different offsets.
      NEW_YORK,
      { from: "2026-10-31T04:00:00.000Z", to: "2026-11-03T05:00:00.000Z" },
      "Oct 31 – Nov 2, 2026",
    ],
  ])("report range → contacts link → chip label, in %s", (timeZone, range, expected) => {
    const href = buildClickedAdContactsHref({
      workspaceId: "1",
      network: "meta",
      adKey: "120250910339",
      ...range,
    })
    const filter = JSON.parse(
      new URL(href ?? "", "https://app.test").searchParams.get(
        "contactFilter",
      ) ?? "",
    )
    const result = parse(filter.conditions[0])
    expect(result.success).toBe(true)
    const condition = result.data
    if (!(condition && "adClick" in condition && condition.adClick)) {
      throw new Error("expected an adClick condition")
    }
    expect(
      formatClickedAdSelectorLabel(
        condition.adClick,
        (key) => key,
        "en-US",
        timeZone,
      ),
    ).toBe(
      `condition.fields.clickedAd: condition.fields.adProviders.meta · 120250910339 · ${expected}`,
    )
  })
})
