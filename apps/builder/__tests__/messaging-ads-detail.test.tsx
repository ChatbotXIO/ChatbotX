// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ box: vi.fn(() => null) }))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode
    href: string
  }) => <a href={href}>{children}</a>,
}))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@/features/inboxes/components/inbox-page-avatar", () => ({
  InboxPageAvatar: () => <span data-avatar />,
}))
vi.mock("@/features/ads-campaign/components/messaging-ads-box", () => ({
  MessagingAdsBox: mocks.box,
}))

const { MessagingAdsDetail } = await import(
  "@/features/ads-campaign/components/messaging-ads-detail"
)

const render = (status: "connected" | "reconnectRequired" | "notConnected") =>
  renderToStaticMarkup(
    <MessagingAdsDetail
      row={{
        kind: "clickToMessage",
        network: "meta",
        channel: "messenger",
        integrationId: "901",
        inboxId: "11",
        label: "Page A",
        status,
      }}
      workspaceId="1"
    />,
  )

describe("MessagingAdsDetail", () => {
  test("links back to the list, names the account and opens the report of its inbox", () => {
    const html = render("connected")

    expect(html).toContain('href="/space/1/ads/click-to-message"')
    expect(html).toContain("Page A")
    expect(html).toContain(
      "/space/1/ads/overview?channel=messenger&amp;inboxIds=11",
    )
  })

  test.each([
    ["connected", { connected: true, reconnectNeeded: false }],
    ["reconnectRequired", { connected: false, reconnectNeeded: true }],
    ["notConnected", { connected: false, reconnectNeeded: false }],
  ] as const)("a %s account gives the box that state", (status, state) => {
    render(status)

    expect(mocks.box).toHaveBeenLastCalledWith(
      expect.objectContaining({
        channel: "messenger",
        integrationId: "901",
        initialConnectionState: state,
      }),
      undefined,
    )
  })
})
