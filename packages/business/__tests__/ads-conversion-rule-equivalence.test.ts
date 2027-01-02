import { describe, expect, test } from "vitest"
import { supportedAudiencesByChannel } from "../src/ads-conversion/rule-audience"
import {
  ruleEquivalenceKey,
  ruleTriggersOverlap,
} from "../src/ads-conversion/rule-equivalence"
import {
  duplicateTriggerEvents,
  MAX_RULE_SUGGESTIONS,
  starterSuggestionsFor,
  suggestFromOtherDestinations,
} from "../src/ads-conversion/rule-suggestions"

const rule = (overrides: Record<string, unknown> = {}) => ({
  eventType: "lead" as const,
  trigger: { type: "tagApplied" as const, tagIds: ["t1", "t2"] },
  valueSource: "none" as const,
  value: null,
  currency: null,
  frequency: "oncePerDay" as const,
  audience: "adAttributed" as const,
  ...overrides,
})

describe("ruleEquivalenceKey", () => {
  test("ids are compared as sets and amounts as numbers", () => {
    expect(
      ruleEquivalenceKey(
        rule({ trigger: { type: "tagApplied", tagIds: ["t2", "t1", "t1"] } }),
      ),
    ).toBe(ruleEquivalenceKey(rule()))
    const fixed = (value: string, currency: string) =>
      rule({ eventType: "purchase", valueSource: "fixed", value, currency })
    expect(ruleEquivalenceKey(fixed("10.50", "usd"))).toBe(
      ruleEquivalenceKey(fixed("10.5", "USD")),
    )
  })

  test.each([
    ["event", { eventType: "purchase" }],
    ["trigger ids", { trigger: { type: "tagApplied", tagIds: ["t1"] } }],
    [
      "trigger type",
      { trigger: { type: "contactReplied", firstReplyOnly: true } },
    ],
    ["fixed value", { valueSource: "fixed", value: "5", currency: "USD" }],
    ["frequency", { frequency: "everyOccurrence" }],
    ["audience", { audience: "everyone" }],
  ])("a different %s is a different rule", (_label, change) => {
    expect(ruleEquivalenceKey(rule(change))).not.toBe(
      ruleEquivalenceKey(rule()),
    )
  })

  test("order sources are part of the rule: a set", () => {
    const orders = (sources?: string[]) =>
      ruleEquivalenceKey(
        rule({
          trigger: {
            type: "orderStatus",
            statuses: ["orderPaid"],
            ...(sources && { sources }),
          },
        }),
      )
    expect(orders(["api", "manual"])).toBe(orders(["manual", "api", "api"]))
    expect(orders(["manual"])).not.toBe(orders())
    expect(orders(["manual"])).not.toBe(orders(["webshop"]))
  })

  test("a duplicate warning ignores the frequency and the value: both rules would still send", () => {
    const withValue = rule({
      valueSource: "fixed",
      value: "5",
      currency: "USD",
    })
    expect(
      ruleTriggersOverlap(rule({ frequency: "everyOccurrence" }), rule()),
    ).toBe(true)
    expect(ruleTriggersOverlap(withValue, rule())).toBe(true)
    expect(ruleEquivalenceKey(withValue)).not.toBe(ruleEquivalenceKey(rule()))
  })

  const orderRule = (sources?: string[]) =>
    rule({
      trigger: {
        type: "orderStatus",
        statuses: ["orderPaid"],
        ...(sources && { sources }),
      },
    })
  const everySource = ["webshop", "api", "manual", "shopify", "woocommerce"]

  test("absent, empty and every source listed are the same rule", () => {
    const unrestricted = ruleEquivalenceKey(orderRule())
    expect(ruleEquivalenceKey(orderRule([]))).toBe(unrestricted)
    expect(ruleEquivalenceKey(orderRule(everySource))).toBe(unrestricted)
  })

  test.each([
    ["unrestricted and Inbox only", undefined, ["manual"], true],
    ["every source listed and Inbox only", everySource, ["manual"], true],
    ["intersecting sources", ["manual", "api"], ["api", "webshop"], true],
    ["disjoint sources", ["manual"], ["webshop"], false],
  ])("order rules overlap when a source is shared: %s", (_case, first, second, overlaps) => {
    expect(ruleTriggersOverlap(orderRule(first), orderRule(second))).toBe(
      overlaps,
    )
    expect(ruleTriggersOverlap(orderRule(second), orderRule(first))).toBe(
      overlaps,
    )
  })

  test("order rules of different statuses never overlap", () => {
    expect(
      ruleTriggersOverlap(
        orderRule(),
        rule({
          trigger: { type: "orderStatus", statuses: ["orderAccepted"] },
        }),
      ),
    ).toBe(false)
  })

  test("order totals ignore a legacy rule currency because the order supplies it", () => {
    const orderTotal = rule({
      eventType: "purchase",
      trigger: { type: "orderStatus", statuses: ["orderPaid"] },
      valueSource: "orderTotal",
    })
    expect(ruleEquivalenceKey(orderTotal)).toBe(
      ruleEquivalenceKey({ ...orderTotal, currency: "USD" }),
    )
  })
})

/** One database group: a rule configuration and the destinations that have it enabled. */
const row = (
  destinationId: string,
  overrides: Record<string, unknown> = {},
) => ({
  destinations: [`messenger:${destinationId}`],
  ...rule(),
  ...overrides,
})

const filter = {
  ownKeys: new Set<string>(),
  supportedTriggerTypes: new Set([
    "tagApplied",
    "contactReplied",
    "templateSent",
    "orderStatus",
    "contactInfoProvided",
  ]),
  supportedAudiences: new Set(["adAttributed", "everyone"] as const),
}

describe("suggestFromOtherDestinations", () => {
  test("a frequency is part of what is suggested: the same rule at two frequencies is two suggestions", () => {
    const suggestions = suggestFromOtherDestinations(
      [row("a"), row("b", { frequency: "everyOccurrence" })],
      filter,
    )
    expect(suggestions.map((s) => s.frequency).sort()).toEqual([
      "everyOccurrence",
      "oncePerDay",
    ])
  })

  test("a suggestion carries its audience, and one the target cannot be offered is dropped", () => {
    const rows = [row("a"), row("b", { audience: "everyone" })]

    expect(
      suggestFromOtherDestinations(rows, filter)
        .map((s) => s.audience)
        .sort(),
    ).toEqual(["adAttributed", "everyone"])
    expect(
      suggestFromOtherDestinations(rows, {
        ...filter,
        supportedAudiences: supportedAudiencesByChannel.whatsapp,
      }).map((s) => s.audience),
    ).toEqual(["adAttributed"])
  })

  test("a starter suggestion is oncePerDay", () => {
    expect(
      starterSuggestionsFor({
        ownKeys: new Set(),
        supportedTriggerTypes: new Set(["contactReplied"]),
        supportedAudiences: filter.supportedAudiences,
      }).map((s) => s.frequency),
    ).toEqual(["oncePerDay"])
  })

  test("the paid-order starter takes value and currency from the order", () => {
    const [purchase] = starterSuggestionsFor({
      ownKeys: new Set(),
      supportedTriggerTypes: new Set(["orderStatus"]),
      supportedAudiences: filter.supportedAudiences,
    })
    expect(purchase).toMatchObject({
      valueSource: "orderTotal",
      value: null,
      currency: null,
    })
  })

  test("groups equivalent rules, counts each destination once, most used first", () => {
    const common = { trigger: { type: "tagApplied", tagIds: ["t2", "t1"] } }
    const suggestions = suggestFromOtherDestinations(
      [
        row("a"),
        row("b", common),
        row("b", common),
        row("c", {
          eventType: "purchase",
          valueSource: "fixed",
          value: "9",
          currency: "USD",
        }),
      ],
      filter,
    )
    expect(suggestions.map((s) => [s.eventType, s.usedByCount])).toEqual([
      ["lead", 2],
      ["purchase", 1],
    ])
    expect(suggestions[0]?.origin).toBe("workspace")
  })

  test("drops what the target already has and triggers that cannot run on its channel", () => {
    const own = new Set([ruleEquivalenceKey(rule())])
    const suggestions = suggestFromOtherDestinations(
      [
        row("a"),
        row("a", {
          trigger: { type: "keywordMatched", automatedResponseIds: ["k"] },
        }),
        row("a", {
          trigger: { type: "contactReplied", firstReplyOnly: false },
        }),
      ],
      { ...filter, ownKeys: own },
    )
    expect(suggestions.map((s) => s.trigger.type)).toEqual(["contactReplied"])
  })

  test("groups that differ only in the order of their ids merge, with their destinations united", () => {
    const suggestions = suggestFromOtherDestinations(
      [
        row("a", { trigger: { type: "tagApplied", tagIds: ["t2", "t1"] } }),
        row("b", { trigger: { type: "tagApplied", tagIds: ["t1", "t2"] } }),
        row("a", { trigger: { type: "tagApplied", tagIds: ["t1", "t2"] } }),
      ],
      filter,
    )
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]?.usedByCount).toBe(2)
  })

  test("never suggests a templateSent rule: its templates belong to one integration", () => {
    const suggestions = suggestFromOtherDestinations(
      [
        row("a", {
          trigger: { type: "templateSent", templateIds: ["tpl-of-a"] },
        }),
      ],
      filter,
    )
    expect(suggestions).toEqual([])
  })

  test("returns at most 10", () => {
    const rows = Array.from({ length: 15 }, (_, index) =>
      row("a", { trigger: { type: "tagApplied", tagIds: [`tag-${index}`] } }),
    )
    expect(suggestFromOtherDestinations(rows, filter)).toHaveLength(
      MAX_RULE_SUGGESTIONS,
    )
  })

  test("ignores a stored trigger that no longer parses", () => {
    expect(
      suggestFromOtherDestinations(
        [row("a", { trigger: { type: "gone" } })],
        filter,
      ),
    ).toEqual([])
  })
})

describe("starterSuggestionsFor", () => {
  test("offers rules that need no ids, unless the target has them or the channel cannot run them", () => {
    expect(
      starterSuggestionsFor(filter).map(
        (starter) => `${starter.trigger.type}→${starter.eventType}`,
      ),
    ).toEqual([
      "orderStatus→purchase",
      "contactInfoProvided→lead",
      "contactReplied→lead",
    ])
    // Only the starters the channel can run are offered.
    expect(
      starterSuggestionsFor({
        ...filter,
        supportedTriggerTypes: new Set(["contactReplied"]),
      }).map((starter) => starter.trigger.type),
    ).toEqual(["contactReplied"])
    expect(
      starterSuggestionsFor({ ...filter, supportedTriggerTypes: new Set() }),
    ).toEqual([])
    const ownKeys = new Set(
      starterSuggestionsFor(filter).map((starter) =>
        ruleEquivalenceKey(starter),
      ),
    )
    expect(starterSuggestionsFor({ ...filter, ownKeys })).toEqual([])
  })
})

describe("duplicateTriggerEvents", () => {
  test("maps a rule to the Triggers events that would send the same thing", () => {
    expect(
      duplicateTriggerEvents({ type: "tagApplied", tagIds: ["t1"] }),
    ).toEqual([{ type: "tagApplied", sourceIds: ["t1"] }])
    expect(
      duplicateTriggerEvents({
        type: "orderStatus",
        statuses: ["newOrder", "orderUnpaid", "orderPaid"],
      }),
    ).toEqual([{ type: "newOrder" }, { type: "orderPaid" }])
    expect(
      duplicateTriggerEvents({
        type: "contactInfoProvided",
        fields: ["phone"],
      }),
    ).toEqual([{ type: "contactInfoUpdated", sourceIds: ["phone"] }])
    expect(
      duplicateTriggerEvents({ type: "contactReplied", firstReplyOnly: true }),
    ).toEqual([])
    expect(
      duplicateTriggerEvents({ type: "templateSent", templateIds: ["x"] }),
    ).toEqual([])
  })
})
