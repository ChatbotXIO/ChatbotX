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
// The shortcut's lookup reaches the oRPC client, which a jsdom test cannot load.
vi.mock("@/features/conversations/components/post-filter-shortcut", () => ({
  PostFilterShortcut: () => <button data-testid="post-filter" type="button" />,
}))
const postState = vi.hoisted(() => ({
  createdAt: new Date("2026-11-20T08:00:00Z") as Date | string,
  hasPost: true,
  conversation: null as {
    id: string
    sourceId: string | null
    orderMarkedAt: Date | null
    contactInboxes: never[]
  } | null,
}))
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: () => ({
    activePost: postState.hasPost
      ? { createdAt: postState.createdAt, from: { name: "Page" } }
      : null,
    loadActivePost: vi.fn(),
    activeConversationId: "conv-1",
    conversations: postState.conversation ? [postState.conversation] : [],
  }),
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  postState.hasPost = true
  postState.conversation = null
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

describe("ConversationInfo comment thread controls", () => {
  const renderInfo = () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(<ConversationInfo />)
    })
    return container
  }
  const thread = (orderMarkedAt: Date | null) => ({
    id: "conv-1",
    sourceId: "post-9",
    orderMarkedAt,
    contactInboxes: [],
  })

  test("puts the post filter icon with the post of a comment thread", () => {
    postState.conversation = thread(null)
    const view = renderInfo()
    expect(view.querySelector('[data-testid="post-filter"]')).not.toBeNull()
    expect(view.textContent).not.toContain("inboxFilters.orderMark.label")
  })

  test("has no post filter icon on a direct conversation", () => {
    postState.conversation = { ...thread(null), sourceId: null }
    expect(renderInfo().querySelector('[data-testid="post-filter"]')).toBeNull()
  })

  test("shows a non-interactive mark on a marked thread", () => {
    postState.conversation = thread(new Date("2026-12-01T00:00:00Z"))
    const view = renderInfo()
    expect(view.textContent).toContain("inboxFilters.orderMark.label")
    expect(view.querySelectorAll("button")).toHaveLength(1)
  })

  test("keeps the mark and the filter icon when the post could not be loaded", () => {
    postState.hasPost = false
    postState.conversation = thread(new Date("2026-12-01T00:00:00Z"))
    const view = renderInfo()
    expect(view.textContent).toContain("inboxFilters.orderMark.label")
    expect(view.querySelector('[data-testid="post-filter"]')).not.toBeNull()
  })

  test("keeps the filter icon on an unmarked thread whose post could not be loaded", () => {
    postState.hasPost = false
    postState.conversation = thread(null)
    const view = renderInfo()
    expect(view.querySelector('[data-testid="post-filter"]')).not.toBeNull()
    expect(view.textContent).not.toContain("inboxFilters.orderMark.label")
  })

  test("renders nothing for a direct conversation without a post", () => {
    postState.hasPost = false
    postState.conversation = { ...thread(null), sourceId: null }
    expect(renderInfo().innerHTML).toBe("")
  })
})
