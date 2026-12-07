import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ getStoreSettings: vi.fn() }))

vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { get: mocks.getStoreSettings },
}))

const { createStoreCurrencyReader, readSendDefaultCurrencies } = await import(
  "../src/meta-conversions/default-currency"
)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getStoreSettings.mockResolvedValue({ payments: { currency: "EUR" } })
})

describe("send default currencies", () => {
  test("a batch reads the store currency once, and only when asked", async () => {
    const read = createStoreCurrencyReader("5")
    expect(mocks.getStoreSettings).not.toHaveBeenCalled()

    await Promise.all([read(), read()])

    expect(mocks.getStoreSettings).toHaveBeenCalledTimes(1)
  })

  test("a chatted customer defaults to the target country's currency and an in-store sale to the store's", async () => {
    await expect(
      readSendDefaultCurrencies({ id: "5", targetCountry: "VN" }),
    ).resolves.toEqual({ chat: "VND", inStore: "EUR" })
  })
})
