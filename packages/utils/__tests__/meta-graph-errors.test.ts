import { describe, expect, test } from "vitest"
import {
  classifyGraphReadError,
  createGraphFailureMapper,
} from "../src/meta-graph-errors"

const map = createGraphFailureMapper({ networkLabel: "Facebook" })

describe("createGraphFailureMapper duplicate post", () => {
  // Graph error 506: "Duplicate status updates cannot be posted consecutively."
  test("506 is a rejected payload that proves nothing was created", () => {
    const result = map(
      400,
      { error: { code: 506, message: "Duplicate Post" } },
      "tok",
    )
    expect(result).toMatchObject({
      category: "payloadInvalid",
      code: "duplicatePost",
      provablyNotCreated: true,
    })
    expect(result.message).toContain("already")
  })

  test("an unknown code still needs review", () => {
    const result = map(400, { error: { code: 99_999, message: "x" } }, "tok")
    expect(result).toMatchObject({
      category: "unknown",
      provablyNotCreated: false,
    })
  })
})

describe("classifyGraphReadError", () => {
  test.each([
    [{ code: 190 }, "authFailed"],
    [{ code: 102 }, "authFailed"],
    [{ code: 4 }, "rateLimited"],
    [{ code: 80_002 }, "rateLimited"],
    [{ code: 32 }, "rateLimited"],
    [{ code: 80_001 }, "rateLimited"],
    [{ code: 1 }, "transient"],
    [{ code: 2, httpStatus: 500 }, "transient"],
    [{ httpStatus: 503 }, "transient"],
    [{ httpStatus: 401 }, "authFailed"],
    [{ code: 100, subCode: 33 }, "objectUnreadable"],
    [{ code: 33 }, "objectUnreadable"],
    [{ code: 10 }, "permissionDenied"],
    [{ code: 200 }, "permissionDenied"],
    [{ code: 100 }, "payloadInvalid"],
    // A bare OAuthException outside the auth codes is not an auth failure.
    [{ code: 5, httpStatus: 400 }, "unknown"],
    [{ code: 99_999 }, "unknown"],
  ])("%j is %s", (input, kind) => {
    expect(classifyGraphReadError(input)).toBe(kind)
  })
})
