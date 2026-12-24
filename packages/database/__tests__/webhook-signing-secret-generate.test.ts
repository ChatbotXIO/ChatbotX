import { describe, expect, test } from "vitest"
import { generateWebhookSigningSecret } from "../src/partials/webhook"

describe("generateWebhookSigningSecret", () => {
  test("is whsec_ plus 32 random bytes in base64, and differs each time", () => {
    const secret = generateWebhookSigningSecret()
    expect(secret.startsWith("whsec_")).toBe(true)
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32)
    expect(generateWebhookSigningSecret()).not.toBe(secret)
  })
})
