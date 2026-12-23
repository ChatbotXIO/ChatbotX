// @vitest-environment node
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@chatbotx.io/ui/components/ui/sidebar", () => ({
  useSidebar: () => ({ state: "expanded", isMobile: false }),
}))

vi.mock("@/enterprise/features/billing/upgrade-plan-dialog", () => ({
  UpgradePlanButton: () => <button type="button">upgrade-dialog</button>,
}))

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a data-next-link="" href={href}>
      {children}
    </a>
  ),
}))

const { NavUsage } = await import("@/components/nav-usage")

describe("NavUsage", () => {
  test("links a past-due user to billing instead of the pricing dialog", () => {
    const html = renderToStaticMarkup(
      <NavUsage metrics={[]} planStatus="past_due" trialEndsAt={null} />,
    )

    expect(html).toContain('href="/portal/billing"')
    expect(html).toContain("actions.updatePayment")
    expect(html).not.toContain("upgrade-dialog")
    expect(html).not.toContain("data-next-link")
  })
})
