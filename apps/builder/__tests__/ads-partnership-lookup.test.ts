import { describe, expect, test } from "vitest"
import { parsePartnershipLookup } from "@/features/ads-campaign/lib/partnership-lookup"

describe("parsePartnershipLookup", () => {
  test.each([
    [
      "https://www.instagram.com/p/AbC123/",
      "https://www.instagram.com/p/AbC123/",
    ],
    [
      "  https://www.instagram.com/reel/XyZ/?igsh=abc#top ",
      "https://www.instagram.com/reel/XyZ/",
    ],
    ["instagram.com/p/AbC123", "https://www.instagram.com/p/AbC123/"],
  ])("reads %s as a post link", (text, permalink) => {
    expect(parsePartnershipLookup(text)).toEqual({ permalinks: [permalink] })
  })

  test("reads a single word as an ad code", () => {
    expect(parsePartnershipLookup(" AB12cd ")).toEqual({ adCodes: ["AB12cd"] })
  })

  test.each([
    "",
    "   ",
    "two words",
    "https://example.com/p/abc/",
    "https://www.instagram.com/shop/",
    "shop/p/abc",
  ])("refuses %j", (text) => {
    expect(parsePartnershipLookup(text)).toBeNull()
  })
})
