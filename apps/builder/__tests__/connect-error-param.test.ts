// @vitest-environment node
import { describe, expect, test } from "vitest"
import { parseConnectErrorParam } from "@/lib/connect-error-param"

describe("parseConnectErrorParam", () => {
  test.each([
    "provider_unavailable",
    "internal_error",
    "no_candidates",
    "developer_token_not_approved",
    "developer_token_missing",
    "project_not_approved",
    "permission_denied",
    "api_not_enabled",
    "credentials_invalid",
  ])("accepts the known code %s", (code) => {
    expect(parseConnectErrorParam(code)).toBe(code)
  })

  test.each([
    undefined,
    "",
    "nope",
    "<script>alert(1)</script>",
    "INTERNAL_ERROR",
    "internal_error ",
    ["bogus", "internal_error"],
  ])("ignores a missing, unknown or forged value %j", (value) => {
    expect(parseConnectErrorParam(value)).toBeNull()
  })

  test("uses only the first of a repeated parameter", () => {
    expect(parseConnectErrorParam(["permission_denied", "x"])).toBe(
      "permission_denied",
    )
  })
})
