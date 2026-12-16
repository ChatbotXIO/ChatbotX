import { describe, expect, test } from "vitest"
import { failureText } from "@/features/social-posts/lib/quota-message"

const t = (key: string) => `translated:${key}`
const reason = (failure: Parameters<typeof failureText>[0]) =>
  failureText(failure, t as never)

describe("failureText", () => {
  test.each([
    ["postMessageQuotaExceeded", "composer.postMessageQuotaExceeded"],
    ["removalPermissionMissing", "composer.removalPermissionMissing"],
    ["removalQueueFailed", "composer.removalQueueFailed"],
    ["missedSchedule", "composer.failure.missedSchedule"],
  ])("the %s code has a text of its own", (errorCode, key) => {
    expect(
      reason({ errorCode, errorMessage: "stored", status: "failed" }),
    ).toEqual({
      detail: null,
      text: `translated:${key}`,
    })
  })

  test.each([
    ["authFailed", "reconnect"],
    ["rateLimited", "limited"],
    ["mediaInvalid", "content"],
    ["networkError", "other"],
    ["a category of tomorrow", "other"],
    [null, "other"],
  ])("a failure of category %s is explained, with the network's words as the detail", (errorCategory, key) => {
    expect(
      reason({
        errorCategory,
        errorCode: "toString",
        errorMessage: "stored",
        status: "failed",
      }),
    ).toEqual({ detail: "stored", text: `translated:composer.failure.${key}` })
  })

  test.each([
    ["needsReview", "needsReview", null],
    ["pending", "retrying", "stored"],
    ["published", "removal", "stored"],
  ])("one that is %s says what happens next", (status, key, detail) => {
    expect(
      reason({
        errorCategory: "unknown",
        errorCode: "x",
        errorMessage: "stored",
        status,
      }),
    ).toEqual({ detail, text: `translated:composer.failure.${key}` })
  })

  test("nothing failed, nothing to say", () => {
    expect(
      reason({ errorCode: null, errorMessage: null, status: "published" }),
    ).toBeNull()
  })
})
