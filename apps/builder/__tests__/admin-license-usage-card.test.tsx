// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest"
import { makeOverview, renderWithIntl } from "./admin-license-fixtures"

const { LicenseUsageCard } = await import(
  "../src/enterprise/features/platform-license/license-usage-card"
)

let unmount: (() => Promise<void>) | undefined
afterEach(async () => {
  await unmount?.()
  unmount = undefined
})

const limits = [
  {
    enforced: true,
    hardCeiling: 10,
    health: "warn",
    key: "workspaces",
    limit: 10,
    metric: "workspaces",
    used: 9,
    warnAt: 8,
  },
  {
    enforced: true,
    hardCeiling: null,
    health: "unlimited",
    key: "channels",
    limit: null,
    metric: "channels",
    used: 4,
    warnAt: null,
  },
  {
    enforced: true,
    hardCeiling: null,
    health: "ok",
    key: "monthlyBotMessages",
    limit: 5,
    metric: "monthlyBotMessages",
    used: 1,
    warnAt: null,
  },
] as never

const render = async (overview: ReturnType<typeof makeOverview>) => {
  const r = await renderWithIntl(<LicenseUsageCard overview={overview} />)
  unmount = r.unmount
  return r.container
}

describe("LicenseUsageCard", () => {
  test("rows show percent, a recoloured bar and Unlimited instead of ∞", async () => {
    const c = await render(makeOverview({}, { limits }))
    expect(c.textContent).toContain("90%")
    expect(c.textContent).toContain("Unlimited")
    expect(c.textContent).not.toContain("∞")
    expect(c.innerHTML).toContain("bg-amber-500")
  })

  test("the monthly bot message row stays hidden", async () => {
    const c = await render(makeOverview({}, { limits }))
    expect(c.textContent).not.toContain("Bot messages (monthly)")
  })

  test("with no license an empty state replaces the 0 / 0 rows", async () => {
    const c = await render(makeOverview({ state: "missing" }, { limits }))
    expect(c.textContent).toContain("No license yet")
    expect(c.textContent).not.toContain("0 / 0")
    expect(c.textContent).not.toContain("Workspaces")
  })
})
