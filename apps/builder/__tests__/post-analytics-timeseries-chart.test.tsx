// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { DailyGainChart } from "../src/features/post-analytics/components/timeseries-chart"
import { mergeSeries } from "../src/features/post-analytics/lib/series"

vi.mock("@chatbotx.io/ui/components/ui/chart", () => ({
  ChartContainer: () => null,
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}))

const legendOf = (pages: number) => {
  const merged = mergeSeries(
    Array.from({ length: pages }, (_, index) => ({
      key: `page-${index}`,
      points: [{ day: "2026-12-01", gain: 100 - index }],
    })),
  )
  const container = document.createElement("div")
  container.innerHTML = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages}>
      <DailyGainChart labelOf={(key) => key} merged={merged} summary="" />
    </NextIntlClientProvider>,
  )
  return Array.from(container.querySelectorAll<HTMLElement>("li > span"))
}

describe("DailyGainChart", () => {
  test.each([
    2, 5, 8,
  ])("%i pages: every line has its own color and the legend draws the dashes of the chart", (pages) => {
    const lines = legendOf(pages)

    expect(lines).toHaveLength(Math.min(pages, 5))
    expect(new Set(lines.map((line) => line.style.borderColor)).size).toBe(
      lines.length,
    )
    expect(
      lines.map((line) => line.classList.contains("border-dashed")),
    ).toEqual(lines.map((_, index) => index % 2 === 1))
  })

  test("one line needs no legend", () => {
    expect(legendOf(1)).toHaveLength(0)
  })
})
