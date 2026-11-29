import { createHmac } from "node:crypto"
import { describe, expect, it } from "vitest"
import { isValidTwilioSignature } from "../src/twilio/signature"

const url = "https://example.com/twilio/1/voice"
const params = { To: "+1555", From: "+1666", CallSid: "CA1" }
const authToken = "secret"
const sign = (t: string) =>
  createHmac("sha1", t)
    .update(`${url}CallSidCA1From+1666To+1555`)
    .digest("base64")

describe("isValidTwilioSignature", () => {
  it("accepts a valid signature", () => {
    expect(
      isValidTwilioSignature({
        authToken,
        url,
        params,
        signature: sign(authToken),
      }),
    ).toBe(true)
  })
  it("rejects a wrong token", () => {
    expect(
      isValidTwilioSignature({
        authToken,
        url,
        params,
        signature: sign("other"),
      }),
    ).toBe(false)
  })
  it("rejects null and wrong-length signatures", () => {
    expect(
      isValidTwilioSignature({ authToken, url, params, signature: null }),
    ).toBe(false)
    expect(
      isValidTwilioSignature({ authToken, url, params, signature: "abc" }),
    ).toBe(false)
  })
})
