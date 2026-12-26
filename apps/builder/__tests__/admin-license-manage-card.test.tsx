// @vitest-environment jsdom
import { act } from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { renderWithIntl } from "./admin-license-fixtures"

const mocks = vi.hoisted(() => ({
  listPacks: vi.fn(),
  startTopUp: vi.fn(),
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock(
  "../src/enterprise/features/platform-license/license-actions.action",
  () => ({
    checkLicenseUpdateAction: vi.fn(),
    exportLicenseUsageAction: vi.fn(),
    listLicensePacksAction: mocks.listPacks,
    pasteLicenseTokenAction: vi.fn(),
    redeemLicenseCodeAction: vi.fn(),
    startLicenseTopUpAction: mocks.startTopUp,
  }),
)

const { LicenseManageCard } = await import(
  "../src/enterprise/features/platform-license/license-manage-card"
)

let unmount: (() => Promise<void>) | undefined
afterEach(async () => {
  await unmount?.()
  unmount = undefined
})

const mount = async (online: boolean) => {
  const r = await renderWithIntl(<LicenseManageCard online={online} />)
  unmount = r.unmount
  return r.container
}

const sectionTitles = (c: HTMLElement) =>
  Array.from(c.querySelectorAll("h3"), (el) => el.textContent)

describe("LicenseManageCard", () => {
  test("online: update, redeem, buy more and export sections; redeem input is labelled", async () => {
    const c = await mount(true)
    expect(sectionTitles(c)).toEqual([
      "License update",
      "Redeem a code",
      "Buy more",
      "Export usage",
    ])
    const input = c.querySelector("input") as HTMLInputElement
    const label = c.querySelector(`label[for="${input.id}"]`)
    expect(label?.textContent).toBe("License code")
    expect(input.closest("form")).not.toBeNull()
  })

  test("offline: only the token and export sections", async () => {
    const c = await mount(false)
    expect(sectionTitles(c)).toEqual(["Offline token", "Export usage"])
    expect(c.querySelector("textarea")).not.toBeNull()
    expect(c.textContent).not.toContain("Check for license update")
  })

  test("Buy more lists the packs and starts a checkout for one", async () => {
    mocks.listPacks.mockResolvedValue({
      data: {
        status: "ok",
        data: {
          packs: [
            {
              id: "pack-1",
              name: "5 seats",
              unitAmountCents: 1500,
              currency: "usd",
            },
          ],
        },
      },
    })
    mocks.startTopUp.mockResolvedValue({
      data: { status: "failed", reason: "request_failed" },
    })
    const c = await mount(true)
    const click = async (text: string) => {
      const button = Array.from(c.querySelectorAll("button")).find(
        (el) => el.textContent === text,
      )
      await act(() => {
        button?.click()
      })
    }

    await click("Buy more")
    expect(c.querySelector("li")?.textContent).toContain("5 seats — $15.00")

    await click("Buy")
    expect(mocks.startTopUp.mock.calls[0]?.[0]).toEqual({
      packId: "pack-1",
      returnUrl: window.location.href,
    })
  })

  const listedPack = async (patch: Record<string, unknown>) => {
    mocks.listPacks.mockResolvedValue({
      data: {
        status: "ok",
        data: {
          packs: [
            {
              id: "pack-1",
              name: "5 seats",
              unitAmountCents: 1500,
              currency: "usd",
              ...patch,
            },
          ],
        },
      },
    })
    const c = await mount(true)
    const button = Array.from(c.querySelectorAll("button")).find(
      (el) => el.textContent === "Buy more",
    )
    await act(() => {
      button?.click()
    })
    return c.querySelector("li")?.textContent
  }

  test("shows the Custom provider's label", async () => {
    expect(await listedPack({ paymentMethod: "Acme Pay" })).toBe(
      "5 seats — $15.00via Acme PayBuy",
    )
  })

  test.each([
    undefined,
    null,
  ])("shows no label when it is %s", async (value) => {
    expect(await listedPack({ paymentMethod: value })).toBe(
      "5 seats — $15.00Buy",
    )
  })

  test.each([
    ["vnd", 500_000, "₫500,000"],
    ["VND", 500_000, "₫500,000"],
    ["jpy", 500_000, "¥500,000"],
    ["idr", 50_000_000, "IDR\u00a0500,000"],
    ["usd", 500_000, "$5,000.00"],
  ])("prices %s %i as %s", async (currency, unitAmountCents, price) => {
    expect(await listedPack({ currency, unitAmountCents })).toBe(
      `5 seats — ${price}Buy`,
    )
  })
})
