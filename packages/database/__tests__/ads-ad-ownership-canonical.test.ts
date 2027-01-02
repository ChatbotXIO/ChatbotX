import { describe, expect, test } from "vitest"
import {
  type AdOwnership,
  canonicalAdOwnership,
} from "../src/repositories/ads-ad-ownership/repository"

const ad = (adKey: string, adAccountId = "act_1"): AdOwnership => ({
  network: "meta",
  adKey,
  adAccountId,
  campaignId: "c",
})

describe("canonicalAdOwnership", () => {
  test("any input order gives the same list: the lock order of every upsert", () => {
    const forward = ["a", "b", "c", "d"].map((key) => ad(key))

    expect(canonicalAdOwnership([...forward].reverse())).toEqual(
      canonicalAdOwnership(forward),
    )
    expect(canonicalAdOwnership(forward).map((row) => row.adKey)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ])
  })

  test("the last duplicate wins and rows without a key or account are dropped", () => {
    const rows = canonicalAdOwnership([
      ad("a", "act_1"),
      ad("a", "act_2"),
      ad("", "act_1"),
      ad("b", ""),
    ])

    expect(rows).toEqual([ad("a", "act_2")])
  })
})
