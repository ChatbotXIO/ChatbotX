import { classifyHelperFailure } from "@chatbotx.io/business/facebook-page-helper-account/classify"
import { mapToChannelError } from "@chatbotx.io/integration-messenger"
import { describe, expect, test } from "vitest"

/** A Graph error as the Messenger HTTP client hands it to the mapper. */
const graphError = (code: number, type = "OAuthException", subcode?: number) =>
  mapToChannelError({
    httpStatus: 400,
    errorBody: {
      error: { code, type, message: `graph ${code}`, error_subcode: subcode },
    },
  })

// Runs the real Messenger mapper in front of the classifier: the category the
// mapper picks must never decide alone that a helper account is dead.
describe("classifyHelperFailure on real Messenger errors", () => {
  test("code 100 OAuthException (invalid parameter) keeps the helper", () => {
    expect(classifyHelperFailure(graphError(100))).toBeNull()
  })

  test("an expired or invalidated token retires it", () => {
    expect(classifyHelperFailure(graphError(190))).toBe("revoked")
    expect(classifyHelperFailure(graphError(190, "OAuthException", 463))).toBe(
      "revoked",
    )
  })

  test("a user rate limit or temporary block rests it", () => {
    expect(classifyHelperFailure(graphError(17))).toBe("cooling")
    expect(classifyHelperFailure(graphError(368))).toBe("cooling")
  })

  test("app-wide and page-wide limits are not the helper's fault", () => {
    for (const code of [4, 32, 80_001, 341]) {
      expect(classifyHelperFailure(graphError(code))).toBeNull()
    }
  })

  test("a lost page role marks it broken", () => {
    expect(classifyHelperFailure(graphError(10))).toBe("error")
    expect(classifyHelperFailure(graphError(200))).toBe("error")
  })

  test("a network failure is never the helper's fault", () => {
    expect(
      classifyHelperFailure(graphError(2, "GraphMethodException")),
    ).toBeNull()
  })
})
