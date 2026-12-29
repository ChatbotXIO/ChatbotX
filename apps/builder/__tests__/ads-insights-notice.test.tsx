// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { AdsInsightsNotice } from "@/features/ads/components/ads-report-warnings"
import { formatUpdatedAt, updatedAtOf } from "@/features/ads/lib/updated-at"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("@/features/integration-facebook-ads/hooks/use-connect-meta", () => ({
  useConnectMeta: () => ({ connect: vi.fn(), isPending: false }),
}))
vi.mock("@/features/ads-campaign/lib/tool-path", () => ({
  buildMessagingAdsToolPath: () => "/tool",
}))

const NOW = new Date(2026, 11, 26, 15, 0).getTime()
const THIS_MORNING = new Date(2026, 11, 26, 10, 42).getTime()
const LAST_WEEK = new Date(2026, 11, 19, 10, 42).getTime()

const insights = (
  overrides: {
    isDelayed?: boolean
    reach?: "live" | "unavailable"
    dataAsOf?: number | null
  } = {},
) => ({
  coverage: "complete" as const,
  delivery: {
    source: "stored" as const,
    dataAsOf:
      overrides.dataAsOf === undefined ? THIS_MORNING : overrides.dataAsOf,
  },
  isDelayed: overrides.isDelayed ?? false,
  reach: { source: overrides.reach ?? ("live" as const) },
})

let container: HTMLDivElement | null = null

const render = async (element: React.ReactElement) => {
  container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(() => {
    root.render(element)
  })
  return container
}

afterEach(() => {
  container?.remove()
  container = null
})

describe("AdsInsightsNotice", () => {
  test("says nothing about numbers that are current and whole", async () => {
    const view = await render(
      <AdsInsightsNotice report={{ dataAsOf: NOW, insights: insights() }} />,
    )

    expect(view.textContent).toBe("")
  })

  test("a late copy says when its numbers are from", async () => {
    const view = await render(
      <AdsInsightsNotice
        report={{ dataAsOf: NOW, insights: insights({ isDelayed: true }) }}
      />,
    )

    expect(view.textContent).toContain("ads.overview.warnings.insightsDelayed")
    expect(view.textContent).toContain("10:42")
    expect(view.textContent).not.toContain("reachUnavailable")
  })

  test("a late copy whose time cannot be known says so without a time", async () => {
    const view = await render(
      <AdsInsightsNotice
        report={{
          dataAsOf: NOW,
          insights: insights({ isDelayed: true, dataAsOf: null }),
        }}
      />,
    )

    expect(view.textContent).toBe(
      "ads.overview.warnings.insightsDelayedUnknown",
    )
  })

  test("reach that could not be read is its own notice, beside a late copy", async () => {
    const view = await render(
      <AdsInsightsNotice
        report={{
          dataAsOf: NOW,
          insights: insights({ isDelayed: true, reach: "unavailable" }),
        }}
      />,
    )

    expect(view.textContent).toContain("insightsDelayed")
    expect(view.textContent).toContain("ads.overview.warnings.reachUnavailable")
  })

  test("the daily chart's answer has no reach and never shows that notice", async () => {
    const { reach: _reach, ...withoutReach } = insights({ isDelayed: true })
    const view = await render(
      <AdsInsightsNotice report={{ dataAsOf: NOW, insights: withoutReach }} />,
    )

    expect(view.textContent).toContain("insightsDelayed")
    expect(view.textContent).not.toContain("reachUnavailable")
  })
})

describe("updated at", () => {
  test("is the stored read when the numbers were stored, else when the report was built", () => {
    expect(updatedAtOf({ dataAsOf: NOW, insights: insights() })).toBe(
      THIS_MORNING,
    )
    // Days nothing can change any more have no read time to claim.
    expect(
      updatedAtOf({ dataAsOf: NOW, insights: insights({ dataAsOf: null }) }),
    ).toBeNull()
    expect(
      updatedAtOf({
        dataAsOf: NOW,
        insights: {
          ...insights(),
          delivery: { source: "live", dataAsOf: null },
        },
      }),
    ).toBe(NOW)
  })

  test("a read of today is a time, an earlier read has its date", () => {
    expect(formatUpdatedAt("en", THIS_MORNING, NOW)).toBe("10:42 AM")
    expect(formatUpdatedAt("en", LAST_WEEK, NOW)).toBe("Dec 19, 2026, 10:42 AM")
  })
})
