import { describe, expect, test } from "vitest"
import { isSentBackToDraft } from "../src/social-post"

describe("isSentBackToDraft", () => {
  test("a pending destination with no time that says why is a sent-back draft", () => {
    expect(
      isSentBackToDraft({
        errorCode: "postMessageQuotaExceeded",
        scheduledAt: null,
        status: "pending",
      }),
    ).toBe(true)
  })

  test("a plain draft, a timed destination (scheduled or retrying) and a failed one are not", () => {
    expect(
      isSentBackToDraft({
        errorCode: null,
        scheduledAt: null,
        status: "pending",
      }),
    ).toBe(false)
    expect(
      isSentBackToDraft({
        errorCode: "networkError",
        scheduledAt: new Date(),
        status: "pending",
      }),
    ).toBe(false)
    expect(
      isSentBackToDraft({
        errorCode: "postMessageQuotaExceeded",
        scheduledAt: null,
        status: "failed",
      }),
    ).toBe(false)
  })
})
