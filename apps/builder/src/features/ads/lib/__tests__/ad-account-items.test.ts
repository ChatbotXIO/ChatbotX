import { describe, expect, test } from "vitest"
import { adAccountItems } from "../ad-account-items"

describe("adAccountItems", () => {
  test("only accounts that share a name show their id", () => {
    expect(
      adAccountItems([
        { id: "act_1", name: "Shop" },
        { id: "act_2", name: "Shop" },
        { id: "act_3", name: "Store" },
      ]),
    ).toEqual([
      { value: "act_1", label: "Shop (act_1)" },
      { value: "act_2", label: "Shop (act_2)" },
      { value: "act_3", label: "Store" },
    ])
  })

  test("an account without a name shows its id", () => {
    expect(adAccountItems([{ id: "act_1", name: null }])).toEqual([
      { value: "act_1", label: "act_1" },
    ])
  })
})
