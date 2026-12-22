// @vitest-environment node
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}))

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a data-next-link="" href={href}>
      {children}
    </a>
  ),
}))

const { ExpiredBanner } = await import("@/components/expired-banner")

const render = async (reason: "status" | "pastDue" | "mac") =>
  renderToStaticMarkup(await ExpiredBanner({ blocked: true, reason }))

describe("ExpiredBanner", () => {
  test("shows payment wording and links to billing when past due", async () => {
    const html = await render("pastDue")

    expect(html).toContain("billing.pastDue.bannerTitle")
    expect(html).toContain('href="/portal/billing"')
    expect(html).not.toContain("/portal/pricing")
    expect(html).not.toContain("data-next-link")
  })

  test.each([
    ["status", "billing.trialExpired"],
    ["mac", "billing.macLimitReached"],
  ] as const)("keeps the pricing link for %s", async (reason, namespace) => {
    const html = await render(reason)

    expect(html).toContain(`${namespace}.bannerTitle`)
    expect(html).toContain('href="/portal/pricing"')
    expect(html).not.toContain("data-next-link")
  })

  test("renders nothing when not blocked", async () => {
    expect(await ExpiredBanner({ blocked: false })).toBeNull()
  })
})
