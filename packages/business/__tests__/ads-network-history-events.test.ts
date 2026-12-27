import { describe, expect, test, vi } from "vitest"

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import type { MetaAccountActivity } from "@chatbotx.io/integration-facebook-ads"
import type { GoogleAdsChangeEventRow } from "@chatbotx.io/integration-google-ads"
import {
  googleEventOf,
  googleInstantOf,
  googleKindsOf,
  googleLocalWindowOf,
  googleObjectOf,
  metaEventOf,
  metaKindOf,
  metaLevelOf,
} from "../src/ads-network-history/events"
import { pageEvents } from "../src/ads-network-history/paging"
import {
  type OwnChangeForHint,
  relatedChangeIdsOf,
} from "../src/ads-network-history/related"
import type { NetworkChange } from "../src/ads-network-history/schema"

const activity = (
  overrides: Partial<MetaAccountActivity> = {},
): MetaAccountActivity => ({
  eventTime: "2026-12-20T10:00:00+0000",
  eventType: "update_ad_set_run_status",
  objectId: "555",
  objectName: "Spring sale",
  objectType: "AD_SET",
  actorId: "9",
  actorName: "Linh Tran",
  applicationName: "Ads Manager",
  rawExtraData: "{}",
  ...overrides,
})

const googleRow = (
  overrides: Partial<GoogleAdsChangeEventRow> = {},
): GoogleAdsChangeEventRow => ({
  resourceName: "customers/1/changeEvents/1766224800000000~1~0",
  changeDateTime: "2026-12-20 17:00:00.123456",
  changeResourceType: "CAMPAIGN",
  changeResourceName: "customers/1/campaigns/777",
  resourceChangeOperation: "UPDATE",
  clientType: "GOOGLE_ADS_API",
  userEmail: "boss@example.com",
  changedFields: ["status"],
  campaign: "customers/1/campaigns/777",
  adGroup: null,
  ...overrides,
})

describe("Meta events", () => {
  test.each([
    ["update_campaign_run_status", "status"],
    ["update_ad_set_budget", "budget"],
    ["update_campaign_group_spend_cap", "budget"],
    ["update_ad_friendly_name", "name"],
    ["update_ad_set_duration", "schedule"],
    ["update_ad_set_bid_strategy", "bid"],
    ["update_ad_set_target_spec", "targeting"],
    ["create_ad_set", "created"],
    ["create_campaign_group_agency_fee", "billing"],
    ["ad_review_declined", "reviewDeclined"],
    ["create_audience", "audience"],
    ["ad_account_update_status", "account"],
    ["something_new_meta_adds", "other"],
  ])("%s is %s", (eventType, kind) => {
    expect(metaKindOf(eventType)).toBe(kind)
  })

  test("a missing event type is `other`, never a guess", () => {
    expect(metaKindOf(null)).toBe("other")
  })

  test("the level comes from object_type, else from the event's own name", () => {
    expect(metaLevelOf("CAMPAIGN", null)).toBe("campaign")
    expect(metaLevelOf("AD_SET", null)).toBe("adSet")
    expect(metaLevelOf("AD", null)).toBe("ad")
    expect(metaLevelOf("ACCOUNT", "ad_account_update_status")).toBeNull()
    expect(metaLevelOf(null, "update_ad_set_budget")).toBe("adSet")
  })

  test("an event keeps its key across calls and never carries extra_data", async () => {
    const first = await metaEventOf("act_1", activity())
    const again = await metaEventOf("act_1", activity())
    const other = await metaEventOf("act_1", activity({ rawExtraData: "{x}" }))
    expect(first?.event.eventKey).toBe(again?.event.eventKey)
    expect(first?.event.eventKey).not.toBe(other?.event.eventKey)
    expect(JSON.stringify(first)).not.toContain("{}")
    expect(first?.event.origin).toBe("unknown")
    expect(first?.event.vendorType).toBe("update_ad_set_run_status")
  })

  test("an unreadable time drops the event", async () => {
    expect(
      await metaEventOf("act_1", activity({ eventTime: "nope" })),
    ).toBeNull()
  })
})

describe("Google events", () => {
  test("a field mask in the JSON form (camelCase) is read; one event can carry several kinds", () => {
    expect(googleKindsOf("UPDATE", "CAMPAIGN", ["name", "status"])).toEqual([
      "status",
      "name",
    ])
    expect(
      googleKindsOf("UPDATE", "CAMPAIGN_BUDGET", ["amountMicros"]),
    ).toEqual(["budget"])
    expect(googleKindsOf("UPDATE", "CAMPAIGN", ["startDate"])).toEqual([
      "schedule",
    ])
    expect(googleKindsOf("CREATE", "AD_GROUP", [])).toEqual(["created"])
    expect(googleKindsOf("REMOVE", "AD_GROUP", [])).toEqual(["deleted"])
    expect(googleKindsOf("UPDATE", "AD_GROUP_CRITERION", [])).toEqual([
      "targeting",
    ])
    expect(googleKindsOf("UPDATE", "FEED", ["something"])).toEqual(["other"])
  })

  test("a budget change belongs to its campaign, an ad is adGroupId~adId", () => {
    expect(
      googleObjectOf({
        changeResourceName: "customers/1/campaignBudgets/5",
        campaign: "customers/1/campaigns/777",
        adGroup: null,
      }),
    ).toEqual({ level: "campaign", objectId: "777" })
    expect(
      googleObjectOf({
        changeResourceName: "customers/1/adGroupAds/20~30",
        campaign: "customers/1/campaigns/777",
        adGroup: "customers/1/adGroups/20",
      }),
    ).toEqual({ level: "ad", objectId: "20~30" })
    expect(
      googleObjectOf({
        changeResourceName: "customers/1/adGroupCriteria/20~99",
        campaign: "customers/1/campaigns/777",
        adGroup: "customers/1/adGroups/20",
      }),
    ).toEqual({ level: "adSet", objectId: "20" })
    expect(
      googleObjectOf({
        changeResourceName: "customers/1/ads/30",
        campaign: "customers/1/campaigns/777",
        adGroup: "customers/1/adGroups/20",
      }),
    ).toEqual({ level: "ad", objectId: "20~30" })
    expect(
      googleObjectOf({
        changeResourceName: "customers/1/ads/30",
        campaign: null,
        adGroup: null,
      }),
    ).toEqual({ level: null, objectId: null })
    expect(
      googleObjectOf({
        changeResourceName: null,
        campaign: null,
        adGroup: null,
      }),
    ).toEqual({ level: null, objectId: null })
  })

  test("the account's wall clock becomes the right instant, in and around a clock change", () => {
    expect(
      googleInstantOf(
        "2026-12-20 17:00:00.500000",
        "Asia/Ho_Chi_Minh",
      )?.toISOString(),
    ).toBe("2026-12-20T10:00:00.500Z")
    // New York, standard time (UTC-5) and daylight time (UTC-4).
    expect(
      googleInstantOf("2026-01-10 12:00:00", "America/New_York")?.toISOString(),
    ).toBe("2026-01-10T17:00:00.000Z")
    expect(
      googleInstantOf("2026-07-10 12:00:00", "America/New_York")?.toISOString(),
    ).toBe("2026-07-10T16:00:00.000Z")
    expect(googleInstantOf("garbage", "America/New_York")).toBeNull()
    expect(googleInstantOf("2026-07-10 12:00:00", "Not/AZone")).toBeNull()
  })

  test("the window is asked exactly, each end at its own offset, also across a clock change", () => {
    expect(
      googleLocalWindowOf(
        {
          from: new Date("2026-10-31T12:00:00Z"),
          to: new Date("2026-11-01T12:00:00Z"),
        },
        "America/New_York",
      ),
    ).toEqual({ from: "2026-10-31 08:00:00", to: "2026-11-01 07:00:00" })
    expect(
      googleLocalWindowOf(
        {
          from: new Date("2026-12-20T00:00:00Z"),
          to: new Date("2026-12-21T00:00:00Z"),
        },
        "Not/AZone",
      ),
    ).toBeNull()
  })

  test("a window inside the repeated hour, or inside one second, is still a window", () => {
    // New York falls back at 06:00Z on 2026-11-01: 05:45Z is 01:45 EDT and 06:15Z is 01:15 EST, so the local times cross.
    const crossed = googleLocalWindowOf(
      {
        from: new Date("2026-11-01T05:45:00Z"),
        to: new Date("2026-11-01T06:15:00Z"),
      },
      "America/New_York",
    )
    expect(crossed).toEqual({
      from: "2026-10-31 22:15:00",
      to: "2026-11-01 04:45:00",
    })
    expect(
      googleLocalWindowOf(
        {
          from: new Date("2026-12-20T10:00:00.100Z"),
          to: new Date("2026-12-20T10:00:00.900Z"),
        },
        "Asia/Ho_Chi_Minh",
      ),
    ).toEqual({ from: "2026-12-20 17:00:00", to: "2026-12-20 17:00:01" })
  })

  test("the event keeps Google's identity and says the tool, not a code", () => {
    const draft = googleEventOf("1", "Asia/Ho_Chi_Minh", googleRow())
    expect(draft?.event.eventKey).toBe("1766224800000000~1~0")
    expect(draft?.event.tool).toEqual({ kind: "api", name: null })
    expect(draft?.event.actor).toEqual({ name: "boss@example.com" })
    expect(draft?.event.vendorType).toBe("CAMPAIGN UPDATE")
    expect(draft?.mayBeOurs).toBe(true)
    expect(
      googleEventOf(
        "1",
        "Asia/Ho_Chi_Minh",
        googleRow({ clientType: "GOOGLE_ADS_WEB_CLIENT" }),
      )?.mayBeOurs,
    ).toBe(false)
  })
})

const event = (at: string, key: string): NetworkChange => ({
  eventKey: key,
  occurredAt: at,
  network: "meta",
  adAccountId: "act_1",
  level: "adSet",
  objectId: "555",
  objectName: null,
  kinds: ["status"],
  vendorType: null,
  tool: { kind: "other", name: null },
  actor: null,
  origin: "unknown",
  possibleRelatedChangeIds: [],
})

describe("pageEvents", () => {
  const at = (second: number) =>
    new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString()

  test("a page is cut only between whole seconds", () => {
    const events = [
      event(at(5), "a"),
      event(at(4), "b"),
      event(at(4), "c"),
      event(at(3), "d"),
    ]
    const result = pageEvents({
      events,
      floorMs: null,
      isFloorSaturated: false,
      limit: 2,
    })
    expect(result.page.map((item) => item.eventKey)).toEqual(["a", "b", "c"])
    expect(result.nextBeforeMs).toBe(Date.parse(at(4)))
    const before = result.nextBeforeMs ?? 0
    const next = pageEvents({
      events: events.filter((item) => Date.parse(item.occurredAt) < before),
      floorMs: null,
      isFloorSaturated: false,
      limit: 2,
    })
    expect(next.page.map((item) => item.eventKey)).toEqual(["d"])
    expect(next.nextBeforeMs).toBeNull()
  })

  test("a list cut at its bound holds back its oldest second and asks for it again", () => {
    const events = [event(at(9), "a"), event(at(8), "b"), event(at(7), "c")]
    const result = pageEvents({
      events,
      floorMs: Date.parse(at(7)),
      isFloorSaturated: false,
      limit: 10,
    })
    expect(result.page.map((item) => item.eventKey)).toEqual(["a", "b"])
    expect(result.nextBeforeMs).toBe(Date.parse(at(8)))
    expect(result.partial).toBe(false)
  })

  test("a second that alone fills the whole read is skipped and said to be partial", () => {
    const dense = ["a", "b", "c"].map((key) => event(at(7), key))
    const result = pageEvents({
      events: dense,
      floorMs: Date.parse(at(7)),
      isFloorSaturated: true,
      limit: 10,
    })
    expect(result.page).toEqual([])
    expect(result.partial).toBe(true)
    expect(result.nextBeforeMs).toBe(Date.parse(at(7)))
  })

  test("a filter that matched nothing of a cut read asks again from the floor's second, never skips it", () => {
    const result = pageEvents({
      events: [],
      floorMs: Date.parse(at(7)),
      isFloorSaturated: false,
      limit: 10,
    })
    expect(result).toEqual({
      page: [],
      nextBeforeMs: Date.parse(at(8)),
      partial: false,
    })
  })

  test("an empty list ends", () => {
    expect(
      pageEvents({
        events: [],
        floorMs: null,
        isFloorSaturated: false,
        limit: 5,
      }),
    ).toEqual({
      page: [],
      nextBeforeMs: null,
      partial: false,
    })
  })
})

const own = (overrides: Partial<OwnChangeForHint> = {}): OwnChangeForHint => ({
  id: "c1",
  createdAt: new Date("2026-12-20T10:00:00.000Z"),
  network: "meta",
  adAccountKey: "act_1",
  level: "adSet",
  objectKey: "555",
  field: "status",
  state: "applied",
  code: null,
  ...overrides,
})

describe("possibleRelatedChangeIds", () => {
  const at = event("2026-12-20T10:00:20.000Z", "e")

  test("a same-kind change to the same object a few seconds before is offered", () => {
    expect(relatedChangeIdsOf(at, [own()])).toEqual(["c1"])
  })

  test.each([
    ["another object", { objectKey: "556" }],
    ["another kind", { field: "name" }],
    ["rejected, nothing was sent", { state: "rejected" as const }],
    ["we sent nothing (already at target)", { code: "alreadyAtTarget" }],
    ["we cannot say it was our send", { code: "unattributed" }],
    ["made long before", { createdAt: new Date("2026-12-20T09:00:00.000Z") }],
    [
      "made after the event",
      { createdAt: new Date("2026-12-20T10:05:00.000Z") },
    ],
  ])("%s is not offered", (_label, overrides) => {
    expect(relatedChangeIdsOf(at, [own(overrides)])).toEqual([])
  })

  test("a same-id change of another ad account is never offered", () => {
    expect(relatedChangeIdsOf(at, [own({ adAccountKey: "act_2" })])).toEqual([])
    expect(
      relatedChangeIdsOf({ ...at, adAccountId: "act_1" }, [
        own({ adAccountKey: "1" }),
      ]),
    ).toEqual(["c1"])
  })

  test("a Google change made in the network's own screen is never offered", () => {
    const webClient: NetworkChange = {
      ...at,
      network: "google",
      tool: { kind: "web", name: null },
    }
    expect(relatedChangeIdsOf(webClient, [own({ network: "google" })])).toEqual(
      [],
    )
  })
})
