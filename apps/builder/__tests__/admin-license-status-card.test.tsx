// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest"
import { makeOverview, renderWithIntl } from "./admin-license-fixtures"

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { LicenseStatusCard } = await import(
  "../src/enterprise/features/platform-license/license-status-card"
)

let unmount: (() => Promise<void>) | undefined
afterEach(async () => {
  await unmount?.()
  unmount = undefined
})

const render = async (overview: ReturnType<typeof makeOverview>) => {
  const r = await renderWithIntl(<LicenseStatusCard overview={overview} />)
  unmount = r.unmount
  return r.container
}

describe("LicenseStatusCard", () => {
  test("shows the plan name, customer and days remaining", async () => {
    const c = await render(makeOverview())
    expect(c.textContent).toContain("Growth")
    expect(c.textContent).toContain("Acme")
    expect(c.textContent).toContain("Days remaining: 30")
  })

  test("grace state shows the grace end date; valid does not", async () => {
    const grace = await render(makeOverview({ state: "grace" }))
    expect(grace.textContent).toContain("Grace period ends")
    await unmount?.()
    const valid = await render(makeOverview({ state: "valid" }))
    expect(valid.textContent).not.toContain("Grace period ends")
  })

  test("a null contract end reads Lifetime", async () => {
    const c = await render(makeOverview({ licenseEndsAt: null }))
    expect(c.textContent).toContain("Lifetime")
  })

  test("a failed refresh shows translated text, never the raw code", async () => {
    const c = await render(
      makeOverview(
        {},
        {
          lastRefresh: {
            at: "2026-12-14T00:00:00.000Z",
            outcome: "failed:superseded",
          },
        },
      ),
    )
    expect(c.textContent).toContain("Failed:")
    expect(c.textContent).not.toContain("failed:superseded")
  })

  test("the installation id is monospace and has a copy button", async () => {
    const c = await render(makeOverview())
    expect(c.querySelector("code.font-mono")?.textContent).toBe("inst-1234")
    expect(
      c.querySelector('button[aria-label="Copy installation ID"]'),
    ).not.toBeNull()
  })
})
