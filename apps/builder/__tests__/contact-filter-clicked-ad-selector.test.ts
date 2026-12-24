import { describe, expect, test } from "vitest"
import {
  formatClickedAdSelectorLabel,
  formatClickedAdSelectorRange,
} from "@/features/contact-filter/components/contact-filter-config"
import {
  singleContactFilterConditionSchema,
  singleFlowConditionFilterConditionSchema,
} from "@/features/contact-filter/schema"
import { channelLabel } from "@/features/inboxes/lib/channel-label"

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
      )
    expect(label("camp-a")).toContain(
      "condition.fields.adProviders.meta · ads.attributed.row.unknownAd · camp-a · Dec 1",
    )
    expect(label(null)).toContain(
      "ads.attributed.row.unknownAd · ads.attributed.row.unknownCampaign · ",
    )
  })

  test("range: whole days show the inclusive last day as dates, in the selector's own clock", () => {
    expect(
      formatClickedAdSelectorRange(
        { from: "2026-11-27T00:00:00+07:00", to: "2026-12-24T00:00:00+07:00" },
        "en-US",
      ),
    ).toBe("Nov 27 – Dec 23, 2026")
    expect(
      formatClickedAdSelectorRange(
        { from: "2026-12-23T00:00:00+07:00", to: "2026-12-24T00:00:00+07:00" },
        "en-US",
      ),
    ).toBe("Dec 23, 2026")
  })

  test("range: hours show date and time, ending 1 ms before `to`", () => {
    const label = formatClickedAdSelectorRange(
      { from: "2026-11-27T09:00:00+07:00", to: "2026-12-23T17:00:00+07:00" },
      "en-US",
    )
    expect(label).toContain("Nov 27, 2026")
    expect(label).toContain("9:00")
    expect(label).toContain("Dec 23, 2026")
    expect(label).toContain("4:59")
  })
})
