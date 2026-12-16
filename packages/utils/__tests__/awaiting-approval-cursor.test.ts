import { describe, expect, test } from "vitest"
import { encodeBase64UrlText } from "../src/encode"
import {
  decodeAwaitingApprovalCursor,
  encodeAwaitingApprovalCursor,
} from "../src/social-post"

const raw = (iso: string, id: string) => encodeBase64UrlText(`${iso}|${id}`)

describe("the waiting-for-approval cursor", () => {
  test("round-trips a slot and an id", () => {
    const slot = new Date("2026-12-09T02:00:00.123Z")
    const decoded = decodeAwaitingApprovalCursor(
      encodeAwaitingApprovalCursor(slot, "9223372036854775807"),
    )
    expect(decoded).toEqual({ approvalSlotAt: slot, id: "9223372036854775807" })
  })

  test.each([
    [
      "an id past the bigint range",
      raw("2026-12-09T02:00:00.000Z", "9223372036854775808"),
    ],
    [
      "an id with more than 19 digits",
      raw("2026-12-09T02:00:00.000Z", "00000000000000000001"),
    ],
    ["a non-numeric id", raw("2026-12-09T02:00:00.000Z", "p-1")],
    ["a time that is not exact ISO", raw("2026-12-09", "1")],
    [
      "a time the Date constructor only rounds into range",
      raw("2026-02-31T00:00:00.000Z", "1"),
    ],
    ["a time without milliseconds", raw("2026-12-09T02:00:00Z", "1")],
    ["extra parts after the id", raw("2026-12-09T02:00:00.000Z", "1|2")],
    ["a missing id", raw("2026-12-09T02:00:00.000Z", "")],
    ["text that is not base64", "%%%"],
    ["an empty string", ""],
  ])("refuses %s", (_name, cursor) => {
    expect(decodeAwaitingApprovalCursor(cursor)).toBeNull()
  })
})
