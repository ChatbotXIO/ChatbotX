import { describe, expect, test } from "vitest"
import {
  createContactRequest,
  exportContactsRequest,
  updateContactFieldRequest,
} from "@/features/contacts/schema/action"
import { updateContactPublicRequest } from "@/features/contacts/schema/public/crud"

const LONGEST_FULL_NAME = "a".repeat(200)

describe("fullName on contacts.update and the old PUT", () => {
  test.each([
    ["contacts.update", updateContactPublicRequest],
    ["the old PUT", updateContactFieldRequest],
  ])("%s accepts up to 200 characters and rejects more", (_name, schema) => {
    expect(schema.safeParse({ fullName: LONGEST_FULL_NAME }).success).toBe(true)

    const tooLong = schema.safeParse({ fullName: `${LONGEST_FULL_NAME}a` })

    expect(tooLong.success).toBe(false)
    expect(tooLong.error?.issues[0]?.path).toEqual(["fullName"])
  })

  test("the length is counted after trimming, and an empty value is valid (it clears)", () => {
    expect(
      updateContactPublicRequest.safeParse({
        fullName: `  ${LONGEST_FULL_NAME}  `,
      }).success,
    ).toBe(true)
    expect(updateContactPublicRequest.safeParse({ fullName: "" }).success).toBe(
      true,
    )
  })

  test("every old request stays valid: standard fields, custom field ids and unknown keys", () => {
    expect(
      updateContactPublicRequest.safeParse({
        firstName: "Ada",
        "1234567890": "vip",
        displayName: "ignored by the writer",
        whatever: "x",
      }).success,
    ).toBe(true)
  })

  test("smsOptIn is still validated next to fullName", () => {
    expect(
      updateContactPublicRequest.safeParse({
        fullName: "Ada",
        smsOptIn: "yes",
      }).success,
    ).toBe(false)
  })
})

describe("fullName on contacts.create", () => {
  const base = {
    channel: "webchat",
    email: "",
    gender: "unknown",
    inboxId: "1",
  }

  test("is optional, trimmed and capped at 200 characters", () => {
    expect(createContactRequest.parse(base).fullName).toBeUndefined()
    expect(
      createContactRequest.parse({ ...base, fullName: "  Nagy Laszlo Bence " })
        .fullName,
    ).toBe("Nagy Laszlo Bence")
    expect(
      createContactRequest.safeParse({
        ...base,
        fullName: `${LONGEST_FULL_NAME}a`,
      }).success,
    ).toBe(false)
  })

  test("a raw displayName is not an input: it is stripped", () => {
    expect(
      createContactRequest.parse({ ...base, displayName: "Injected" }),
    ).not.toHaveProperty("displayName")
  })
})

describe("exporting contacts", () => {
  test("the stored full-name text is not an exportable column; fullName is", () => {
    expect(
      exportContactsRequest.safeParse({
        fields: ["sys:displayName"],
        exportAll: true,
      }).success,
    ).toBe(false)
    expect(
      exportContactsRequest.safeParse({
        fields: ["sys:fullName"],
        exportAll: true,
      }).success,
    ).toBe(true)
  })
})
