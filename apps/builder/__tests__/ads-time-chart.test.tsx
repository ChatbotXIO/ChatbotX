import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))

import { AdsTimeChart } from "@/features/ads/components/ads-time-chart"
import { timeReport } from "./helpers/ads-time-fixtures"

describe("AdsTimeChart", () => {
  test("draws one series for phones, conversations and new orders", () => {
    const html = renderToStaticMarkup(
      <AdsTimeChart bucket="day" report={timeReport()} />,
    )

    for (const series of ["phones", "conversations", "orders"]) {
      expect(html).toContain(`--color-${series}`)
    }
  })
})
