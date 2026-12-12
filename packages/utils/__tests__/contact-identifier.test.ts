import { describe, expect, test } from "vitest"
import {
  CHANNEL_CONTACT_IDENTITIES,
  CONTACT_INFO_IDENTITY_CHANNELS,
  contactIdentifierFilterFields,
  exactMatchValueIssue,
  exactMatchValueReason,
  getExactMatchField,
  MAX_CONTACT_IDENTIFIER_LENGTH,
  normalizeContactIdentifierInput,
  normalizeContactIdentity,
} from "../src/contact-identifier"

describe("contact identifier registry", () => {
  test("pins which channels' ids are a phone number or an email address", () => {
    const flagged = (flag: "revealsPhoneNumber" | "revealsEmail") =>
      Object.entries(CHANNEL_CONTACT_IDENTITIES)
        .filter(([, identities]) => identities.sourceId?.[flag])
        .map(([channel]) => channel)
        .sort()

    expect(flagged("revealsPhoneNumber")).toEqual(["voice", "whatsapp"])
    expect(flagged("revealsEmail")).toEqual(["smtp"])
    expect([...CONTACT_INFO_IDENTITY_CHANNELS].sort()).toEqual([
      "smtp",
      "voice",
      "whatsapp",
    ])
  })

  test("maps every filter field to exactly one channel identity", () => {
    const declared = Object.values(CHANNEL_CONTACT_IDENTITIES).flatMap(
      (identities) =>
        [identities.sourceId, identities.sourceUserId].flatMap((kind) =>
          kind?.filterField ? [kind.filterField] : [],
        ),
    )
    expect(declared.sort()).toEqual(
      [...contactIdentifierFilterFields.options].sort(),
    )
  })
})

describe("normalizeContactIdentity (storage)", () => {
  test("keeps the value as sent, spaces included", () => {
    expect(normalizeContactIdentity("asSent", " psid-1 ")).toBe(" psid-1 ")
  })

  test("keeps only digits, or null when none", () => {
    expect(normalizeContactIdentity("digitsOnly", "+84 912-345-678")).toBe(
      "84912345678",
    )
    expect(normalizeContactIdentity("digitsOnly", "n/a")).toBeNull()
  })

  test("lowercases", () => {
    expect(normalizeContactIdentity("lowercase", "MixedCase")).toBe("mixedcase")
  })
})

describe("normalizeContactIdentifierInput (filter)", () => {
  test.each([
    ["whatsappId", "+84 912-345-678", "84912345678"],
    ["whatsappId", "+84 (912) 345-678", "84912345678"],
    ["whatsappId", "  84912345678 ", "84912345678"],
    ["whatsappBsuid", "US.13491208655302741918", "US.13491208655302741918"],
    ["threadsUsername", " MixedCase ", "mixedcase"],
    ["messengerPsid", "  123456 ", "123456"],
  ] as const)("%s turns %j into %j", (field, raw, expected) => {
    expect(normalizeContactIdentifierInput(field, raw)).toBe(expected)
  })

  test.each([
    ["whatsappId", "n/a"],
    ["whatsappId", "84912345678abc"],
    ["whatsappId", "US.13491208655302741918"],
    ["messengerPsid", "   "],
    ["messengerPsid", ""],
  ] as const)("%s turns %j into null", (field, raw) => {
    expect(normalizeContactIdentifierInput(field, raw)).toBeNull()
  })
})

describe("exactMatchValueIssue", () => {
  const issue = (
    field: string,
    operator: string,
    value: unknown,
    allowPlaceholders = false,
  ) => {
    const exact = getExactMatchField(field)
    if (!exact) {
      throw new Error(`no exact-match field ${field}`)
    }
    return exactMatchValueIssue(field, exact, {
      operator,
      value,
      allowPlaceholders,
    })
  }
  const distinct = (count: number) =>
    Array.from({ length: count }, (_, index) => `${index + 1}`)

  test("accepts 500 distinct ids and rejects 501", () => {
    expect(issue("messengerPsid", "in", distinct(500))).toBeUndefined()
    expect(issue("messengerPsid", "in", distinct(501))).toContain("500")
  })

  test("accepts 2500 raw entries and rejects 2501, repeats included", () => {
    const repeated = (count: number) => Array.from({ length: count }, () => "1")
    expect(issue("messengerPsid", "in", repeated(2500))).toBeUndefined()
    expect(issue("messengerPsid", "in", repeated(2501))).toBeDefined()
  })

  test("counts distinct ids after normalization", () => {
    const spellings = Array.from({ length: 600 }, (_, index) =>
      index % 2 === 0 ? "+84 912 345 678" : "84912345678",
    )
    expect(issue("whatsappId", "in", spellings)).toBeUndefined()
  })

  test("allows a placeholder only where variables are resolved", () => {
    expect(issue("messengerPsid", "eq", "{{psid}}", true)).toBeUndefined()
    expect(issue("messengerPsid", "eq", "{{psid}}")).toContain("{{variables}}")
    expect(issue("messengerPsid", "in", ["1", "x{{y}}"])).toContain(
      "{{variables}}",
    )
  })

  test("bounds an id by its length", () => {
    const longest = "a".repeat(MAX_CONTACT_IDENTIFIER_LENGTH)
    expect(issue("apiExternalId", "eq", longest)).toBeUndefined()
    expect(issue("apiExternalId", "eq", `${longest}a`)).toBeDefined()
  })

  test("rejects an empty list, an empty entry and the wrong value shape", () => {
    expect(issue("messengerPsid", "in", [])).toBeDefined()
    expect(issue("messengerPsid", "in", ["1", " "])).toBeDefined()
    expect(issue("messengerPsid", "in", "1")).toBeDefined()
  })

  test("reads a contact id as a trimmed numeric id", () => {
    expect(issue("contactId", "eq", " 123 ")).toBeUndefined()
    expect(issue("contactId", "eq", "abc")).toBeDefined()
  })
})

describe("exactMatchValueReason", () => {
  const reason = (
    field: string,
    value: unknown,
    allowPlaceholders = false,
    operator = "eq",
  ) => {
    const exact = getExactMatchField(field)
    if (!exact) {
      throw new Error(`no exact-match field ${field}`)
    }
    return exactMatchValueReason(exact, { operator, value, allowPlaceholders })
  }

  test("names why a scalar value is rejected, and nothing for a valid one", () => {
    expect(reason("whatsappId", "abc")).toBe("invalid")
    expect(reason("contactId", "abc")).toBe("invalid")
    expect(reason("messengerPsid", "{{x}}")).toBe("variablesNotAllowed")
    expect(reason("messengerPsid", "1".repeat(1025))).toBe("tooLong")
    expect(reason("whatsappId", "84912345678")).toBeUndefined()
    expect(reason("messengerPsid", "{{x}}", true)).toBeUndefined()
  })

  test("reads a variable in a contact id as an invalid id, never as a variable", () => {
    expect(reason("contactId", "{{x}}")).toBe("invalid")
    expect(reason("contactId", "{{x}}", true)).toBe("invalid")
  })

  test("measures the length after normalization", () => {
    expect(reason("whatsappId", `+${"1".repeat(1024)}`)).toBeUndefined()
    expect(reason("whatsappId", "1".repeat(1025))).toBe("tooLong")
  })
})

describe("getExactMatchField", () => {
  test("covers contactId and every channel id field, and nothing else", () => {
    for (const field of [
      "contactId",
      ...contactIdentifierFilterFields.options,
    ]) {
      expect(getExactMatchField(field)).toBeDefined()
    }
    expect(getExactMatchField("email")).toBeUndefined()
    expect(getExactMatchField("toString")).toBeUndefined()
  })
})
