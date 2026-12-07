import { adsConversionEventTypeValues } from "@chatbotx.io/database/schema"
import { describe, expect, test } from "vitest"
import {
  adsConversionEventTypeConfig,
  defaultEventTypeByOrderStatus,
} from "../src/ads-conversion/event-type-config"
import {
  findRuleValueIssue,
  type RuleValueInput,
} from "../src/ads-conversion/rule-value"

const rule = (overrides: Partial<RuleValueInput>): RuleValueInput => ({
  eventType: "orderShipped",
  triggerType: "orderStatus",
  valueSource: "none",
  value: null,
  currency: null,
  ...overrides,
})

describe("adsConversionEventTypeConfig", () => {
  test("has an entry per event type with a distinct Meta event name", () => {
    expect(Object.keys(adsConversionEventTypeConfig).sort()).toEqual(
      [...adsConversionEventTypeValues].sort(),
    )
    const names = Object.values(adsConversionEventTypeConfig).map(
      (config) => config.metaEventName,
    )
    expect(new Set(names).size).toBe(names.length)
  })

  test("an event that requires a value never allows the none source", () => {
    for (const config of Object.values(adsConversionEventTypeConfig)) {
      if (config.requiresValue) {
        expect(config.allowedValueSources).not.toContain("none")
      }
    }
  })
})

describe("defaultEventTypeByOrderStatus", () => {
  test("every default event can be created as an order rule", () => {
    for (const eventType of Object.values(defaultEventTypeByOrderStatus)) {
      if (eventType === null) {
        continue
      }
      const config = adsConversionEventTypeConfig[eventType]

      expect(
        findRuleValueIssue(
          rule({
            eventType,
            valueSource: config.requiresValue ? "orderTotal" : "none",
            currency: null,
          }),
        ),
      ).toBeNull()
    }
  })
})

describe("findRuleValueIssue", () => {
  test.each([
    [rule({ eventType: "lead", triggerType: "contactReplied" }), null],
    [rule({ valueSource: "orderTotal" }), null],
    [
      rule({
        eventType: "purchase",
        triggerType: "contactReplied",
        valueSource: "fixed",
        value: "10",
        currency: "USD",
      }),
      null,
    ],
    [rule({ eventType: "purchase" }), "valueRequired"],
    [
      rule({ eventType: "lead", valueSource: "orderTotal", currency: "USD" }),
      "valueSourceNotAllowed",
    ],
    [
      rule({
        eventType: "purchase",
        triggerType: "tagApplied",
        valueSource: "orderTotal",
        currency: "USD",
      }),
      "orderTotalNeedsOrderTrigger",
    ],
    [
      rule({
        eventType: "purchase",
        triggerType: "tagApplied",
        valueSource: "fixed",
        currency: "USD",
      }),
      "fixedValueMissing",
    ],
    [
      rule({ valueSource: "orderTotal", value: "5", currency: "USD" }),
      "valueNotAllowed",
    ],
    [
      rule({ valueSource: "orderTotal", currency: "USD" }),
      "currencyNotAllowed",
    ],
    [
      rule({
        eventType: "purchase",
        triggerType: "contactReplied",
        valueSource: "fixed",
        value: "10",
      }),
      "currencyRequired",
    ],
    [
      rule({
        eventType: "purchase",
        valueSource: "fixed",
        value: "10",
        currency: "USD",
      }),
      "fixedNotAllowedOnOrderTrigger",
    ],
    [rule({ currency: "USD" }), "currencyNotAllowed"],
  ])("%j -> %s", (input, issue) => {
    expect(findRuleValueIssue(input)).toBe(issue)
  })
})
