import type {
  PageProfileData,
  PageProfileField,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  EMPTY_PAGE_PROFILE_DATA,
  mergePageProfile,
} from "../src/social-post-ai/page-profile-merge"

const field = (value: string, editedByUser = false): PageProfileField => ({
  editedByUser,
  sources: [],
  value,
})
const data = (overrides: Partial<PageProfileData> = {}): PageProfileData => ({
  ...EMPTY_PAGE_PROFILE_DATA,
  ...overrides,
})

describe("mergePageProfile", () => {
  test("keeps the value of a field the seller edited", () => {
    const current = data({ sells: field("my words", true) })
    const built = data({ sells: field("rebuilt") })

    expect(mergePageProfile(current, built).sells).toEqual(current.sells)
  })

  test("takes an unedited field from the rebuild, and the lists and language", () => {
    const current = data({ voice: field("old"), language: "English" })
    const built = data({
      commonQuestions: { sources: ["comments"], value: ["Price?"] },
      language: "Vietnamese",
      voice: field("new"),
    })

    expect(mergePageProfile(current, built)).toEqual(built)
  })

  test("returns the rebuild when there is no stored profile", () => {
    const built = data({ sells: field("shoes") })

    expect(mergePageProfile(null, built)).toBe(built)
  })
})
