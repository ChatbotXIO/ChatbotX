// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, test, vi } from "vitest"
import { AdsPrintFilterSummary } from "@/features/ads/components/ads-print-filter-summary"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const INBOXES = [
  { id: "1", name: "Shop page", channel: "messenger" },
  { id: "2", name: "Other", channel: "messenger" },
]

const textOf = (element: React.ReactElement): string => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement("div")
  const root = createRoot(container)
  act(() => root.render(element))
  const text =
    container.querySelector('[data-testid="ads-print-summary"]')?.textContent ??
    ""
  act(() => root.unmount())
  return text
}

describe("AdsPrintFilterSummary", () => {
  test("states the filters the printed sheet shows, since Print leaves the controls off", () => {
    expect(
      textOf(
        <AdsPrintFilterSummary
          channel={null}
          inboxIds={["1"]}
          inboxOptions={INBOXES}
          level="Ads"
          network="meta"
          range={{ from: "2026-12-01", to: "2026-12-07" }}
          search="sale"
        />,
      ),
    ).toBe(
      "ads.output.printSummary.dates: 2026-12-01 – 2026-12-07 · ads.attributed.levels.label: Ads · ads.time.filters.network: Meta · ads.analytics.channelFilter.label: ads.analytics.channelFilter.allChannels · ads.analytics.inboxFilter.label: Shop page · ads.output.printSummary.search: sale",
    )
  })

  test("all networks and all inboxes when none is picked; no level or search on the Time tab", () => {
    expect(
      textOf(
        <AdsPrintFilterSummary
          channel={null}
          inboxIds={[]}
          inboxOptions={INBOXES}
          network={null}
          range={{ from: "2026-12-01", to: "2026-12-01" }}
        />,
      ),
    ).toBe(
      "ads.output.printSummary.dates: 2026-12-01 – 2026-12-01 · ads.time.filters.network: ads.time.filters.allNetworks · ads.analytics.channelFilter.label: ads.analytics.channelFilter.allChannels · ads.analytics.inboxFilter.label: ads.output.printSummary.allInboxes",
    )
  })

  test("the Ads tab adds the ad account and the status", () => {
    const summary = (
      props: Partial<React.ComponentProps<typeof AdsPrintFilterSummary>>,
    ) =>
      textOf(
        <AdsPrintFilterSummary
          channel={null}
          inboxIds={[]}
          inboxOptions={INBOXES}
          network={null}
          range={{ from: "2026-12-01", to: "2026-12-07" }}
          {...props}
        />,
      )

    expect(summary({ adAccount: null, status: "allButDeleted" })).toContain(
      "ads.campaigns.filters.account: ads.campaigns.filters.allAccounts · ads.campaigns.filters.status: ads.performance.statusFilter.all · ads.analytics.channelFilter.label",
    )
    expect(summary({ adAccount: "Rio", status: "on" })).toContain(
      "ads.campaigns.filters.account: Rio · ads.campaigns.filters.status: ads.attributed.statusFilter.on",
    )
    expect(summary({ adAccount: "act_99", status: "deleted" })).toContain(
      "ads.campaigns.filters.account: act_99 · ads.campaigns.filters.status: ads.performance.status.deleted",
    )
    expect(summary({ status: "off" })).toContain(
      "ads.campaigns.filters.status: ads.attributed.statusFilter.off",
    )
    expect(summary({ status: "all" })).toContain(
      "ads.campaigns.filters.status: ads.attributed.statusFilter.all",
    )
    expect(summary({})).not.toContain("ads.campaigns.filters")
  })
})
