import { describe, expect, test } from "vitest"
import { conditionSchema } from "@/features/conditions/schema"
import { webhookDeliveryIdSchema } from "@/features/webhooks/schema/delivery"
import { updateWebhookRequest } from "@/features/webhooks/schema/update-webhook-schema"

const messages = (value: unknown) => ({ type: "messages", value })
const all = { events: ["received"], inboxScope: "all", inboxIds: [] }

describe("webhook messages condition", () => {
  test("the webhook form keeps accepting the other conditions beside it", () => {
    expect(
      updateWebhookRequest.safeParse({
        url: "https://example.com/hook",
        conditions: [{ type: "newContact" }, messages(all)],
      }).success,
    ).toBe(true)
  })

  test("triggers still refuse it", () => {
    expect(conditionSchema.safeParse(messages(all)).success).toBe(false)
  })
})

describe("webhook delivery id", () => {
  test("parses the id the list showed to the stored key", () => {
    expect(webhookDeliveryIdSchema.parse("900.1782201600123")).toEqual({
      id: "900",
      createdAt: new Date(1_782_201_600_123),
    })
  })

  test.each([
    "nope",
    "900",
    "900.",
    ".123",
    "-1.123",
    "900.12.3",
    "900.1e5",
    `${"9".repeat(20)}.123`,
    "900.1234567890123456", // more ms digits than a date holds
  ])("rejects %s at the boundary", (value) => {
    expect(webhookDeliveryIdSchema.safeParse(value).success).toBe(false)
  })
})
