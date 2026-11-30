// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { InboxNetworkGroup } from "@/features/social-accounts/lib/connections"

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "FORMATTED_TIME" }),
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values?.network ? `${key}:${values.network}` : key,
}))
vi.mock("@/features/social-accounts/components/connect-page-row", () => ({
  ConnectPageRow: () => <li>PAGE_ROW</li>,
}))
vi.mock("@/features/social-accounts/components/provider-avatar", () => ({
  ProviderAvatar: () => <span />,
  ProviderNetworkIcon: () => <span />,
}))
vi.mock(
  "@/features/integration-instagram/components/add-instagram-dialog",
  () => ({
    AddInstagramDialog: () => <div data-testid="instagram-dialog" />,
  }),
)

const { ConnectNetworkSection } = await import(
  "@/features/social-accounts/components/connect-network-section"
)

const group = (
  overrides: Partial<InboxNetworkGroup> = {},
): InboxNetworkGroup => ({
  connections: [],
  destinations: [],
  provider: "tiktok",
  truncated: false,
  ...overrides,
})

describe("ConnectNetworkSection", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (
    value: InboxNetworkGroup,
    options: {
      canManage?: boolean
      creatable?: boolean
      readOnly?: boolean
    } = {},
  ) =>
    act(() =>
      root.render(
        <ConnectNetworkSection
          canConnect={
            (options.canManage ?? true) &&
            !(options.readOnly ?? false) &&
            (options.creatable ?? true)
          }
          canManage={options.canManage ?? true}
          group={value}
          readOnly={options.readOnly ?? false}
          workspaceId="7"
        />,
      ),
    )

  const link = (name: string) =>
    Array.from(container.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.includes(name),
    )

  test("an empty network says so and offers Connect through the channel create page", () => {
    render(group())
    expect(container.textContent).toContain(
      "posts.connect.noneConnected:TikTok",
    )
    expect(
      link("posts.connect.connectNetwork:TikTok")?.getAttribute("href"),
    ).toBe("/channels/create?channel=tiktok&workspaceId=7")
  })

  test("a disconnected inbox shows its state and Reconnect with the same address", () => {
    render(
      group({
        connections: [{ id: "t-1", name: "Shop", state: "disconnected" }],
      }),
    )
    expect(container.textContent).toContain("Shop")
    expect(container.textContent).toContain("posts.connect.status.disconnected")
    expect(link("posts.connect.reconnect")?.getAttribute("href")).toBe(
      "/channels/create?channel=tiktok&workspaceId=7",
    )
  })

  test("a connected inbox has no Reconnect", () => {
    render(
      group({ connections: [{ id: "t-1", name: "Shop", state: "connected" }] }),
    )
    expect(link("posts.connect.reconnect")).toBeUndefined()
  })

  test("an inbox that needs reauthorization is marked and can be reconnected", () => {
    render(
      group({
        connections: [
          { id: "t-1", name: "Shop", state: "needsReauthorization" },
        ],
      }),
    )
    expect(container.textContent).toContain("posts.connect.status.needsReauth")
    expect(link("posts.connect.reconnect")).toBeDefined()
  })

  test.each([
    ["a member who cannot manage", { canManage: false }],
    ["a blocked (read-only) workspace", { readOnly: true }],
    ["a channel the tenant hides", { creatable: false }],
  ])("%s gets no Connect or Reconnect", (_name, options) => {
    render(
      group({
        connections: [{ id: "t-1", name: "Shop", state: "disconnected" }],
      }),
      options,
    )
    expect(container.querySelectorAll("a")).toHaveLength(0)
    // The already-connected inbox stays visible.
    expect(container.textContent).toContain("Shop")
  })

  test("TikTok explains inbox versus publishing", () => {
    render(group())
    expect(container.textContent).toContain("posts.connect.tiktokInboxHint")
  })

  test("when the connection states could not be read, an empty network is not claimed empty", () => {
    const onRetry = vi.fn()
    act(() =>
      root.render(
        <ConnectNetworkSection
          canConnect
          canManage
          group={group()}
          onRetryConnections={onRetry}
          readOnly={false}
          workspaceId="7"
        />,
      ),
    )
    expect(container.textContent).not.toContain("posts.connect.noneConnected")
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.retry",
    )
    act(() => retry?.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  test("Instagram opens its login dialog instead of a link", () => {
    render(group({ provider: "instagram" }))
    expect(container.querySelectorAll("a")).toHaveLength(0)
    const button = Array.from(container.querySelectorAll("button")).find(
      (item) => item.textContent?.includes("posts.connect.connectNetwork"),
    )
    expect(
      container.querySelector('[data-testid="instagram-dialog"]'),
    ).toBeNull()
    act(() => button?.click())
    expect(
      container.querySelector('[data-testid="instagram-dialog"]'),
    ).not.toBeNull()
  })

  test("Facebook, Threads and TikTok publish rows come from the page rows, not the inbox rows", () => {
    render(
      group({
        destinations: [
          {
            avatar: null,
            contentTypes: ["text"],
            externalId: "e",
            id: "d-1",
            inboxId: "i-1",
            integrationId: "int-1",
            missingScopes: [],
            name: "Page",
            pausedUntil: null,
            pauseReason: null,
            profileUrl: null,
            provider: "facebook",
            socialAccountId: null,
            state: "ready",
            viaFacebook: false,
          },
        ],
        provider: "facebook",
      }),
    )
    expect(container.textContent).toContain("PAGE_ROW")
    expect(container.textContent).not.toContain("noneConnected")
  })
})
