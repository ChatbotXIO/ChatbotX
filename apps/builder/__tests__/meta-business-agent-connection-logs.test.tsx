// @vitest-environment jsdom

import { describe, expect, test, vi } from "vitest"
import { harness, IDS } from "./meta-business-agent-connections.helpers"
import { state } from "./meta-business-agent-panel.mocks"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/select", async () =>
  (await import("./meta-business-agent-connections.helpers")).selectMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/sheet", async () =>
  (await import("./meta-business-agent-connections.helpers")).sheetMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { ConnectionErrorsSheet } = await import(
  "@/features/meta-business-agent/components/connection-errors-sheet"
)

type LogsOptions = {
  enabled: boolean
  input: { view: string; since: Date; includeStats?: string }
}
const options = () =>
  state.queryOptions["mba.getConnectorLogs"] as unknown as LogsOptions
const entry = (overrides: object = {}) => ({
  eventTime: "14:02",
  failureCode: "NOT_FOUND",
  toolName: "check_order",
  occurrences: 9,
  lastSeen: "14:02",
  errorMessage: null,
  truncated: false,
  ...overrides,
})
const STATS = {
  startCount: 312,
  successCount: 300,
  exceptionCount: 12,
  successRate: 0.96,
  averageLatencySeconds: 1,
  p95LatencySeconds: 2.4,
  p99LatencySeconds: 3,
  windowSeconds: 86_400,
}

describe("Connection logs sheet", () => {
  const h = harness()
  const show = (canManage = true) =>
    h.render(
      <ConnectionErrorsSheet
        canManage={canManage}
        connectorId="c1"
        connectorName="order_status"
        onOpenChange={vi.fn()}
        open
        {...IDS}
      />,
    )

  test("fetches nothing and renders nothing for a member", async () => {
    await show(false)
    expect(h.container.querySelector('[data-testid="sheet"]')).toBeNull()
    expect(options().enabled).toBe(false)
  })

  test("renders a skeleton only while loading", async () => {
    state.queries["mba.getConnectorLogs"] = { isPending: true }
    await show()
    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.text()).not.toContain("metaBusinessAgent.logs.empty")
  })

  test("shows the stats and failures grouped by cause with the lag note", async () => {
    state.queries["mba.getConnectorLogs"] = {
      data: { entries: [entry()], stats: STATS },
    }
    await show()
    expect(h.text()).toContain("312")
    expect(h.text()).toContain("96%")
    expect(h.text()).toContain('metaBusinessAgent.logs.seconds:{"value":2.4}')
    expect(h.text()).toContain("Not found")
    expect(h.text()).toContain('metaBusinessAgent.logs.times:{"count":9}')
    expect(h.text()).toContain("metaBusinessAgent.logs.lagNote")
    expect(options().input).toMatchObject({
      view: "summary",
      includeStats: "true",
    })
  })

  test("says there were no calls when the period is empty", async () => {
    state.queries["mba.getConnectorLogs"] = {
      data: { entries: [], stats: { ...STATS, startCount: 0 } },
    }
    await show()
    expect(h.text()).toContain("metaBusinessAgent.logs.empty")
  })

  test("shows no rate or latency when there were no calls", async () => {
    state.queries["mba.getConnectorLogs"] = {
      data: {
        entries: [],
        stats: {
          ...STATS,
          startCount: 0,
          successRate: 0,
          p95LatencySeconds: 0,
        },
      },
    }
    await show()
    expect(h.text()).not.toContain("0%")
    expect(h.text()).not.toContain("metaBusinessAgent.logs.seconds")
    expect(h.text().match(/—/g)).toHaveLength(2)
  })

  test("switches to the events view and notes a cut-short message", async () => {
    state.queries["mba.getConnectorLogs"] = {
      data: {
        entries: [entry({ truncated: true, errorMessage: "boom" })],
        stats: null,
      },
    }
    await show()
    await h.click(h.buttonByText("metaBusinessAgent.logs.events"))
    expect(options().input.view).toBe("events")
    expect(h.text()).toContain("boom")
    expect(h.text()).toContain("metaBusinessAgent.logs.truncated")
  })

  test("asks for 24 hours by default and never reaches past 7 days", async () => {
    state.queries["mba.getConnectorLogs"] = {
      data: { entries: [], stats: null },
    }
    await show()
    const dayMs = Date.now() - options().input.since.getTime()
    expect(Math.abs(dayMs - 86_400_000)).toBeLessThan(5000)
    await h.choose("metaBusinessAgent.logs.range", "week")
    const weekMs = Date.now() - options().input.since.getTime()
    expect(weekMs).toBeLessThan(7 * 86_400_000)
    expect(weekMs).toBeGreaterThan(6.9 * 86_400_000)
  })

  test("shows an error message when the logs fail to load", async () => {
    state.queries["mba.getConnectorLogs"] = {
      isError: true,
      error: new Error("x"),
    }
    await show()
    expect(h.container.querySelector('[role="alert"]')?.textContent).toBe(
      "messages.unknownError",
    )
  })
})
