import type { ChannelHealthItem } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  HealthCheckRow,
  HealthFactTile,
} from "@/features/inboxes/components/channel-health/health-item-row"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => `t:${key}`,
  useFormatter: () => ({
    number: (value: number) => value.toLocaleString("en-US"),
    dateTime: () => "formatted-date",
  }),
}))

const entry = (overrides: Partial<ChannelHealthItem>): ChannelHealthItem => ({
  key: "followers",
  status: null,
  value: null,
  detail: null,
  ...overrides,
})

describe("channel health values", () => {
  let container: HTMLDivElement
  let root: Root

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: React.ReactNode) => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() => root.render(node))
  }

  test("counts are grouped, a digits-only phone number is not", () => {
    render(
      <dl>
        <HealthFactTile entry={entry({ key: "followers", value: "12345" })} />
        <HealthFactTile
          entry={entry({ key: "phoneNumber", value: "84900000000" })}
        />
      </dl>,
    )

    expect(container.textContent).toContain("12,345")
    expect(container.textContent).toContain("84900000000")
  })

  test("a token row translates valid/invalid; the same word elsewhere is left as is", () => {
    render(
      <ul>
        <HealthCheckRow
          entry={entry({ key: "token", status: "ok", value: "valid" })}
        />
        <HealthCheckRow
          entry={entry({ key: "nameStatus", status: "ok", value: "valid" })}
        />
      </ul>,
    )

    const rows = Array.from(container.querySelectorAll("li"))
    expect(rows[0]?.textContent).toContain("t:tokenValid")
    expect(rows[1]?.textContent).not.toContain("t:tokenValid")
  })

  test("an unread API row shows a dash instead of disappearing", () => {
    render(
      <ul>
        <HealthCheckRow entry={entry({ key: "webhook", status: "unknown" })} />
      </ul>,
    )

    expect(container.textContent).toContain("—")
  })
})
