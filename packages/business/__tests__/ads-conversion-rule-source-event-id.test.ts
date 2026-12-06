import { describe, expect, test } from "vitest"
import {
  contactInfoRuleSourceEventId,
  inboxRuleSourceEventId,
  orderRuleSourceEventId,
  ruleIdOfSourceEventId,
} from "../src/ads-conversion/rule-source-event-id"

describe("rule source event ids", () => {
  test.each([
    [
      "an inbox rule",
      inboxRuleSourceEventId({
        ruleId: "12",
        attributionId: "3",
        day: "2026-12-02",
      }),
      // The exact key rows already stored carry: dedup depends on it.
      "rule-12-inbox-3-2026-12-02",
    ],
    [
      "an order rule",
      orderRuleSourceEventId({
        ruleId: "12",
        orderId: "901",
        occurrence: "orderShipped",
        eventType: "orderShipped",
      }),
      "rule:12:order:901:occurrence:orderShipped:event:orderShipped",
    ],
    [
      "a contact-info rule",
      contactInfoRuleSourceEventId({
        ruleId: "12",
        infoType: "email",
        contactInboxId: "31",
      }),
      "rule:12:contactInfo:email:31",
    ],
  ])("%s keeps its key and is read back to its rule", (_name, built, literal) => {
    expect(built).toBe(literal)
    expect(ruleIdOfSourceEventId("rule", built)).toBe("12")
  })

  test("a legacy key already stored is read back to its rule", () => {
    expect(ruleIdOfSourceEventId("rule", "rule-12-inbox-3-2026-12-02")).toBe(
      "12",
    )
  })

  test.each([
    "trigger",
    "automatic",
  ] as const)("a %s event has no rule even with a rule-shaped key", (source) => {
    expect(ruleIdOfSourceEventId(source, "rule-12-inbox-3-x")).toBeNull()
  })

  test("a key that is no rule's names none", () => {
    expect(ruleIdOfSourceEventId("rule", "payload-9")).toBeNull()
  })
})
