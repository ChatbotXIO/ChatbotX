import type { ContactInfoCaptureInfoType } from "@chatbotx.io/flow-config"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { adsAttributionHints } from "../src/ads-attribution/candidate"

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date("2026-12-20T10:00:00.000Z")
const daysBefore = (days: number) => new Date(NOW.getTime() - days * DAY_MS)

const hints = (
  lastIncomingMessageAt: Date | null,
  infoTypes: ContactInfoCaptureInfoType[] = [],
) =>
  adsAttributionHints({
    lastIncomingMessageAt,
    messageCreatedAt: NOW,
    infoTypes,
  })

describe("adsAttributionHints", () => {
  beforeEach(() => {
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })
  afterEach(() => {
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })

  test("a contact that never wrote may start a conversation", () => {
    expect(hints(null)).toEqual({ mayStartConversation: true })
  })

  test("a contact active a day ago is inside the conversation: no job", () => {
    expect(hints(daysBefore(1))).toEqual({})
  })

  test("exactly 7 days of silence still counts as a possible start", () => {
    expect(hints(daysBefore(7))).toEqual({ mayStartConversation: true })
  })

  test("a message just under 7 days after the last one is inside the conversation", () => {
    expect(hints(new Date(daysBefore(7).getTime() + 1))).toEqual({})
  })

  test("a phone number is reported even inside an active conversation", () => {
    expect(hints(daysBefore(1), ["phone"])).toEqual({
      hasPhone: true,
    })
  })

  test("reports both when the first message also holds a phone number", () => {
    expect(hints(null, ["phone"])).toEqual({
      mayStartConversation: true,
      hasPhone: true,
    })
  })

  test("an email alone is not a phone number", () => {
    expect(hints(daysBefore(1), ["email"])).toEqual({})
  })

  test("the kill switch off reports nothing", () => {
    process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"

    expect(hints(null, ["phone"])).toEqual({})
  })
})
