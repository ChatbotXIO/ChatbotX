// @vitest-environment jsdom

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ThreadControlContextCard } from "@/features/messages/components/thread-control-context-card"
import type { ThreadControlContextCard as ThreadControlContextCardData } from "@/features/messages/lib/thread-control-content"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", options).format(value),
  }),
}))

const TWENTY_FOUR_HOUR_CLOCK = /^\d{2}:\d{2}$/
const TWELVE_HOUR_CLOCK = /^\d{1,2}:\d{2}\s[AP]M$/

const data = {
  context: {
    type: "history",
    items: [{ sender: "user", text: "Hello", timestamp: "1726170122" }],
  },
} as unknown as ThreadControlContextCardData

let container: HTMLDivElement | null = null
let root: Root | null = null

const renderCard = (timeDisplayFormat: TimeDisplayFormat) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
        <ThreadControlContextCard data={data} />
      </WorkspaceDisplaySettingsProvider>,
    )
  })
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

describe("ThreadControlContextCard history time", () => {
  test.each([
    ["24-hour", TWENTY_FOUR_HOUR_CLOCK],
    ["12-hour", TWELVE_HOUR_CLOCK],
  ] as const)("shows each history line's time in the workspace %s format", (timeDisplayFormat, expected) => {
    const el = renderCard(timeDisplayFormat)

    const time = el.querySelector("li span.text-xs")?.textContent
    expect(time?.replaceAll(" ", " ")).toMatch(expected)
  })
})
