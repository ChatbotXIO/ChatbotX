import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { ReportValueLines } from "@/features/ads/components/ads-report-table-parts"

describe("ReportValueLines", () => {
  test("no value at all is a dash, not an empty list", () => {
    expect(renderToStaticMarkup(<ReportValueLines lines={[]} />)).toBe("-")
  })

  test("one list item per value, in order", () => {
    expect(
      renderToStaticMarkup(
        <ReportValueLines lines={["$20.00", "500.000 ₫"]} />,
      ),
    ).toBe('<ul class="flex flex-col"><li>$20.00</li><li>500.000 ₫</li></ul>')
  })
})
