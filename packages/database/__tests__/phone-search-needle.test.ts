import { describe, expect, test } from "vitest"
import { phoneSearchNeedle } from "../src/queries/contact-filter/phone-search-needle"

describe("phoneSearchNeedle", () => {
  test.each([
    // International forms and the national form meet at the national number.
    ["+84325973705", "325973705"],
    ["+84 325 973 705", "325973705"],
    ["+84 (325) 973-705", "325973705"],
    ["84325973705", "325973705"],
    ["0084325973705", "325973705"],
    ["00 84 325 973 705", "325973705"],
    ["0325973705", "325973705"],
    ["0325.973.705", "325973705"],
    // Not a Vietnamese assumption: another country resolves the same way.
    ["+4915112345678", "15112345678"],
    ["+1 202 555 0123", "2025550123"],
    // Partial numbers stay as typed, minus a trunk 0 when enough remains.
    ["325973705", "325973705"],
    ["973705", "973705"],
    ["0973705", "973705"],
    ["00222", "222"],
    ["000222", "0222"],
    ["0022", "022"],
    ["0123", "123"],
    ["012", "012"],
    // Marked international: possible-but-unassigned numbers lose their code too.
    ["+84 551234567", "551234567"],
    ["+1 555 555 1234", "5555551234"],
    // Partial international: the calling code goes, the rest is kept.
    ["+84 32597", "32597"],
    ["0084 32597", "32597"],
    ["+84123", "123"],
    // A trunk 0 typed after the calling code is not in the stored digits.
    ["+84 0325 97", "32597"],
    ["+44 (0) 7911 12", "791112"],
    ["+39 06123", "6123"],
    // Cut at the calling code from the typed digits, never from libphonenumber's
    // rewritten national number (Argentine "15" mobile prefix).
    ["+5411 15 2345 6789", "111523456789"],
    // Full-width input is read as ASCII.
    ["\uFF0B84 325 973 705", "325973705"],
    ["+84 1", "841"],
    ["+000222", "000222"],
    // A trunk prefix other than 0 is not recognised (current behaviour): the
    // Russian 8 stays, so this finds +7... only when typed without the 8.
    ["8 912 345-67-89", "89123456789"],
    ["+7 912 345-67-89", "9123456789"],
    // Bare digits valid in another country drop their code (2-3 digits).
    ["12025550123", "2025550123"],
    ["4915112345678", "15112345678"],
  ])("%s is searched by %s", (keyword, needle) => {
    expect(phoneSearchNeedle(keyword)).toBe(needle)
    // Never narrower than the typed digits.
    expect(keyword.replace(/\D/g, "")).toContain(needle)
  })
})
