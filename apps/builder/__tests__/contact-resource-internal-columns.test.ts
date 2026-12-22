import { describe, expect, test } from "vitest"
import { contactResource } from "../src/features/contacts/schema/resource"

describe("contactResource", () => {
  test("never exposes the inbox-filter tag-change timestamp", () => {
    expect(Object.keys(contactResource.shape)).not.toContain("tagsChangedAt")
  })

  test("never exposes the phone-cleared marker", () => {
    expect(Object.keys(contactResource.shape)).not.toContain(
      "phoneNumberClearedAt",
    )
  })

  test("never exposes the stored full-name text, only fullName", () => {
    const keys = Object.keys(contactResource.shape)
    expect(keys).not.toContain("displayName")
    expect(keys).toContain("fullName")
  })

  test("drops displayName from a row it parses and keeps fullName", () => {
    const parsed = contactResource.partial().parse({
      id: "1",
      fullName: "Nagy Laszlo Bence",
      displayName: "Nagy Laszlo Bence",
    })

    expect(parsed).toEqual({ id: "1", fullName: "Nagy Laszlo Bence" })
  })
})
