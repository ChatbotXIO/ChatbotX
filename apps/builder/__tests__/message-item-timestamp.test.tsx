import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MessageItem } from "@/features/messages/components/message-item"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", options).format(value),
  }),
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))

// See message-item-avatar.test.tsx: these pull `"use server"` modules into
// the browser preset. Both are irrelevant to the timestamp.
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
vi.mock("@/features/messages/components/whatsapp-call-card", () => ({
  WhatsappCallCard: () => <div data-slot="whatsapp-call-card">audioCall</div>,
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderComponent(ui: React.ReactElement) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(ui)
  })
  return container
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  container?.remove()
  container = null
  root = null
})

const TWENTY_FOUR_HOUR_CLOCK = /^\d{2}:\d{2}$/
const TWENTY_FOUR_HOUR_TOOLTIP = /^2024\/01\/01 \d{2}:\d{2}:\d{2}$/
const TWELVE_HOUR_CLOCK = /^\d{1,2}:\d{2}\s[AP]M$/
const TWELVE_HOUR_TOOLTIP = /^2024\/01\/01 \d{1,2}:\d{2}:\d{2}\s[AP]M$/

// Local time: the component renders in the browser zone, so the expected date holds in any TZ.
const CREATED_AT = new Date(2024, 0, 1, 14, 5, 9)

const makeMessage = (overrides: Partial<MessageResourceWithRelations> = {}) =>
  ({
    id: "msg-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    createdAt: CREATED_AT,
    messageType: "outgoing",
    type: "message",
    text: "Hello",
    deletedAt: null,
    attributes: null,
    contentAttributes: null,
    attachments: [],
    ...overrides,
  }) as unknown as MessageResourceWithRelations

describe("MessageItem timestamp", () => {
  test.each([
    "incoming",
    "outgoing",
  ] as const)("renders the %s message time as a hover-revealed <time> instead of a native title", (messageType) => {
    const el = renderComponent(
      <MessageItem message={makeMessage({ messageType })} />,
    )

    const time = el.querySelector("time")
    expect(time).not.toBeNull()
    expect(time?.getAttribute("dateTime")).toBe(CREATED_AT.toISOString())
    // Revealed by the bubble's hover/focus, not an OS tooltip with its own
    // delay.
    expect(time?.className).toContain("group-hover:opacity-100")
    expect(time?.className).toContain("group-focus-within:opacity-100")
    expect(el.querySelector("[title]")).toBeNull()
  })

  // `renderComponent` leaves the tooltip closed; its text is built by the same
  // call, so read it through the rendered node instead of opening a popup.
  const clockOf = (el: HTMLElement) =>
    el.querySelector("time")?.textContent?.replaceAll("\u202f", " ")

  test.each([
    ["24-hour", TWENTY_FOUR_HOUR_CLOCK],
    ["12-hour", TWELVE_HOUR_CLOCK],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    RegExp,
  ])[])("shows the bubble time in the workspace %s format", (timeDisplayFormat, expected) => {
    const el = renderComponent(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
        <MessageItem message={makeMessage()} />
      </WorkspaceDisplaySettingsProvider>,
    )

    expect(clockOf(el)).toMatch(expected)
  })

  test("renders 24-hour outside the workspace provider, as the guest webchat does", () => {
    const el = renderComponent(<MessageItem message={makeMessage()} />)

    expect(clockOf(el)).toMatch(TWENTY_FOUR_HOUR_CLOCK)
  })

  test.each([
    ["24-hour", TWENTY_FOUR_HOUR_TOOLTIP],
    ["12-hour", TWELVE_HOUR_TOOLTIP],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    RegExp,
  ])[])("keeps the full date and seconds in the %s tooltip", async (timeDisplayFormat, expected) => {
    const el = renderComponent(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
        <MessageItem message={makeMessage()} />
      </WorkspaceDisplaySettingsProvider>,
    )
    const trigger = el.querySelector("time") as HTMLElement
    await act(async () => {
      trigger.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
      trigger.focus()
      await Promise.resolve()
    })

    const tooltip = await vi.waitFor(() => {
      const node = document.querySelector("[data-slot='tooltip-content']")
      expect(node).not.toBeNull()
      return node
    })
    expect(tooltip?.textContent?.replaceAll("\u202f", " ")).toMatch(expected)
  })

  test("renders no timestamp on a full-width activity row", () => {
    const el = renderComponent(
      <MessageItem message={makeMessage({ messageType: "activity" })} />,
    )

    expect(el.querySelector("time")).toBeNull()
  })
})
