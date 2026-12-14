import { resolveTiktokAdReferral } from "@chatbotx.io/utils/referral"
import { describe, expect, test } from "vitest"
import { selectTiktokAdBadge } from "@/features/conversations/utils/ad-badge"
import {
  selectConversationTiktokAd,
  tiktokPlayerUrl,
} from "@/features/messages/components/tiktok-ad-card"

const tiktokAd = {
  adId: "1790000000000001",
  adTitle: "Summer sale",
  sourceUrl: "https://www.tiktok.com/player/v1/7300000000000000001",
}

describe("resolveTiktokAdReferral", () => {
  test("keeps only the ad of a TikTok ad click", () => {
    expect(
      resolveTiktokAdReferral({
        source: "TIKTOK_ADS",
        adId: tiktokAd.adId,
        adTitle: tiktokAd.adTitle,
        sourceUrl: tiktokAd.sourceUrl,
      }),
    ).toEqual(tiktokAd)
  })

  test("a Meta ad, a TikTok.me link or no referral is not a TikTok ad", () => {
    expect(resolveTiktokAdReferral({ source: "ADS", adId: "1" })).toBeNull()
    expect(
      resolveTiktokAdReferral({ source: "TIKTOK_SHORTLINK", adId: null }),
    ).toBeNull()
    expect(resolveTiktokAdReferral({ source: "TIKTOK_ADS" })).toBeNull()
    expect(resolveTiktokAdReferral(null)).toBeNull()
  })
})

describe("selectTiktokAdBadge", () => {
  test("shows the badge with the first non-empty ad name", () => {
    expect(
      selectTiktokAdBadge([
        { tiktokAdReferral: null },
        { tiktokAdReferral: { adTitle: null } },
        { tiktokAdReferral: { adTitle: "Summer sale" } },
      ]),
    ).toEqual({ adTitle: "Summer sale" })
  })

  test("hidden without a TikTok ad, including an older payload without the field", () => {
    expect(selectTiktokAdBadge([{ tiktokAdReferral: null }, {}])).toBeNull()
    expect(selectTiktokAdBadge(undefined)).toBeNull()
  })
})

describe("TikTok ad card", () => {
  test("picks the first inbox that came from a TikTok ad", () => {
    expect(
      selectConversationTiktokAd([
        { tiktokAdReferral: null },
        { tiktokAdReferral: tiktokAd },
      ]),
    ).toEqual(tiktokAd)
    expect(selectConversationTiktokAd([])).toBeNull()
  })

  test("embeds only an https page on tiktok.com", () => {
    expect(tiktokPlayerUrl(tiktokAd.sourceUrl)).toBe(tiktokAd.sourceUrl)
    expect(tiktokPlayerUrl("https://tiktok.com/player/v1/1")).toBe(
      "https://tiktok.com/player/v1/1",
    )
    expect(tiktokPlayerUrl("http://www.tiktok.com/player/v1/1")).toBeNull()
    expect(tiktokPlayerUrl("https://eviltiktok.com/x")).toBeNull()
    expect(tiktokPlayerUrl("https://tiktok.com.evil.io/x")).toBeNull()
    expect(tiktokPlayerUrl("javascript:alert(1)")).toBeNull()
    expect(tiktokPlayerUrl("not a url")).toBeNull()
    expect(tiktokPlayerUrl(null)).toBeNull()
  })
})
