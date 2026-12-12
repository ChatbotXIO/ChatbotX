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
})
