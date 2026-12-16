import { describe, expect, it } from "vitest"
import {
  adsConnectRequestContextSchemas,
  isAdsConnectSession,
} from "../request-context"

describe("adsConnectRequestContextSchemas", () => {
  it("binds facebook_ads to nothing and rejects extra keys", () => {
    const schema = adsConnectRequestContextSchemas.facebook_ads

    expect(schema.safeParse({}).success).toBe(true)
    expect(schema.safeParse({ integrationId: "1" }).success).toBe(false)
    expect(schema.safeParse(null).success).toBe(false)
  })

  it("binds messaging_ads to an ads-eligible channel and an integration id", () => {
    const schema = adsConnectRequestContextSchemas.messaging_ads

    expect(
      schema.safeParse({ channel: "whatsapp", integrationId: "42" }).success,
    ).toBe(true)
    expect(
      schema.safeParse({ channel: "tiktok", integrationId: "42" }).success,
    ).toBe(false)
    expect(schema.safeParse({ channel: "whatsapp" }).success).toBe(false)
    expect(
      schema.safeParse({
        channel: "whatsapp",
        integrationId: "42",
        extra: true,
      }).success,
    ).toBe(false)
    expect(schema.safeParse(null).success).toBe(false)
  })

  it("recognises only sessions of the Ads purposes", () => {
    const sessionOf = (purpose: string) => ({ purpose }) as never

    expect(isAdsConnectSession(sessionOf("facebook_ads"))).toBe(true)
    expect(isAdsConnectSession(sessionOf("messaging_ads"))).toBe(true)
    expect(isAdsConnectSession(sessionOf("connect"))).toBe(false)
    expect(isAdsConnectSession(sessionOf("lead_ads"))).toBe(false)
  })
})
