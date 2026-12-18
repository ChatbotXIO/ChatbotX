import { describe, expect, it } from "vitest"
import { detectSmsConsent } from "../src/consent"

describe("detectSmsConsent", () => {
  it.each([
    ["stop ", null, "optOut"],
    ["Unstop", null, "optIn"],
    ["HELP", null, null],
    ["stop the car", null, null],
    ["stop please", "START", "optIn"],
    ["hello", "STOP", "optOut"],
    ["start", "HELP", null],
    ["QUIT", null, "optOut"],
    ["REVOKE", null, "optOut"],
    ["optout", null, "optOut"],
    ["yes", null, "optIn"],
  ])("%j with OptOutType %j -> %j", (body, optOutType, expected) => {
    expect(detectSmsConsent({ body, optOutType })).toBe(expected)
  })
})
