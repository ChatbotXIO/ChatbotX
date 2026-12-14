// @vitest-environment jsdom
import { act } from "react"
import { afterEach, describe, expect, test, vi } from "vitest"
import { makeOverview, renderWithIntl } from "./admin-license-fixtures"

const mocks = vi.hoisted(() => ({ activate: vi.fn() }))

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock(
  "../src/enterprise/features/platform-license/license-actions.action",
  () => ({
    activateLicenseWithCodeAction: mocks.activate,
    checkLicenseUpdateAction: vi.fn(),
    exportLicenseUsageAction: vi.fn(),
    listLicensePacksAction: vi.fn(),
    pasteLicenseTokenAction: vi.fn(),
    redeemLicenseCodeAction: vi.fn(),
    startLicenseTopUpAction: vi.fn(),
  }),
)

const { LicensePanel } = await import(
  "../src/enterprise/features/platform-license/license-panel"
)
const { ActivateLicenseCard } = await import(
  "../src/enterprise/features/platform-license/license-activate-card"
)

let unmount: (() => Promise<void>) | undefined
afterEach(async () => {
  await unmount?.()
  unmount = undefined
})

const titles = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll('[data-slot="card-title"]'),
    (el) => el.textContent,
  )

const mount = async (node: React.ReactNode) => {
  const r = await renderWithIntl(node)
  unmount = r.unmount
  return r.container
}

describe("LicensePanel card order", () => {
  test("missing + online: Activate comes first", async () => {
    const c = await mount(
      <LicensePanel overview={makeOverview({ state: "missing" })} />,
    )
    expect(titles(c)[0]).toBe("Activate with a code")
  })

  test("missing + offline: status, manage, usage", async () => {
    const c = await mount(
      <LicensePanel
        overview={makeOverview({ state: "missing" }, { online: false })}
      />,
    )
    expect(titles(c)).toEqual(["Growth", "Manage license", "Usage vs. limits"])
  })

  test("invalid + online: activating again is offered after the status", async () => {
    const c = await mount(
      <LicensePanel overview={makeOverview({ state: "invalid" })} />,
    )
    expect(titles(c)).toEqual([
      "Growth",
      "Activate with a code",
      "Manage license",
      "Usage vs. limits",
    ])
  })

  test("with a license: status, usage, manage", async () => {
    const c = await mount(<LicensePanel overview={makeOverview()} />)
    expect(titles(c)).toEqual(["Growth", "Usage vs. limits", "Manage license"])
  })
})

describe("ActivateLicenseCard", () => {
  test("an added code shows as a chip with a remove button", async () => {
    const c = await mount(<ActivateLicenseCard />)
    const input = c.querySelector("input") as HTMLInputElement
    await act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setter?.call(input, "ABCD-1234")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      )
    })
    expect(c.querySelector("li")?.textContent).toContain("ABCD-1234")
    expect(c.querySelector('button[aria-label="Remove code"]')).not.toBeNull()
  })

  test("max_tier_reached marks the surplus code with its message", async () => {
    mocks.activate.mockResolvedValue({
      data: {
        status: "failed",
        reason: "vendor_error",
        detail: "max_tier_reached",
        failures: [{ code: "abcd-1234", reason: "max_tier_reached" }],
      },
    })
    const c = await mount(<ActivateLicenseCard />)
    const input = c.querySelector("input") as HTMLInputElement
    await act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setter?.call(input, "ABCD-1234")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      )
    })
    await act(() => {
      c.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    })

    expect(c.querySelector("li")?.textContent).toContain(
      "more codes than the highest license tier takes",
    )
  })
})
