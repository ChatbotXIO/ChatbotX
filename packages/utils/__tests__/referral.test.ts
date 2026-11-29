import { describe, expect, test } from "vitest"
import {
  AUTO_AD_LABEL_TAG_PREFIXES,
  autoAdLabelTagPrefixes,
} from "../src/referral"

describe("auto ad label tag prefixes", () => {
  test("Messenger labels per-ad tags `ad_id.<AD_ID>`", () => {
    expect(AUTO_AD_LABEL_TAG_PREFIXES.messenger).toBe("ad_id.")
  })

  test("lists each distinct prefix once, never an empty one", () => {
    const prefixes = autoAdLabelTagPrefixes()
    expect(prefixes).toEqual(["ad_id."])
    expect(new Set(prefixes).size).toBe(prefixes.length)
    expect(prefixes.every((prefix) => prefix.length > 0)).toBe(true)
  })
})
