import { describe, expect, test } from "vitest"

const {
  draftIssue,
  fixedValueIssue,
  newDraft,
  ruleFieldsOf,
  updateFieldsOf,
  valueSourcesFor,
  withTrigger,
  defaultTriggerOf,
  normalizeDraft,
} = await import("@/features/conversions/lib/rule-form")

describe("rule form", () => {
  test("a new rule reads as an order paid sending Purchase with the order total", () => {
    const draft = newDraft("USD")
    expect(draft).toMatchObject({
      eventType: "purchase",
      valueSource: "orderTotal",
      currency: "",
    })
    expect(draftIssue(draft)).toBeNull()
  })

  test("an order trigger never offers a fixed amount, another trigger never an order total", () => {
    expect(valueSourcesFor("purchase", "orderStatus")).toEqual(["orderTotal"])
    expect(valueSourcesFor("purchase", "tagApplied")).toEqual(["fixed"])
    expect(valueSourcesFor("lead", "tagApplied")).toEqual(["none"])
  })

  test("choosing a single order state picks that state's usual event", () => {
    const next = withTrigger(newDraft("USD"), {
      type: "orderStatus",
      statuses: ["orderShipped"],
    })
    expect(next.eventType).toBe("orderShipped")
  })

  test("changing only the order sources keeps the chosen event", () => {
    const draft = normalizeDraft({
      ...newDraft("USD"),
      trigger: { type: "orderStatus", statuses: ["orderShipped"] },
      eventType: "purchase",
    })
    const next = withTrigger(draft, {
      type: "orderStatus",
      statuses: ["orderShipped"],
      sources: ["manual", "shopify"],
    })
    expect(next).toMatchObject({
      eventType: "purchase",
      valueSource: "orderTotal",
      trigger: { sources: ["manual", "shopify"] },
    })
  })

  test("leaving order states for a tag falls back to a lead with no value", () => {
    const next = withTrigger(newDraft("USD"), defaultTriggerOf("tagApplied"))
    expect(next).toMatchObject({
      eventType: "lead",
      valueSource: "none",
      currency: "",
    })
  })

  test("a fixed purchase needs a plain amount and a currency", () => {
    const base = normalizeDraft({
      ...newDraft("USD"),
      trigger: { type: "tagApplied", tagIds: ["t1"] },
      currency: "USD",
    })
    expect(draftIssue({ ...base, value: "" })).toBe("valueMissing")
    expect(draftIssue({ ...base, value: "abc" })).toBe("valueInvalid")
    expect(draftIssue({ ...base, value: "9.5", currency: "" })).toBe(
      "currencyMissing",
    )
    expect(draftIssue({ ...base, value: "9.5" })).toBeNull()
  })

  test.each([
    "-1",
    "1e3",
    "abc",
    "1,5",
    "99999999999999999999",
  ])("a fixed amount of %j is invalid by the rule the server applies", (value) => {
    const fixed = { valueSource: "fixed" as const, value }
    expect(fixedValueIssue(fixed)).toBe("valueInvalid")
  })

  test("an empty fixed amount is missing, not invalid; zero and cents are fine; other sources have none", () => {
    expect(fixedValueIssue({ valueSource: "fixed", value: " " })).toBe(
      "valueMissing",
    )
    expect(fixedValueIssue({ valueSource: "fixed", value: "0" })).toBeNull()
    expect(fixedValueIssue({ valueSource: "fixed", value: "0.01" })).toBeNull()
    expect(
      fixedValueIssue({ valueSource: "orderTotal", value: "-1" }),
    ).toBeNull()
  })

  test("a rule with no tag chosen is incomplete", () => {
    const draft = normalizeDraft({
      ...newDraft("USD"),
      trigger: defaultTriggerOf("tagApplied"),
    })
    expect(draftIssue(draft)).toBe("triggerIncomplete")
  })

  test("a frequency is sent only for triggers that have one", () => {
    expect(ruleFieldsOf(newDraft("USD"))).not.toHaveProperty("frequency")
    const reply = normalizeDraft({
      ...newDraft("USD"),
      trigger: defaultTriggerOf("contactReplied"),
      frequency: "everyOccurrence",
    })
    expect(ruleFieldsOf(reply)).toMatchObject({ frequency: "everyOccurrence" })
  })

  test("an edit clears the fixed amount a rule no longer uses", () => {
    expect(updateFieldsOf(newDraft("USD"))).toMatchObject({
      value: null,
      currency: null,
    })
  })
})

test("a new rule is for ad customers, and the audience is always sent", () => {
  expect(ruleFieldsOf(newDraft("USD"))).toMatchObject({
    audience: "adAttributed",
  })
  expect(
    updateFieldsOf({ ...newDraft("USD"), audience: "everyone" }),
  ).toMatchObject({ audience: "everyone" })
})
