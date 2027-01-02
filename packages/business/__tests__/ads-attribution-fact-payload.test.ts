import type { WinningAdTouch } from "@chatbotx.io/database/repositories"
import type { AdvertisingAttributionFactModel } from "@chatbotx.io/database/types"
import { describe, expect, test } from "vitest"
import {
  buildFactPayload,
  retractedPayload,
} from "../src/ads-attribution/fact-payload"

// A phone counted `perAdClick` is keyed by its contact and referral event. The
// creatives page adds those counts over the ads of a creative, which is right
// only while one referral event names one ad: `touchColumns` takes the ad and
// the event from the same touch, and nothing else writes them.

const identity = {
  workspaceId: "1",
  outcomeType: "conversationStarted",
  outcomeKey: "k1",
  outcomeOccurredAt: new Date("2026-06-01T00:00:00Z"),
} as const
const contactInbox = {
  contactId: "c1",
  id: "ci1",
  inboxId: "i1",
  channel: "messenger",
} as const

const touch = (overrides: Partial<WinningAdTouch> = {}): WinningAdTouch => ({
  id: "event-1",
  contactInboxId: "ci1",
  channel: "messenger",
  provider: "meta",
  occurredAt: new Date("2026-05-31T00:00:00Z"),
  adId: "ad-1",
  campaignId: "camp-1",
  adGroupId: null,
  ...overrides,
})

const build = (winning: WinningAdTouch | null) =>
  buildFactPayload({
    identity: identity as never,
    contactInbox: contactInbox as never,
    touch: winning,
  })

describe("the fact's ad and referral event", () => {
  test("an attributed fact takes its ad and its referral event from the same touch", () => {
    const payload = build(touch({ id: "event-7", adId: "ad-7" }))

    expect(payload).toMatchObject({
      state: "attributed",
      network: "meta",
      adKey: "ad-7",
      referralEventId: "event-7",
      touchAt: new Date("2026-05-31T00:00:00Z"),
    })
  })

  test("two touches on two ads give two facts that share neither ad nor event", () => {
    const first = build(touch({ id: "event-1", adId: "ad-1" }))
    const second = build(touch({ id: "event-2", adId: "ad-2" }))

    expect(first.adKey).not.toBe(second.adKey)
    expect(first.referralEventId).not.toBe(second.referralEventId)
  })

  test("a Google touch names its ad by group and ad, and still carries its own event", () => {
    const payload = build(
      touch({ id: "event-g", provider: "google", adId: "a9", adGroupId: "g3" }),
    )

    expect(payload).toMatchObject({
      adKey: "g3~a9",
      referralEventId: "event-g",
    })
  })

  test("an organic fact has neither an ad nor a referral event", () => {
    expect(build(null)).toMatchObject({
      state: "organic",
      network: null,
      adKey: null,
      campaignId: null,
      referralEventId: null,
      touchAt: null,
    })
  })

  test("retracting a fact keeps its ad and its referral event together, unchanged", () => {
    const stored = {
      ...build(touch({ id: "event-5", adId: "ad-5" })),
      id: "f1",
    } as unknown as AdvertisingAttributionFactModel

    expect(retractedPayload(stored)).toMatchObject({
      state: "retracted",
      adKey: "ad-5",
      referralEventId: "event-5",
    })
  })
})
