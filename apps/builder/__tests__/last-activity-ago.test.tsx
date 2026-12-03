// @vitest-environment jsdom

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { LastActivityAgo } from "@/features/conversations/components/last-activity-ago"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", { timeZone: "UTC", ...options }).format(
        value,
      ),
  }),
}))
vi.mock("@/hooks/use-now", () => ({
  useNow: () => new Date("2026-11-20T10:00:00Z").getTime(),
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

describe("LastActivityAgo tooltip", () => {
  test.each([
    ["24-hour", "Nov 20, 2026, 08:00"],
    ["12-hour", "Nov 20, 2026, 8:00 AM"],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    string,
  ])[])("shows the exact time in the workspace %s format and keeps the relative label", (timeDisplayFormat, title) => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(
        <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
          <LastActivityAgo at="2026-11-20T08:00:00Z" />
        </WorkspaceDisplaySettingsProvider>,
      )
    })

    const time = container.querySelector("time")
    expect(time?.getAttribute("title")?.replaceAll(" ", " ")).toBe(title)
    expect(time?.textContent).toContain("messages.timeAgo.hours")
  })
})
