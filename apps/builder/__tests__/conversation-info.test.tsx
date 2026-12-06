// @vitest-environment jsdom

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ConversationInfo } from "@/features/conversations/components/conversation-info"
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
// The stub formatter defaults to UTC (next-intl without a cookie); the browser
// zone (Tokyo, +9) must win, so 08:00 UTC reads 17:00.
vi.mock("@/features/contact-filter/lib/timezone", () => ({
  getBrowserTimezone: () => "Asia/Tokyo",
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
const postState = vi.hoisted(() => ({
  createdAt: new Date("2026-11-20T08:00:00Z") as Date | string,
}))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: () => ({
    activePost: {
      createdAt: postState.createdAt,
      from: { name: "Page" },
    },
    loadActivePost: vi.fn(),
    activeConversationId: "conv-1",
    conversations: [],
  }),
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

describe("ConversationInfo post date", () => {
  test("renders no date for an unparsable createdAt", () => {
    postState.createdAt = "garbage"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(<ConversationInfo />)
    })

    expect(container.textContent).toContain("Page")
    expect(container.textContent).not.toContain("Invalid")
    expect(container.querySelector("span.text-muted-foreground")).toBeNull()
    postState.createdAt = new Date("2026-11-20T08:00:00Z")
  })

  test.each([
    ["24-hour", "11/20/2026, 17:00"],
    ["12-hour", "11/20/2026, 5:00 PM"],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    string,
  ])[])("shows when the post was created in the workspace %s format", (timeDisplayFormat, expected) => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(
        <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
          <ConversationInfo />
        </WorkspaceDisplaySettingsProvider>,
      )
    })

    expect(container.textContent?.replaceAll(" ", " ")).toContain(expected)
  })
})
