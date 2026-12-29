// @vitest-environment node
import { describe, expect, test } from "vitest"
import { breakdownRowLabel } from "@/features/ads/lib/ads-breakdown"

const label = (dimension: "placement" | "device", key: string) =>
  breakdownRowLabel({
    dimension,
    key,
    locale: "vi",
    genderLabel: () => "gender",
    unknownLabel: "Not specified",
    valueLabel: (messageKey) => `t(${messageKey})`,
  })

describe("breakdownRowLabel device and placement", () => {
  test("translates a known device", () => {
    expect(label("device", "mobile_web")).toBe(
      "t(ads.breakdown.value.mobileWeb)",
    )
  })

  test("keeps the platform as a brand and translates the position", () => {
    expect(label("placement", "instagram/story")).toBe(
      "Instagram \u00b7 t(ads.breakdown.value.story)",
    )
    expect(label("placement", "audience_network/an_classic")).toBe(
      "Audience Network \u00b7 Audience Network",
    )
  })

  test("an unknown value falls back to the humanized text", () => {
    expect(label("device", "smart_tv")).toBe("Smart tv")
    expect(label("placement", "facebook/unknown")).toBe(
      "Facebook \u00b7 Not specified",
    )
    expect(label("device", "toString")).toBe("ToString")
    expect(label("placement", "tiktok/new_spot")).toBe("Tiktok \u00b7 New spot")
  })
})
