import { describe, expect, test } from "vitest"
import { connectWhatsappResultSchema } from "@/features/integration-whatsapp/schema"

describe("stored WhatsApp connect result", () => {
  test("accepts selection and failure results", () => {
    expect(
      connectWhatsappResultSchema.safeParse({
        type: "phoneNumberSelection",
        signupSessionId: "123",
        phoneNumbers: [],
      }).success,
    ).toBe(true)
    expect(
      connectWhatsappResultSchema.safeParse({ type: "noPhoneNumberCandidates" })
        .success,
    ).toBe(true)
  })
  test("rejects malformed or unknown results", () => {
    expect(
      connectWhatsappResultSchema.safeParse({
        type: "phoneNumberSelection",
        phoneNumbers: [],
      }).success,
    ).toBe(false)
    expect(
      connectWhatsappResultSchema.safeParse({ type: "unexpected" }).success,
    ).toBe(false)
  })
})
