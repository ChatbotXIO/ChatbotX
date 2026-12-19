import { createFormatter, createTranslator } from "next-intl"
import { describe, expect, test } from "vitest"
import {
  contactInfoOptionLabelKey,
  describeRule,
  orderStatusOptionLabelKey,
} from "@/features/conversions/lib/rule-sentence"
import en from "../messages/en.json"

// Typed as the app's translator: inferring keys from the full en.json here
// makes `t(<literal key>)` a union too complex for tsc (TS2590).
const t = createTranslator({
  locale: "en",
  messages: en,
}) as unknown as Parameters<typeof describeRule>[0]
const format = createFormatter({ locale: "en" })

const sentenceFor = (firstReplyOnly: boolean) =>
  describeRule(t, format, {
    eventType: "lead",
    trigger: { type: "contactReplied", firstReplyOnly },
    valueSource: "none",
    value: null,
    currency: null,
  })

describe("describeRule contactReplied", () => {
  test("reads the first reply as the customer, like the other triggers", () => {
    expect(sentenceFor(true)).toContain("When the customer sends their first")
  })

  test("reads any reply as the customer too", () => {
    expect(sentenceFor(false)).toContain("When the customer sends a message")
  })
})

type Trigger = Parameters<typeof describeRule>[2]["trigger"]

describe("describeRule sentence copy", () => {
  const sentenceOf = (trigger: Trigger) =>
    describeRule(t, format, {
      eventType: "lead",
      trigger,
      valueSource: "none",
      value: null,
      currency: null,
    })

  test.each<[Trigger, string]>([
    [{ type: "tagApplied", tagIds: ["1"] }, "When a contact gets a tag"],
    [
      { type: "keywordMatched", automatedResponseIds: ["1"] },
      "When a contact's message matches a keyword rule",
    ],
    [
      { type: "templateSent", templateIds: ["1"] },
      "When a template message is sent",
    ],
  ] as const)('%j reads in lower case after "When"', (trigger, start) => {
    expect(sentenceOf(trigger)).toContain(start)
  })

  test("an order status inside the sentence stays lower case, while the same status as a choice is capitalised", () => {
    expect(
      sentenceOf({ type: "orderStatus", statuses: ["newOrder", "orderPaid"] }),
    ).toContain("When an order becomes new or paid")
    expect(t(orderStatusOptionLabelKey.newOrder)).toBe("New order")
    expect(t(orderStatusOptionLabelKey.orderPaid)).toBe("Paid")
    expect(t(orderStatusOptionLabelKey.orderUnpaid)).toBe("Unpaid")
    expect(t(contactInfoOptionLabelKey.phone)).toBe("Phone number")
  })
})

const MONEY_OR_JUNK = /A\$|-1|NaN/

describe("describeRule fixed amount", () => {
  const fixed = (value: string | null) =>
    describeRule(t, format, {
      eventType: "purchase",
      trigger: { type: "tagApplied", tagIds: ["1"] },
      valueSource: "fixed",
      value,
      currency: "AUD",
    })

  test("a valid amount is shown as money", () => {
    expect(fixed("19.99")).toContain("A$19.99")
  })

  test.each([
    "-1",
    "1e3",
    "abc",
    "99999999999999999999",
    "",
    null,
  ])("an invalid amount (%j) is never shown as money", (value) => {
    expect(fixed(value)).not.toMatch(MONEY_OR_JUNK)
  })
})

test("an order-total sentence never prints a stored legacy currency", () => {
  const sentence = describeRule(t, format, {
    eventType: "purchase",
    trigger: { type: "orderStatus", statuses: ["orderPaid"] },
    valueSource: "orderTotal",
    value: null,
    currency: "AUD",
  })
  expect(sentence).toContain("order total")
  expect(sentence).not.toContain("A$")
  expect(sentence).not.toContain("AUD")
})
