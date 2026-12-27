import { entityChangeCodes } from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import { describe, expect, test } from "vitest"
import {
  currencyDecimals,
  ENTITY_CHANGE_CODE_KEYS,
  entityEditsOf,
  isTypedConfirmation,
  spendGuardInputOf,
  toAmountText,
} from "../ads-entity-change"

const metaCampaign = {
  network: "meta",
  level: "campaign",
  presence: "listed",
  settings: { budgetKind: "daily" },
} as const

describe("entityEditsOf", () => {
  test("a member who manages ads edits a Meta campaign with its own budget", () => {
    expect(entityEditsOf(metaCampaign as never, true)).toEqual({
      rename: true,
      budget: true,
      spendCap: true,
    })
  })

  test("no control for a member without the ads permission", () => {
    expect(entityEditsOf(metaCampaign as never, false)).toEqual({
      rename: false,
      budget: false,
      spendCap: false,
    })
  })

  test("no control at all for Google or TikTok", () => {
    for (const network of ["google", "tiktok"] as const) {
      expect(
        entityEditsOf({ ...metaCampaign, network } as never, true),
      ).toEqual({ rename: false, budget: false, spendCap: false })
    }
  })

  test("a campaign whose budget sits on its ad sets has no budget to edit", () => {
    const row = { ...metaCampaign, settings: { budgetKind: "none" } }
    expect(entityEditsOf(row as never, true)).toMatchObject({
      rename: true,
      budget: false,
      spendCap: true,
    })
  })

  test("an ad can only be renamed and an ad set has no spend cap", () => {
    expect(
      entityEditsOf(
        { ...metaCampaign, level: "ad", settings: null } as never,
        true,
      ),
    ).toEqual({ rename: true, budget: false, spendCap: false })
    expect(
      entityEditsOf({ ...metaCampaign, level: "adSet" } as never, true),
    ).toMatchObject({ budget: true, spendCap: false })
  })
})

describe("ENTITY_CHANGE_CODE_KEYS", () => {
  test("every code the API can answer has a message key", () => {
    expect(Object.keys(ENTITY_CHANGE_CODE_KEYS).sort()).toEqual(
      [...entityChangeCodes.options].sort(),
    )
  })
})

describe("amounts", () => {
  test("only a plain decimal is an amount", () => {
    expect(toAmountText(" 12.50 ")).toBe("12.50")
    for (const bad of ["", "1,5", "-3", "1e3", "12.", "abc"]) {
      expect(toAmountText(bad)).toBeNull()
    }
  })

  test("the typed confirmation equals the target whatever its trailing zeros", () => {
    expect(isTypedConfirmation("50", "50.00")).toBe(true)
    expect(isTypedConfirmation("50.0", "50")).toBe(true)
    expect(isTypedConfirmation("500", "50")).toBe(false)
    expect(isTypedConfirmation("5", "50")).toBe(false)
    expect(isTypedConfirmation("", "50")).toBe(false)
    expect(isTypedConfirmation("50", null)).toBe(false)
  })

  test("currencies carry their own decimals", () => {
    expect(currencyDecimals("VND")).toBe(0)
    expect(currencyDecimals("JPY")).toBe(0)
    expect(currencyDecimals("USD")).toBe(2)
    expect(currencyDecimals(null)).toBe(2)
  })
})

describe("spendGuardInputOf", () => {
  const saved = { maximums: { USD: "100", VND: "2000000" } }

  test("replaces the listed currencies and removes the ones no longer listed", () => {
    expect(
      spendGuardInputOf(saved, {
        warningRatio: "3",
        maximums: [{ currency: " usd ", amount: "250" }],
      }),
    ).toEqual({
      ok: true,
      value: { warningRatio: "3", maximums: { USD: "250", VND: null } },
    })
  })

  test("an empty ratio returns to the default", () => {
    expect(
      spendGuardInputOf(saved, { warningRatio: " ", maximums: [] }),
    ).toMatchObject({ ok: true, value: { warningRatio: null } })
  })

  test("refuses a ratio below 1, a bad currency, a bad amount and a repeated currency", () => {
    const row = { currency: "USD", amount: "5" }
    expect(
      spendGuardInputOf(saved, { warningRatio: "0.5", maximums: [] }),
    ).toEqual({ ok: false, error: "invalidRatio" })
    expect(
      spendGuardInputOf(saved, {
        warningRatio: "2",
        maximums: [{ currency: "US", amount: "5" }],
      }),
    ).toEqual({ ok: false, error: "invalidCurrency" })
    expect(
      spendGuardInputOf(saved, {
        warningRatio: "2",
        maximums: [{ currency: "USD", amount: "0" }],
      }),
    ).toEqual({ ok: false, error: "invalidMaximum" })
    expect(
      spendGuardInputOf(saved, { warningRatio: "2", maximums: [row, row] }),
    ).toEqual({ ok: false, error: "duplicateCurrency" })
  })
})
