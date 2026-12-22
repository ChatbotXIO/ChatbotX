import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import type { InboxAvatarResource } from "@/features/inboxes/schema/action"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join("|")}` : key,
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", { timeZone: "UTC", ...options }).format(
        value,
      ),
  }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
const toast = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast }))
// What the conversation list loads now: its funnel's channel.
const chatState = {
  filters: {} as { channel?: string },
  requestFunnelChannel: vi.fn(),
}
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof chatState) => unknown) =>
    selector(chatState),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    inboxesAPI: {
      listInboxAvatarsAuthenticatedAPI: { queryOptions: () => ({}) },
    },
  },
}))

const avatarState = { data: [] as InboxAvatarResource[] }
vi.mock("@tanstack/react-query", () => ({
  useQueries: ({
    combine,
  }: {
    combine: (results: { data: { data: InboxAvatarResource[] } }[]) => unknown
  }) => combine([{ data: { data: avatarState.data } }]),
}))

const { ConversationPageStrip } = await import(
  "@/features/conversations/components/conversation-page-strip"
)

const contactInbox = (inboxId: string, channel: string, name: string) => ({
  channel,
  id: `ci-${inboxId}`,
  inbox: { name },
  inboxId,
  lastMessageAt: new Date(Date.UTC(2026, 10, 20)),
})

const conversation = (
  contactInboxes: ReturnType<typeof contactInbox>[],
): ListConversationItemResource =>
  ({
    contactInboxes,
    id: "conv-1",
    messages: [],
  }) as unknown as ListConversationItemResource

describe("ConversationPageStrip page link", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  let urlUpdates: UrlUpdateEvent[] = []

  /** The strip reads and writes the funnel's Inbox filter in the URL. */
  const withUrl = (children: ReactNode, searchParams = "") => (
    <NuqsTestingAdapter
      onUrlUpdate={(event) => urlUpdates.push(event)}
      searchParams={searchParams}
    >
      {children}
    </NuqsTestingAdapter>
  )

  const render = (item: ListConversationItemResource, searchParams = "") =>
    act(() => {
      urlUpdates = []
      chatState.requestFunnelChannel.mockClear()
      root.render(
        withUrl(<ConversationPageStrip conversation={item} />, searchParams),
      )
    })

  const clickButtonByText = (scope: ParentNode | null, text: string) =>
    act(() => {
      Array.from(scope?.querySelectorAll("button") ?? [])
        .find((button) => button.textContent === text)
        ?.click()
    })

  const clickFilter = () =>
    act(() => {
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="inboxFilters.inboxShortcut.label"]',
        )
        ?.click()
    })

  test.each([
    ["24-hour", "00:00"],
    ["12-hour", "12:00 AM"],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    string,
  ])[])("shows the last message time in the workspace %s format", async (timeDisplayFormat, time) => {
    avatarState.data = []
    await act(() => {
      root.render(
        withUrl(
          <WorkspaceDisplaySettingsProvider
            timeDisplayFormat={timeDisplayFormat}
          >
            <ConversationPageStrip
              conversation={conversation([
                contactInbox("1", "messenger", "My Page"),
              ])}
            />
          </WorkspaceDisplaySettingsProvider>,
        ),
      )
    })

    expect(
      container.querySelector("time")?.textContent?.replaceAll("\u202f", " "),
    ).toBe(`11/20/2026, ${time}`)
  })

  test("a page with a URL opens on its network in a new tab", async () => {
    avatarState.data = [
      {
        avatar: null,
        inboxId: "1",
        profileUrl: "https://www.facebook.com/123",
        provider: "facebook",
      },
    ]
    await render(conversation([contactInbox("1", "messenger", "My Page")]))

    const link = container.querySelector("a")
    expect(link?.getAttribute("href")).toBe("https://www.facebook.com/123")
    expect(link?.getAttribute("target")).toBe("_blank")
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer")
    expect(link?.getAttribute("aria-label")).toBe(
      "composer.openProfile:My Page|Facebook",
    )
    expect(link?.textContent).toContain("My Page")
  })

  test("an Instagram page is labelled Instagram", async () => {
    avatarState.data = [
      {
        avatar: null,
        inboxId: "2",
        profileUrl: "https://www.instagram.com/shop",
        provider: "instagram",
      },
    ]
    await render(conversation([contactInbox("2", "instagram", "Shop IG")]))

    expect(container.querySelector("a")?.getAttribute("aria-label")).toBe(
      "composer.openProfile:Shop IG|Instagram",
    )
  })

  test("a page without a URL stays plain text", async () => {
    avatarState.data = [
      { avatar: null, inboxId: "1", profileUrl: null, provider: "facebook" },
    ]
    await render(conversation([contactInbox("1", "whatsapp", "Shop line")]))

    expect(container.querySelector("a")).toBeNull()
    expect(container.textContent).toContain("Shop line")
  })

  test("a non-web URL is never linked", async () => {
    avatarState.data = [
      {
        avatar: null,
        inboxId: "1",
        profileUrl: "javascript:alert(1)",
        provider: "facebook",
      },
    ]
    await render(conversation([contactInbox("1", "messenger", "My Page")]))

    expect(container.querySelector("a")).toBeNull()
  })

  test("the filter shortcut sets the inbox filter when none is chosen", async () => {
    avatarState.data = []
    await render(conversation([contactInbox("1", "whatsapp", "Shop line")]))

    await clickFilter()

    expect(urlUpdates.at(-1)?.searchParams.get("inboxIds")).toBe("1")
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })

  test("the filter shortcut asks before adding to other chosen inboxes, and keeps them", async () => {
    avatarState.data = []
    await render(
      conversation([contactInbox("1", "whatsapp", "Shop line")]),
      "?inboxIds=9",
    )

    await clickFilter()

    expect(urlUpdates).toHaveLength(0)
    const dialog = document.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain(
      "inboxFilters.inboxShortcut.confirmDescription:1|Shop line",
    )

    await clickButtonByText(dialog, "inboxFilters.inboxShortcut.confirm")

    expect(urlUpdates.at(-1)?.searchParams.get("inboxIds")).toBe("9,1")
  })

  test("the filter shortcut changes nothing when the inbox is already chosen", async () => {
    avatarState.data = []
    toast.info.mockClear()
    await render(
      conversation([contactInbox("1", "whatsapp", "Shop line")]),
      "?inboxIds=1",
    )

    await clickFilter()

    expect(urlUpdates).toHaveLength(0)
    expect(toast.info).toHaveBeenCalledWith(
      "inboxFilters.inboxShortcut.alreadyApplied",
    )
  })

  test("cancelling the warning keeps the inbox filter as it was", async () => {
    avatarState.data = []
    await render(
      conversation([contactInbox("1", "whatsapp", "Shop line")]),
      "?inboxIds=9",
    )

    await clickFilter()
    await clickButtonByText(
      document.querySelector('[role="alertdialog"]'),
      "actions.cancel",
    )

    expect(urlUpdates).toHaveLength(0)
  })

  test("a page folded into +N keeps its filter shortcut", async () => {
    avatarState.data = []
    await render(
      conversation([
        contactInbox("1", "whatsapp", "Page 1"),
        contactInbox("2", "zalo", "Page 2"),
        contactInbox("3", "messenger", "Page 3"),
        contactInbox("4", "instagram", "Page 4"),
      ]),
    )

    // The wide strip shows three pages and folds the fourth into "+1".
    await clickButtonByText(container, "morePages:1")
    const popup = document.querySelector('[role="dialog"]')
    expect(popup?.textContent).toContain("Page 4")
    expect(
      popup
        ?.querySelector(
          'button[aria-label^="inboxFilters.inboxShortcut.label"]',
        )
        ?.getAttribute("aria-label"),
    ).toBe("inboxFilters.inboxShortcut.label: Page 4")
    await act(() => {
      popup
        ?.querySelector<HTMLButtonElement>(
          'button[aria-label^="inboxFilters.inboxShortcut.label"]',
        )
        ?.click()
    })

    expect(urlUpdates.at(-1)?.searchParams.get("inboxIds")).toBe("4")
  })

  describe("the list narrowed to a channel", () => {
    afterEach(() => {
      chatState.filters = {}
    })

    test("an inbox of another channel switches the funnel to every channel", async () => {
      chatState.filters = { channel: "zalo" }
      await render(conversation([contactInbox("1", "whatsapp", "Shop line")]))

      await clickFilter()

      expect(chatState.requestFunnelChannel).toHaveBeenCalledWith("omnichannel")
      expect(urlUpdates.at(-1)?.searchParams.get("inboxIds")).toBe("1")
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })

    test("an inbox of that same channel keeps it", async () => {
      chatState.filters = { channel: "whatsapp" }
      await render(conversation([contactInbox("1", "whatsapp", "Shop line")]))

      await clickFilter()

      expect(chatState.requestFunnelChannel).not.toHaveBeenCalled()
      expect(urlUpdates.at(-1)?.searchParams.get("inboxIds")).toBe("1")
    })

    test("an inbox already chosen but hidden by the channel is shown by switching it", async () => {
      chatState.filters = { channel: "zalo" }
      toast.info.mockClear()
      await render(
        conversation([contactInbox("1", "whatsapp", "Shop line")]),
        "?inboxIds=1",
      )

      await clickFilter()

      expect(chatState.requestFunnelChannel).toHaveBeenCalledWith("omnichannel")
      expect(toast.info).not.toHaveBeenCalled()
    })
  })
})
