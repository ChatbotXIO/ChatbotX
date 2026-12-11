import { describe, expect, test } from "vitest"
import { resolveIdentityPhoneNumber } from "../src/contact-identifier"

describe("resolveIdentityPhoneNumber", () => {
  test("returns the wa_id of a WhatsApp contact as sent", () => {
    expect(
      resolveIdentityPhoneNumber("whatsapp", { sourceId: "84912345678" }),
    ).toBe("+84912345678")
  })

  test("keeps a phone that arrives next to a scoped user id", () => {
    expect(
      resolveIdentityPhoneNumber("whatsapp", {
        sourceId: "84912345678",
        sourceUserId: "US.134912086553027",
      }),
    ).toBe("+84912345678")
  })

  test.each([
    [
      "a scoped-user-id keyed identity",
      { sourceId: "US.1", sourceUserId: "US.1" },
    ],
    ["a scoped id without a phone", { sourceId: "US.13491208655302741918" }],
    [
      "an all-digit id that is also the scoped user id",
      { sourceId: "84912345678", sourceUserId: "84912345678" },
    ],
    ["an empty id", { sourceId: "" }],
    ["fewer than 7 digits", { sourceId: "123456" }],
    ["a leading zero", { sourceId: "0912345678" }],
    ["a voice caller id", { sourceId: "+14155550123" }],
    ["a username", { sourceId: "ada_lovelace" }],
    ["more than 15 digits", { sourceId: "1234567890123456" }],
    ["a formatted number", { sourceId: "+84 912 345 678" }],
  ])("returns nothing for %s", (_label, contact) => {
    expect(resolveIdentityPhoneNumber("whatsapp", contact)).toBeUndefined()
  })

  test.each([
    "+14155550123",
    "anonymous:call-1",
  ])("voice sourceId %s never matches: its adapter sets the phone itself", (sourceId) => {
    expect(resolveIdentityPhoneNumber("voice", { sourceId })).toBeUndefined()
  })

  test("returns nothing for a channel whose identity is not a phone number", () => {
    expect(
      resolveIdentityPhoneNumber("messenger", { sourceId: "6012345678901234" }),
    ).toBeUndefined()
  })

  test("returns nothing for a stored channel the registry no longer lists", () => {
    expect(
      resolveIdentityPhoneNumber("legacyChannel", { sourceId: "84912345678" }),
    ).toBeUndefined()
  })
})
