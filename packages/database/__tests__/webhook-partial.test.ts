import { describe, expect, test } from "vitest"
import {
  MAX_INBOXES_PER_MESSAGES_CONDITION,
  messagesConditionValueSchema,
  triggerEventTypes,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
} from "../src/partials"

describe("messagesConditionValueSchema", () => {
  const accepts = (value: unknown) =>
    messagesConditionValueSchema.safeParse(value).success

  test("accepts every inbox with no ids, and selected inboxes with ids", () => {
    expect(
      accepts({
        events: ["received", "failed"],
        inboxScope: "all",
        inboxIds: [],
      }),
    ).toBe(true)
    expect(
      accepts({
        events: ["sent"],
        inboxScope: "selected",
        inboxIds: ["1", "2"],
      }),
    ).toBe(true)
  })

  test("never reads an empty selection as every inbox", () => {
    expect(
      accepts({ events: ["sent"], inboxScope: "selected", inboxIds: [] }),
    ).toBe(false)
  })

  test("rejects ids for the all scope, duplicates, unknown events and no events", () => {
    expect(
      accepts({ events: ["sent"], inboxScope: "all", inboxIds: ["1"] }),
    ).toBe(false)
    expect(
      accepts({ events: ["sent", "sent"], inboxScope: "all", inboxIds: [] }),
    ).toBe(false)
    expect(
      accepts({
        events: ["sent"],
        inboxScope: "selected",
        inboxIds: ["1", "1"],
      }),
    ).toBe(false)
    expect(
      accepts({ events: ["delivered"], inboxScope: "all", inboxIds: [] }),
    ).toBe(false)
    expect(accepts({ events: [], inboxScope: "all", inboxIds: [] })).toBe(false)
    expect(accepts({ events: ["sent"], inboxIds: [] })).toBe(false)
  })

  test("bounds the inboxes of one condition and requires numeric ids", () => {
    const tooMany = Array.from(
      { length: MAX_INBOXES_PER_MESSAGES_CONDITION + 1 },
      (_, index) => String(index + 1),
    )
    expect(
      accepts({ events: ["sent"], inboxScope: "selected", inboxIds: tooMany }),
    ).toBe(false)
    expect(
      accepts({ events: ["sent"], inboxScope: "selected", inboxIds: ["abc"] }),
    ).toBe(false)
  })
})

test("messages is a webhook-only condition: triggers do not list it", () => {
  expect(
    triggerEventTypes.safeParse(WEBHOOK_MESSAGES_CONDITION_TYPE).success,
  ).toBe(false)
})
