import { duplicateEntityCodes } from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"
import { describe, expect, test } from "vitest"
import {
  currencyDecimals,
  ENTITY_CHANGE_CODE_KEYS,
  entityEditsOf,
  isTypedConfirmation,
  spendGuardInputOf,
  startOfDay,
  startOfNextDay,
  toAmountText,
  toScheduleTime,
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
      duplicate: true,
      delete: true,
      budget: true,
      spendCap: true,
      startTime: false,
      endTime: false,
      bid: false,
    })
  })

  test("no control for a member without the ads permission", () => {
    expect(entityEditsOf(metaCampaign as never, false)).toEqual({
      rename: false,
      duplicate: false,
      delete: false,
      budget: false,
      spendCap: false,
      startTime: false,
      endTime: false,
      bid: false,
    })
  })

  test("no control at all for Google", () => {
    expect(
      entityEditsOf({ ...metaCampaign, network: "google" } as never, true),
    ).toEqual({
      rename: false,
      duplicate: false,
      delete: false,
      budget: false,
      spendCap: false,
      startTime: false,
      endTime: false,
      bid: false,
    })
  })

  test("TikTok: the budget of a campaign or an ad group and the copy of a campaign, no delete, rename or spend cap", () => {
    const tiktok = { ...metaCampaign, network: "tiktok" } as const
    expect(entityEditsOf(tiktok as never, true)).toEqual({
      rename: false,
      duplicate: true,
      delete: false,
      budget: true,
      spendCap: false,
      startTime: false,
      endTime: false,
      bid: false,
    })
    expect(
      entityEditsOf({ ...tiktok, level: "adSet" } as never, true),
    ).toMatchObject({ duplicate: false, budget: true })
  })

  test("a campaign whose budget sits on its ad sets has no budget to edit", () => {
    const row = { ...metaCampaign, settings: { budgetKind: "none" } }
    expect(entityEditsOf(row as never, true)).toMatchObject({
      rename: true,
      duplicate: true,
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
    ).toMatchObject({ rename: true, budget: false, spendCap: false })
    expect(
      entityEditsOf({ ...metaCampaign, level: "adSet" } as never, true),
    ).toMatchObject({ budget: true, spendCap: false })
  })
})

describe("ENTITY_CHANGE_CODE_KEYS", () => {
  test("every code the API can answer (a delete or a copy included) has a message key", () => {
    expect(Object.keys(ENTITY_CHANGE_CODE_KEYS).sort()).toEqual(
      [...duplicateEntityCodes.options].sort(),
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

describe("an ad set's schedule and bid controls", () => {
  const day = 24 * 60 * 60 * 1000
  const now = new Date("2026-12-27T00:00:00Z")
  const at = (offsetDays: number) =>
    new Date(now.getTime() + offsetDays * day).toISOString()
  const adSet = (settings: Record<string, unknown>) =>
    ({
      network: "meta",
      level: "adSet",
      presence: "listed",
      settings: {
        budgetKind: "daily",
        startAt: at(-3),
        endAt: at(10),
        bidAmount: "2.00",
        bidStrategy: "COST_CAP",
        ...settings,
      },
    }) as never

  test("the start moves only before it began; the end while it is ahead or not set", () => {
    expect(entityEditsOf(adSet({}), true, now)).toMatchObject({
      startTime: false,
      endTime: true,
    })
    expect(entityEditsOf(adSet({ startAt: at(2) }), true, now)).toMatchObject({
      startTime: true,
    })
    expect(entityEditsOf(adSet({ endAt: null }), true, now)).toMatchObject({
      endTime: true,
    })
    expect(entityEditsOf(adSet({ endAt: at(-1) }), true, now)).toMatchObject({
      endTime: false,
    })
  })

  test("a bid is offered only for a bid cap or cost cap that exists", () => {
    expect(entityEditsOf(adSet({}), true, now).bid).toBe(true)
    expect(
      entityEditsOf(
        adSet({ bidStrategy: "LOWEST_COST_WITHOUT_CAP" }),
        true,
        now,
      ).bid,
    ).toBe(false)
    expect(entityEditsOf(adSet({ bidStrategy: null }), true, now).bid).toBe(
      true,
    )
    expect(entityEditsOf(adSet({ bidAmount: null }), true, now).bid).toBe(false)
  })

  test("a campaign never offers a schedule or a bid", () => {
    expect(
      entityEditsOf({ ...metaCampaign, level: "campaign" } as never, true, now),
    ).toMatchObject({ startTime: false, endTime: false, bid: false })
  })
})

const UTC_TO_THE_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

describe("times and dates", () => {
  test("a picked local time becomes UTC text to the second; an empty or broken one is none", () => {
    const picked = toScheduleTime("2026-12-30T09:00")
    expect(picked).toMatch(UTC_TO_THE_SECOND)
    expect(new Date(picked ?? "").getTime()).toBe(
      new Date("2026-12-30T09:00").getTime(),
    )
    expect(toScheduleTime("")).toBeNull()
    expect(toScheduleTime("30/12/2026")).toBeNull()
  })

  test("a date filter covers its whole local day: from midnight to the next midnight", () => {
    const from = startOfDay("2026-12-30")
    const to = startOfNextDay("2026-12-30")
    expect(new Date(to ?? "").getTime() - new Date(from ?? "").getTime()).toBe(
      24 * 60 * 60 * 1000,
    )
    expect(startOfDay("")).toBeNull()
  })
})
