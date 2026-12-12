import { describe, expect, test } from "vitest"
import { phoneClearMarkerPatch } from "../src/contact/contact-info-changes"

describe("phoneClearMarkerPatch", () => {
  test.each([
    ["operatorEntered", null],
    ["operatorEntered", ""],
    ["operatorEntered", "  "],
    ["erased", null],
    ["erased", ""],
  ] as const)("a %s clear (%j) marks the clear", (provenance, phone) => {
    expect(phoneClearMarkerPatch(phone, provenance)).toEqual({
      phoneNumberClearedAt: expect.any(Date),
    })
  })

  test("a member or API non-empty phone lifts the marker", () => {
    expect(phoneClearMarkerPatch("+84912345678", "operatorEntered")).toEqual({
      phoneNumberClearedAt: null,
    })
  })

  test.each([
    "customerProvided",
    "providerSynced",
  ] as const)("a %s write never changes the marker, clear or not", (provenance) => {
    expect(phoneClearMarkerPatch("", provenance)).toEqual({})
    expect(phoneClearMarkerPatch(null, provenance)).toEqual({})
    expect(phoneClearMarkerPatch("+84912345678", provenance)).toEqual({})
  })

  test("an erasure never lifts the marker", () => {
    expect(phoneClearMarkerPatch("+84912345678", "erased")).toEqual({})
  })

  test("an omitted phone (an email-only update) and a profile write leave it alone", () => {
    expect(phoneClearMarkerPatch(undefined, "operatorEntered")).toEqual({})
    expect(phoneClearMarkerPatch(undefined, "erased")).toEqual({})
    expect(phoneClearMarkerPatch("", null)).toEqual({})
  })
})
