import { describe, expect, test, vi } from "vitest"
import { resolveMoney } from "../src/meta-conversions/money-fields"

const storeCurrency = vi.fn().mockResolvedValue("VND")
const base = { storeCurrency, eventName: "Lead" }

describe("resolveMoney", () => {
  test("a positive value takes the event's currency, else the default, else the store's", async () => {
    storeCurrency.mockClear()

    expect(
      await resolveMoney({ ...base, value: "10", currency: "usd" }),
    ).toEqual({
      ok: true,
      value: "10",
      currency: "USD",
    })
    expect(
      await resolveMoney({
        ...base,
        value: "10",
        currency: undefined,
        defaultCurrency: "eur",
      }),
    ).toMatchObject({ currency: "EUR" })
    expect(storeCurrency).not.toHaveBeenCalled()
    expect(
      await resolveMoney({ ...base, value: "10", currency: null }),
    ).toMatchObject({ currency: "VND" })
  })

  test("no value means no currency, and the store currency is not read", async () => {
    storeCurrency.mockClear()

    expect(
      await resolveMoney({ ...base, value: null, currency: "USD" }),
    ).toEqual({ ok: true, value: null, currency: null })
    expect(storeCurrency).not.toHaveBeenCalled()
  })

  test.each([
    ["0"],
    ["-5"],
    ["12,50"],
    ["abc"],
  ])("refuses the value %j", async (value) => {
    expect(
      await resolveMoney({ ...base, value, currency: "USD" }),
    ).toMatchObject({ ok: false, error: { code: "valueInvalid" } })
  })

  test("refuses an unknown currency", async () => {
    expect(
      await resolveMoney({ ...base, value: "10", currency: "ZZZ" }),
    ).toMatchObject({ ok: false, error: { code: "currencyInvalid" } })
  })

  test("a Purchase needs a value", async () => {
    expect(
      await resolveMoney({
        ...base,
        eventName: "Purchase",
        value: null,
        currency: "USD",
      }),
    ).toMatchObject({ ok: false, error: { code: "valueInvalid" } })
  })
})
