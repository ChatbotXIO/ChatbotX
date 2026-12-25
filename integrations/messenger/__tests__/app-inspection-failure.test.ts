import { describe, expect, test } from "vitest"
import { MessengerAPIException } from "../src/exception"
import { classifyAppInspectionFailure } from "../src/lib/error-mapper"

const graph = (
  message: string,
  httpStatus: number,
  code: number | string,
  type?: string,
) => new MessengerAPIException(message, httpStatus, code, undefined, type)

describe("classifyAppInspectionFailure", () => {
  test.each([
    {
      name: "a wrong app secret",
      error: graph(
        "(#190) Error validating client secret.",
        400,
        190,
        "OAuthException",
      ),
    },
    {
      name: "an app id Meta no longer knows",
      error: graph(
        "(#190) Error validating application. Invalid application ID.",
        400,
        190,
      ),
    },
  ])("$name is the app's own credentials being rejected", ({ error }) => {
    expect(classifyAppInspectionFailure(error)).toBe("appCredentialsInvalid")
  })

  test.each([
    { name: "a timeout", error: new Error("Request timed out") },
    { name: "a failed fetch", error: new TypeError("fetch failed") },
    {
      name: "an error with no Graph code",
      error: new MessengerAPIException("no body", 400),
    },
    {
      name: "an unexpected reply",
      error: graph("unexpected", 502, "debugTokenUnexpectedResponse"),
    },
    { name: "a 5xx with a code", error: graph("down", 500, 2) },
    { name: "a rate limit", error: graph("slow down", 400, 4) },
    { name: "a Graph unknown error", error: graph("unknown", 400, 1) },
  ])("$name says nothing about the app: transient", ({ error }) => {
    expect(classifyAppInspectionFailure(error)).toBe("transient")
  })

  test("an expired or revoked token (190 without the app wording) is a definite rejection", () => {
    expect(
      classifyAppInspectionFailure(
        graph(
          "(#190) The access token has expired.",
          400,
          190,
          "OAuthException",
        ),
      ),
    ).toBe("rejected")
  })

  test("an invalid parameter is a definite rejection", () => {
    expect(
      classifyAppInspectionFailure(graph("(#100) Invalid parameter", 400, 100)),
    ).toBe("rejected")
  })
})
