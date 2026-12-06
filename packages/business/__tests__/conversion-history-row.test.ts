import {
  conversionSources,
  conversionStatuses,
} from "@chatbotx.io/database/partials"
import {
  adsConversionCapiStatusValues,
  adsConversionEventSourceValues,
  adsConversionEventTypeValues,
  metaCapiEventSourceValues,
  metaCapiStatusValues,
} from "@chatbotx.io/database/schema"
import type {
  AdsConversionEventModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import { describe, expect, test } from "vitest"
import { adsConversionEventTypeConfig } from "../src/ads-conversion/event-type-config"
import {
  metaDestinationKey,
  parseGoogleAdsDestinationKey,
  parseMetaDestinationKey,
} from "../src/conversions/destination-key"
import { metaCapiConversionStatus } from "../src/conversions/failure"
import {
  adsConversionConversionSource,
  adsConversionConversionStatus,
  conversionEventOfMetaName,
  metaCapiConversionSource,
  metaCapiEventPublicId,
  metaEventNamesOfConversionEvent,
  parseConversionEventId,
  toAdsConversionHistoryRow,
  toMetaCapiHistoryRow,
} from "../src/conversions/history-row"

const RECORDED_AT = new Date("2026-12-03T10:00:00.000Z")
const OCCURRED_AT = new Date("2026-12-02T23:30:00.000Z")

const metaEvent = (
  overrides: Partial<MetaCapiEventModel> = {},
): MetaCapiEventModel =>
  ({
    id: "77",
    workspaceId: "5",
    channel: "messenger",
    integrationId: "9",
    contactInboxId: "31",
    eventName: "Purchase",
    currency: "USD",
    value: "12.50",
    orderId: "A-1",
    importId: null,
    createdById: "4",
    resendOfEventId: null,
    source: "flowStep",
    occurredAt: OCCURRED_AT,
    capiStatus: "sent",
    capiSentAt: new Date("2026-12-03T09:59:00.000Z"),
    capiError: null,
    attempt: 2,
    ...overrides,
  }) as MetaCapiEventModel

const adsEvent = (
  overrides: Partial<AdsConversionEventModel> = {},
): AdsConversionEventModel =>
  ({
    id: "88",
    workspaceId: "5",
    channel: "instagram",
    integrationWhatsappId: null,
    integrationMessengerId: null,
    integrationInstagramId: "12",
    source: "rule",
    eventType: "orderShipped",
    adId: "ad-1",
    contactInboxId: "31",
    referralEventId: "6",
    currency: null,
    value: null,
    orderId: null,
    contents: null,
    occurredAt: OCCURRED_AT,
    capiStatus: "failed",
    capiSentAt: null,
    ...overrides,
  }) as AdsConversionEventModel

const links = { inboxId: "21", contactId: "40" }

describe("raw store values map to normalized values", () => {
  test.each(metaCapiEventSourceValues)("MetaCapiEvent source %s", (source) => {
    expect(conversionSources.options).toContain(
      metaCapiConversionSource[source],
    )
  })

  test.each(metaCapiStatusValues)("MetaCapiEvent status %s", (status) => {
    expect(conversionStatuses.options).toContain(
      metaCapiConversionStatus[status],
    )
  })

  test.each(
    adsConversionEventSourceValues,
  )("AdsConversionEvent source %s", (source) => {
    expect(conversionSources.options).toContain(
      adsConversionConversionSource[source],
    )
  })

  test.each(
    adsConversionCapiStatusValues,
  )("AdsConversionEvent status %s", (status) => {
    expect(conversionStatuses.options).toContain(
      adsConversionConversionStatus[status],
    )
  })

  test("only live statuses are queued; terminal ones are not", () => {
    const queued = Object.entries(metaCapiConversionStatus)
      .filter(([, status]) => status === "queued")
      .map(([raw]) => raw)

    expect(queued.sort()).toEqual(["pending", "sending"])
  })
})

describe("toMetaCapiHistoryRow", () => {
  test("maps a sent flow event", () => {
    const row = toMetaCapiHistoryRow(metaEvent(), links, RECORDED_AT)

    expect(row).toMatchObject({
      id: "mc_77",
      originStore: "metaCapi",
      originId: "77",
      platform: "meta",
      destinationKey: "meta:messenger:21",
      event: "purchase",
      providerEventName: "Purchase",
      source: "flow",
      rawSource: "flowStep",
      status: "sent",
      statusReason: null,
      contactId: "40",
      matchedAs: "chat",
      externalOrderId: "A-1",
      attempts: 2,
      recordedAt: RECORDED_AT,
      isTest: false,
    })
  })

  test("keeps the raw skipped status as the reason", () => {
    const row = toMetaCapiHistoryRow(
      metaEvent({ capiStatus: "skipped_no_identity" }),
      links,
      RECORDED_AT,
    )

    expect(row).toMatchObject({
      status: "skipped",
      statusReason: "skipped_no_identity",
    })
  })

  test("keeps an event name outside the internal events and bounds the error code", () => {
    const row = toMetaCapiHistoryRow(
      metaEvent({
        eventName: "CompleteRegistration",
        capiStatus: "failed",
        capiError: "x".repeat(500),
      }),
      links,
      RECORDED_AT,
    )

    expect(row.event).toBe("CompleteRegistration")
    expect(row.errorCode).toHaveLength(200)
  })

  test("marks an offline event as in-store and a test send as a test", () => {
    const offline = toMetaCapiHistoryRow(
      metaEvent({ source: "offline", contactInboxId: null }),
      { inboxId: "21", contactId: null },
      RECORDED_AT,
    )
    const test = toMetaCapiHistoryRow(
      metaEvent({ source: "manualTest" }),
      links,
      RECORDED_AT,
    )

    expect(offline).toMatchObject({ matchedAs: "inStore", source: "offline" })
    expect(test).toMatchObject({ isTest: true, source: "manual" })
  })

  test("links a resend to the original history id", () => {
    const row = toMetaCapiHistoryRow(
      metaEvent({ resendOfEventId: "70" }),
      links,
      RECORDED_AT,
    )

    expect(row.resendOfId).toBe("mc_70")
  })
})

describe("toAdsConversionHistoryRow", () => {
  test("maps a failed Auto send event with its ad", () => {
    const row = toAdsConversionHistoryRow(adsEvent(), links, RECORDED_AT)

    expect(row).toMatchObject({
      id: "ac_88",
      originStore: "adsConversion",
      destinationKey: "meta:instagram:21",
      event: "orderShipped",
      providerEventName: "OrderShipped",
      source: "autoSend",
      rawSource: "rule",
      status: "failed",
      adId: "ad-1",
      referralId: "6",
      attempts: 0,
    })
  })

  test.each(
    adsConversionEventTypeValues,
  )("the Meta event name of %s comes from the config map", (eventType) => {
    const row = toAdsConversionHistoryRow(
      adsEvent({ eventType }),
      links,
      RECORDED_AT,
    )

    expect(row.providerEventName).toBe(
      adsConversionEventTypeConfig[eventType].metaEventName,
    )
  })

  test("a WhatsApp event without a contact inbox has no match", () => {
    const row = toAdsConversionHistoryRow(
      adsEvent({
        channel: "whatsapp",
        integrationWhatsappId: "3",
        integrationInstagramId: null,
        contactInboxId: null,
        source: "automatic",
      }),
      { inboxId: "8", contactId: null },
      RECORDED_AT,
    )

    expect(row).toMatchObject({
      destinationKey: "meta:whatsapp:8",
      matchedAs: null,
      source: "platformAutomatic",
    })
  })

  test("rejects a row whose channel cannot carry an event", () => {
    expect(() =>
      toAdsConversionHistoryRow(
        adsEvent({ channel: "facebook" }),
        links,
        RECORDED_AT,
      ),
    ).toThrow()
  })
})

describe("metaDestinationKey", () => {
  test("names the inbox, or the integration when it is gone", () => {
    expect(
      metaDestinationKey({
        channel: "messenger",
        inboxId: "21",
        integrationId: "9",
      }),
    ).toBe("meta:messenger:21")
    expect(
      metaDestinationKey({
        channel: "messenger",
        inboxId: null,
        integrationId: "9",
      }),
    ).toBe("meta:messenger:integration:9")
  })
})

describe("toMetaCapiHistoryRow importRow", () => {
  test("copies the import file row, so the history keeps it after the working row is pruned", () => {
    const imported = toMetaCapiHistoryRow(
      metaEvent({ source: "import", importId: "12", importRow: 4 }),
      links,
      RECORDED_AT,
    )
    const other = toMetaCapiHistoryRow(metaEvent(), links, RECORDED_AT)

    expect(imported).toMatchObject({ importId: "12", importRow: 4 })
    expect(other.importRow ?? null).toBeNull()
  })
})

describe("toMetaCapiHistoryRow products", () => {
  const links = { inboxId: "21", contactId: "8" }

  test("carries the event's order lines as the history row's products", () => {
    const contents = [
      { id: "p1", quantity: 2, itemPrice: 10.5 },
      { id: "Gift card", quantity: 1, itemPrice: 50 },
    ]

    expect(
      toMetaCapiHistoryRow(metaEvent({ contents }), links, RECORDED_AT)
        .products,
    ).toEqual(contents)
    expect(
      toMetaCapiHistoryRow(metaEvent({ contents: null }), links, RECORDED_AT)
        .products,
    ).toBeNull()
  })
})

describe("parseMetaDestinationKey", () => {
  test("reads back what metaDestinationKey writes, in both shapes", () => {
    expect(parseMetaDestinationKey("meta:whatsapp:21")).toEqual({
      channel: "whatsapp",
      ref: { inboxId: "21" },
    })
    expect(parseMetaDestinationKey("meta:instagram:integration:9")).toEqual({
      channel: "instagram",
      ref: { integrationId: "9" },
    })
  })

  test.each([
    "",
    "meta:messenger:",
    "meta:telegram:21",
    "googleAds:21",
    "meta:messenger:21:extra",
    "meta:messenger:abc",
    "meta:messenger:integration:",
    // One past the largest bigint id: it names nothing and would fail the SQL cast.
    "meta:messenger:9223372036854775808",
    "meta:messenger:integration:9223372036854775808",
    "meta:messenger:999999999999999999999999",
  ])("%j is not a destination key", (key) => {
    expect(parseMetaDestinationKey(key)).toBeNull()
  })

  test("the largest bigint id is still a destination", () => {
    expect(
      parseMetaDestinationKey("meta:messenger:9223372036854775807"),
    ).toEqual({ channel: "messenger", ref: { inboxId: "9223372036854775807" } })
  })
})

describe("parseGoogleAdsDestinationKey", () => {
  test("reads an account id and the disconnected key", () => {
    expect(parseGoogleAdsDestinationKey("googleAds:41")).toEqual({
      integrationGoogleAdsId: "41",
    })
    expect(parseGoogleAdsDestinationKey("googleAds:disconnected")).toEqual({
      integrationGoogleAdsId: null,
    })
  })

  test.each([
    "googleAds:9223372036854775808",
    "googleAds:999999999999999999999999",
    "googleAds:abc",
    "meta:messenger:1",
  ])("%j is not a Google destination key", (key) => {
    expect(parseGoogleAdsDestinationKey(key)).toBeUndefined()
  })
})

describe("parseConversionEventId", () => {
  test("mc_ ids and legacy numeric ids are Meta CAPI rows and round-trip", () => {
    expect(parseConversionEventId(metaCapiEventPublicId("123"))).toEqual({
      store: "metaCapi",
      id: "123",
    })
    expect(parseConversionEventId("123")).toEqual({
      store: "metaCapi",
      id: "123",
    })
  })

  test("ac_ and ga_ ids belong to other stores", () => {
    expect(parseConversionEventId("ac_5")).toEqual({ store: "other" })
    expect(parseConversionEventId("ga_5")).toEqual({ store: "other" })
  })

  test.each([
    "mc_",
    "mc_x",
    "ac_x",
    "zz_1",
    "",
    "1.5",
  ])("%j is malformed", (id) => {
    expect(parseConversionEventId(id)).toBeNull()
  })

  test("the largest bigint is a row id; anything past it is malformed, never a database error", () => {
    const max = "9223372036854775807"
    const past = "9223372036854775808"
    const wide = "99999999999999999999"

    expect(parseConversionEventId(max)).toEqual({ store: "metaCapi", id: max })
    expect(parseConversionEventId(`mc_${max}`)).toEqual({
      store: "metaCapi",
      id: max,
    })
    expect(parseConversionEventId(`ac_${max}`)).toEqual({ store: "other" })
    for (const id of [past, wide]) {
      expect(parseConversionEventId(id)).toBeNull()
      expect(parseConversionEventId(`mc_${id}`)).toBeNull()
      expect(parseConversionEventId(`ac_${id}`)).toBeNull()
      expect(parseConversionEventId(`ga_${id}`)).toBeNull()
    }
  })
})

describe("test sends are marked so ChatbotX excludes them from its statistics", () => {
  test("a test send (manualTest) is a test", () => {
    expect(
      toMetaCapiHistoryRow(
        metaEvent({ source: "manualTest" }),
        links,
        RECORDED_AT,
      ).isTest,
    ).toBe(true)
  })

  test("a send that carried a test code is a test whatever its source", () => {
    const row = (carriedTestCode: boolean | undefined) =>
      toMetaCapiHistoryRow(metaEvent(), links, RECORDED_AT, { carriedTestCode })
    expect(row(true).isTest).toBe(true)
    expect(row(false).isTest).toBe(false)
    expect(row(undefined).isTest).toBe(false)
  })
})

describe("both catalogs normalize to the same event", () => {
  test.each([
    ["LeadSubmitted", "lead"],
    ["Lead", "lead"],
    ["Purchase", "purchase"],
    ["OrderShipped", "orderShipped"],
    ["AddToCart", "AddToCart"],
  ])("%s is %s", (metaName, event) => {
    expect(conversionEventOfMetaName(metaName)).toBe(event)
    expect(
      toMetaCapiHistoryRow(
        metaEvent({ eventName: metaName as never }),
        links,
        RECORDED_AT,
      ).event,
    ).toBe(event)
  })

  test("a normalized event is stored under every Meta name of its catalogs", () => {
    expect(metaEventNamesOfConversionEvent("lead").sort()).toEqual([
      "Lead",
      "LeadSubmitted",
    ])
    expect(metaEventNamesOfConversionEvent("purchase")).toEqual(["Purchase"])
    expect(metaEventNamesOfConversionEvent("AddToCart")).toEqual(["AddToCart"])
  })
})

describe("the ids that make an event findable", () => {
  const links = { inboxId: "5", contactId: null }

  test("a Meta event that reports a ChatbotX order carries that order's id, apart from the id Meta receives", () => {
    const row = toMetaCapiHistoryRow(
      metaEvent({ storeOrderId: "901", orderId: "1042" }),
      links,
      RECORDED_AT,
    )

    expect(row).toMatchObject({ orderId: "901", externalOrderId: "1042" })
  })

  test("an event that reports no order has no order id", () => {
    expect(
      toMetaCapiHistoryRow(
        metaEvent({ storeOrderId: null }),
        links,
        RECORDED_AT,
      ).orderId,
    ).toBeNull()
  })

  test("an in-store event for an existing contact keeps its contact link; a chat event's contact is its inbox's", () => {
    const inStore = metaEvent({
      source: "offline",
      contactInboxId: null,
      contactId: "7",
    })

    expect(toMetaCapiHistoryRow(inStore, links, RECORDED_AT).contactId).toBe(
      "7",
    )
    expect(
      toMetaCapiHistoryRow(
        metaEvent({ contactId: "7" }),
        { inboxId: "5", contactId: "8" },
        RECORDED_AT,
      ).contactId,
    ).toBe("8")
  })

  test("an Auto send event carries its order id", () => {
    expect(
      toAdsConversionHistoryRow(
        adsEvent({ storeOrderId: "901" }),
        links,
        RECORDED_AT,
      ).orderId,
    ).toBe("901")
  })

  test.each([
    ["rule-12-inbox-3-2026-12-02", "12"],
    ["rule:12:order:901:occurrence:a:event:purchase", "12"],
  ])("a rule event's id %s names rule %s", (sourceEventId, ruleId) => {
    expect(
      toAdsConversionHistoryRow(
        adsEvent({ source: "rule", sourceEventId }),
        links,
        RECORDED_AT,
      ).ruleId,
    ).toBe(ruleId)
  })

  test("an event that is no rule's has no rule", () => {
    expect(
      toAdsConversionHistoryRow(
        adsEvent({ source: "trigger", sourceEventId: "rule-12-inbox-3-x" }),
        links,
        RECORDED_AT,
      ).ruleId,
    ).toBeNull()
  })
})
