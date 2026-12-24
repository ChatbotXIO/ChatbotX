import { describe, expect, test } from "vitest"
import { isWhatsappWebhookConfigured } from "../src/api/phone-number"

const ours = "https://ours.test/hook"

describe("isWhatsappWebhookConfigured", () => {
  test("our callback on the number or on its WABA is configured", () => {
    expect(isWhatsappWebhookConfigured({ application: ours }, ours)).toBe(true)
    expect(isWhatsappWebhookConfigured({ waba_application: ours }, ours)).toBe(
      true,
    )
  })

  test("a callback pointing elsewhere, or none at all, is not", () => {
    expect(
      isWhatsappWebhookConfigured({ application: "https://other.test" }, ours),
    ).toBe(false)
    expect(isWhatsappWebhookConfigured(undefined, ours)).toBe(false)
  })

  test("empty values never count as configured", () => {
    expect(isWhatsappWebhookConfigured({ application: "" }, "")).toBe(false)
    expect(isWhatsappWebhookConfigured({}, "")).toBe(false)
  })
})
