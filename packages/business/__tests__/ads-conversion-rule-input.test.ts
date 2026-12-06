import { describe, expect, test } from "vitest"
import { adsConversionEventTypeConfig } from "../src/ads-conversion/event-type-config"
import { supportedRuleTriggerTypes } from "../src/ads-conversion/rule-validation"
import {
  type AnyAdsConversionRuleTriggerType,
  adsConversionRuleResource,
  createAdsConversionRuleInput,
  updateAdsConversionRuleInput,
} from "../src/ads-conversion/schema"

const base = {
  workspaceId: "1",
  channel: "messenger",
  trigger: { type: "contactReplied", firstReplyOnly: false },
} as const

const allEventTypes = Object.keys(adsConversionEventTypeConfig)

describe("conversion rule event types", () => {
  test.each(allEventTypes)("create and update accept %s", (eventType) => {
    expect(
      createAdsConversionRuleInput.safeParse({ ...base, eventType }).success,
    ).toBe(true)
    expect(
      updateAdsConversionRuleInput.safeParse({
        id: "2",
        workspaceId: "1",
        eventType,
      }).success,
    ).toBe(true)
  })

  test("an unknown event type is rejected", () => {
    expect(
      createAdsConversionRuleInput.safeParse({ ...base, eventType: "refund" })
        .success,
    ).toBe(false)
  })

  test("a stored rule with an order event type is readable", () => {
    expect(
      adsConversionRuleResource.shape.eventType.safeParse("orderShipped")
        .success,
    ).toBe(true)
  })
})

describe("conversion rule triggers", () => {
  test.each([
    { type: "orderStatus", statuses: ["newOrder", "orderPaid"] },
    { type: "contactInfoProvided", fields: ["phone"] },
  ])("accepts $type", (trigger) => {
    expect(
      createAdsConversionRuleInput.safeParse({
        ...base,
        eventType: "lead",
        trigger,
      }).success,
    ).toBe(true)
  })

  test.each([
    { type: "orderStatus", statuses: [] },
    { type: "orderStatus", statuses: ["orderLost"] },
    { type: "contactInfoProvided", fields: [] },
    { type: "contactInfoProvided", fields: ["address"] },
  ])("rejects a malformed trigger %j", (trigger) => {
    expect(
      createAdsConversionRuleInput.safeParse({
        ...base,
        eventType: "lead",
        trigger,
      }).success,
    ).toBe(false)
  })

  // Compile-time: adding a trigger type to the schema fails this map until its
  // evaluator is named here; runtime: every trigger type has one and is
  // therefore a supported (creatable) rule trigger.
  const evaluatorByTrigger = {
    templateSent: "recordRuleOccurrences",
    tagApplied: "recordRuleOccurrences",
    keywordMatched: "recordRuleOccurrences",
    contactReplied: "recordRuleOccurrences",
    orderStatus: "recordOrderOccurrences",
    contactInfoProvided: "recordContactInfoOccurrences",
  } as const satisfies Record<AnyAdsConversionRuleTriggerType, string>

  test("every trigger type has an evaluator and is a supported rule trigger", () => {
    expect([...supportedRuleTriggerTypes].sort()).toEqual(
      Object.keys(evaluatorByTrigger).sort(),
    )
  })

  test("the evaluators the map names exist on the service", async () => {
    const { adsConversionService } = await import(
      "../src/ads-conversion/service"
    )
    for (const name of new Set(Object.values(evaluatorByTrigger))) {
      expect(adsConversionService).toHaveProperty(name)
    }
  })
})

describe("conversion rule value inputs", () => {
  test.each([
    { valueSource: "fixed", value: "19.99", currency: "usd" },
    { valueSource: "orderTotal", currency: "EUR" },
    { valueSource: "none" },
  ])("accepts %j", (value) => {
    expect(
      createAdsConversionRuleInput.safeParse({
        ...base,
        eventType: "purchase",
        ...value,
      }).success,
    ).toBe(true)
  })

  test.each([
    { value: "12,50" },
    { value: "-3" },
    { currency: "DOLLAR" },
    { valueSource: "everything" },
  ])("rejects %j", (value) => {
    expect(
      createAdsConversionRuleInput.safeParse({
        ...base,
        eventType: "purchase",
        ...value,
      }).success,
    ).toBe(false)
  })

  test("normalizes the currency to upper case", () => {
    const parsed = createAdsConversionRuleInput.parse({
      ...base,
      eventType: "purchase",
      valueSource: "fixed",
      value: "5",
      currency: "usd",
    })

    expect(parsed.currency).toBe("USD")
  })
})
