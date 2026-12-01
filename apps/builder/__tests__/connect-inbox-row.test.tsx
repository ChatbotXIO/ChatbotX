// @vitest-environment jsdom

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/features/social-accounts/components/connect-flow-button", () => ({
  ConnectFlowButton: () => <button type="button">CONNECT_FLOW</button>,
}))
vi.mock("@/features/social-accounts/components/reconnect-button", () => ({
  ReconnectButton: (props: { integrationId: string; provider: string }) => (
    <button type="button">
      RECONNECT:{props.provider}:{props.integrationId}
    </button>
  ),
}))
vi.mock("@/features/social-accounts/components/provider-avatar", () => ({
  ProviderAvatar: () => <span />,
}))

const { ConnectInboxRow } = await import(
  "@/features/social-accounts/components/connect-inbox-row"
)

describe("ConnectInboxRow reconnect", () => {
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

  const render = (provider: SocialProvider, integrationId: string | null) =>
    act(() =>
      root.render(
        <ConnectInboxRow
          canReconnect
          inbox={{
            id: "1",
            integrationId,
            name: "Shop",
            state: "needsReauthorization",
          }}
          provider={provider}
          workspaceId="7"
        />,
      ),
    )

  test("an inbox network reconnects through the inbox's own integration", () => {
    render("instagram", "42")
    expect(container.textContent).toContain("RECONNECT:instagram:42")
    expect(container.textContent).not.toContain("CONNECT_FLOW")
  })

  test("TikTok, which has no inbox reconnect action, uses the connect flow", () => {
    render("tiktok", "42")
    expect(container.textContent).toContain("CONNECT_FLOW")
  })

  test("an inbox with no integration row falls back to the connect flow", () => {
    render("instagram", null)
    expect(container.textContent).toContain("CONNECT_FLOW")
  })
})
