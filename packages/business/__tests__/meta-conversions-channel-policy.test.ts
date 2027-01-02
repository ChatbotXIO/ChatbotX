import { AD_CLICK_ID_CHANNELS } from "@chatbotx.io/database/partials"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { describe, expect, test } from "vitest"
import {
  capiDatasetResourceType,
  capiEventDedupsPerUtcDay,
  capiEventRequiresCtwaClid,
  isCapiDisconnected,
  isMessagingIdUsable,
} from "../src/meta-conversions/channel-policy"

describe("CAPI channel identity policy", () => {
  test.each([
    ["whatsapp", "business_messaging", true],
    ["whatsapp", "email", false],
    ["messenger", "business_messaging", false],
    ["instagram", "business_messaging", false],
  ] as const)("%s + %s requires ctwa_clid: %s", (channel, actionSource, expected) => {
    expect(capiEventRequiresCtwaClid(channel, actionSource)).toBe(expected)
    expect(capiEventDedupsPerUtcDay(channel, actionSource)).toBe(expected)
  })
})

describe("capiDatasetResourceType", () => {
  test.each([
    ["messenger", "page"],
    ["instagram", "igUser"],
    ["whatsapp", "waba"],
  ] as const)("%s datasets hang off a %s", (channel, expected) => {
    expect(capiDatasetResourceType(channel)).toBe(expected)
  })
})

describe("isCapiDisconnected", () => {
  test("is true only while a user-intent disconnect timestamp is set", () => {
    expect(isCapiDisconnected({ capiDisconnectedAt: new Date() })).toBe(true)
    expect(isCapiDisconnected({ capiDisconnectedAt: null })).toBe(false)
  })

  test("treats an integration without the column as connected", () => {
    expect(isCapiDisconnected({})).toBe(false)
  })
})

describe("isMessagingIdUsable", () => {
  test.each([
    ["messenger", "8491234567890123", true],
    ["instagram", "17841400000000000", true],
    ["messenger", "wh-live-ui-holiday-001", false],
    ["instagram", "wh-live-ui-holiday-001", false],
    ["messenger", "123abc", false],
    ["whatsapp", "ARAkLkA8rmlFeiCktEJQ-QTw", true],
  ] as const)("%s id %s is usable: %s", (channel, id, expected) => {
    expect(isMessagingIdUsable(channel, id)).toBe(expected)
  })
})

describe("ad-caused reads", () => {
  test("the database's click-id channels are the ones requiring ctwa_clid", () => {
    expect([...AD_CLICK_ID_CHANNELS]).toEqual(
      metaCapiChannelSchema.options.filter((channel) =>
        capiEventRequiresCtwaClid(channel, "business_messaging"),
      ),
    )
  })
})
