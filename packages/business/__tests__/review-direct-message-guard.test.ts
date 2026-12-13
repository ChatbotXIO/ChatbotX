// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/repositories", () => ({ reviewRepository: {} }))

const { reviewService } = await import("../src/review/service")

describe("reviewService.assertDirectMessageAllowed", () => {
  test("refuses a review thread with reviewActionNotSupported", () => {
    expect(() =>
      reviewService.assertDirectMessageAllowed({
        sourceId: "review:11640681410281472",
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "reviewActionNotSupported",
        httpStatusCode: 422,
      }),
    )
  })

  test.each([null, undefined, "123_456"])("allows %s", (sourceId) => {
    expect(() =>
      reviewService.assertDirectMessageAllowed({ sourceId }),
    ).not.toThrow()
  })
})
