import { adsConversionEventTypeValues } from "@chatbotx.io/database/schema"
import { describe, expect, test } from "vitest"
import {
  eventRequiresValue,
  resolveImportEventName,
  resolveMetaEventName,
} from "../src/meta-conversions/event-names"

describe("resolveMetaEventName", () => {
  test("lead is LeadSubmitted for a chat customer and Lead for an in-store one", () => {
    expect(
      resolveMetaEventName({
        event: "lead",
        actionSource: "business_messaging",
      }),
    ).toEqual({ ok: true, eventName: "LeadSubmitted" })
    expect(
      resolveMetaEventName({ event: "lead", actionSource: "physical_store" }),
    ).toEqual({ ok: true, eventName: "Lead" })
  })

  test("purchase is Purchase in both catalogs", () => {
    for (const actionSource of [
      "business_messaging",
      "physical_store",
    ] as const) {
      expect(resolveMetaEventName({ event: "purchase", actionSource })).toEqual(
        {
          ok: true,
          eventName: "Purchase",
        },
      )
    }
  })

  test.each(
    adsConversionEventTypeValues.filter((event) => event.startsWith("order")),
  )("%s is a chat event: refused for an in-store customer", (event) => {
    const chat = resolveMetaEventName({
      event,
      actionSource: "business_messaging",
    })
    const inStore = resolveMetaEventName({
      event,
      actionSource: "physical_store",
    })
    expect(chat.ok).toBe(true)
    expect(inStore).toMatchObject({
      ok: false,
      error: { code: "eventNotAvailable" },
    })
  })

  test("custom is in-store only and needs a name that is not reserved by the chat catalog", () => {
    expect(
      resolveMetaEventName({
        event: "custom",
        customName: "Loyalty card",
        actionSource: "physical_store",
      }),
    ).toEqual({ ok: true, eventName: "Loyalty card" })
    expect(
      resolveMetaEventName({
        event: "custom",
        customName: "Loyalty card",
        actionSource: "business_messaging",
      }),
    ).toMatchObject({ ok: false, error: { code: "eventNotAvailable" } })
    expect(
      resolveMetaEventName({ event: "custom", actionSource: "physical_store" }),
    ).toMatchObject({ ok: false, error: { code: "customNameRequired" } })
    expect(
      resolveMetaEventName({
        event: "custom",
        customName: "OrderShipped",
        actionSource: "physical_store",
      }),
    ).toMatchObject({ ok: false, error: { code: "eventNotAvailable" } })
    // A standard Pixel name is fine as a custom name.
    expect(
      resolveMetaEventName({
        event: "custom",
        customName: "Lead",
        actionSource: "physical_store",
      }),
    ).toEqual({ ok: true, eventName: "Lead" })
  })
})

describe("eventRequiresValue", () => {
  test("only Purchase needs a value and a currency", () => {
    expect(eventRequiresValue("Purchase")).toBe(true)
    expect(eventRequiresValue("Lead")).toBe(false)
    expect(eventRequiresValue("OrderShipped")).toBe(false)
  })
})

describe("resolveImportEventName", () => {
  test.each([
    ["Purchase", "business_messaging", "Purchase"],
    ["order shipped", "business_messaging", "OrderShipped"],
    ["LeadSubmitted", "business_messaging", "LeadSubmitted"],
    ["LEAD", "physical_store", "Lead"],
    ["Add To Cart", "physical_store", "AddToCart"],
  ] as const)("reads %j for %s as %s", (rawName, actionSource, eventName) => {
    expect(resolveImportEventName({ rawName, actionSource })).toEqual({
      ok: true,
      eventName,
    })
  })

  test("a free name is an in-store event only", () => {
    expect(
      resolveImportEventName({
        rawName: "Loyalty Signup",
        actionSource: "physical_store",
      }),
    ).toEqual({ ok: true, eventName: "Loyalty Signup" })
    expect(
      resolveImportEventName({
        rawName: "Loyalty Signup",
        actionSource: "business_messaging",
      }),
    ).toMatchObject({ ok: false, error: { code: "eventNotAvailable" } })
  })

  test("an order-status event is refused for an in-store customer", () => {
    expect(
      resolveImportEventName({
        rawName: "orderShipped",
        actionSource: "physical_store",
      }),
    ).toMatchObject({ ok: false, error: { code: "eventNotAvailable" } })
  })
})
