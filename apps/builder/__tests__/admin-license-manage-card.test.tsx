// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest"
import { renderWithIntl } from "./admin-license-fixtures"

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock(
  "../src/enterprise/features/platform-license/license-actions.action",
  () => ({
    checkLicenseUpdateAction: vi.fn(),
    exportLicenseUsageAction: vi.fn(),
    pasteLicenseTokenAction: vi.fn(),
    redeemLicenseCodeAction: vi.fn(),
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
  test("online: update, redeem and export sections; redeem input is labelled", async () => {
    const c = await mount(true)
    expect(sectionTitles(c)).toEqual([
      "License update",
      "Redeem a code",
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
})
