import { describe, expect, test } from "vitest"
import {
  alreadySentOf,
  metaOrderOccurrence,
  orderOccurrenceFor,
} from "../src/conversions/order-occurrence"

const base = {
  dedup: "oncePerOrder",
  metaResourceId: "page-1",
  source: "manual",
  eventName: "Purchase",
  storeOrderId: "500",
} as const

describe("the ledger target of an event", () => {
  test("oncePerOrder takes the ledger, keyed by the Meta resource and the internal event", () => {
    expect(metaOrderOccurrence(base)).toEqual({
      metaResourceId: "page-1",
      eventType: "purchase",
      source: "manual",
    })
  })

  test("perSource never takes it", () => {
    expect(metaOrderOccurrence({ ...base, dedup: "perSource" })).toBeUndefined()
    expect(
      orderOccurrenceFor({
        dedup: "perSource",
        metaResourceId: "page-1",
        source: "autoSend",
      }),
    ).toBeUndefined()
  })

  test.each([
    ["an event that names no order", { storeOrderId: null }],
    ["a custom event name", { eventName: "Redeemed" }],
    ["a test event", { source: "manualTest" as const }],
  ])("%s takes no ledger", (_name, override) => {
    expect(metaOrderOccurrence({ ...base, ...override })).toBeUndefined()
  })

  test("a chat Lead and an in-store Lead are the same internal event", () => {
    const chat = metaOrderOccurrence({ ...base, eventName: "LeadSubmitted" })
    const store = metaOrderOccurrence({ ...base, eventName: "Lead" })

    expect(chat?.eventType).toBe("lead")
    expect(store?.eventType).toBe(chat?.eventType)
  })

  test.each([
    ["flowStep", "flow"],
    ["triggerAction", "trigger"],
    ["manual", "manual"],
    ["import", "import"],
    ["offline", "offline"],
  ] as const)("a %s row is held as %s", (source, held) => {
    expect(metaOrderOccurrence({ ...base, source })?.source).toBe(held)
  })
})

describe("who holds the occurrence", () => {
  test("names the sender and the public id of the holding row in its store", () => {
    expect(
      alreadySentOf({
        source: "manual",
        originStore: "metaCapi",
        originId: "7",
      }),
    ).toEqual({ by: "manual", eventId: "mc_7" })
    expect(
      alreadySentOf({
        source: "autoSend",
        originStore: "adsConversion",
        originId: "8",
      }),
    ).toEqual({ by: "autoSend", eventId: "ac_8" })
  })
})
