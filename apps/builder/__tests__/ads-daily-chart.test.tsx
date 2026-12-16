import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))

import { AdsDailyChart } from "@/features/ads/components/ads-daily-chart"

const day = (date: string, extra: { leads?: number; purchases?: number }) => ({
  date,
  conversations: 1,
  ...extra,
})

describe("AdsDailyChart", () => {
  test("draws a leads or purchases line only when some day has any", () => {
    const html = (points: Parameters<typeof AdsDailyChart>[0]["points"]) =>
      renderToStaticMarkup(<AdsDailyChart points={points} />)

    const none = html([day("2026-12-13", {}), day("2026-12-14", { leads: 0 })])
    expect(none).not.toContain("--color-leads")
    expect(none).not.toContain("--color-purchases")

    const leads = html([
      day("2026-12-13", { leads: 0 }),
      day("2026-12-14", { leads: 2 }),
    ])
    expect(leads).toContain("--color-leads")
    expect(leads).not.toContain("--color-purchases")

    const purchases = html([day("2026-12-14", { purchases: 1 })])
    expect(purchases).toContain("--color-purchases")
  })
})
