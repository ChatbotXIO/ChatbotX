// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, Suspense } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock("@/hooks/use-channel-connect-error", () => ({
  useChannelConnectError: vi.fn(),
}))
vi.mock("@/hooks/use-channel-reconnect-result", () => ({
  useChannelReconnectResult: vi.fn(),
}))
vi.mock("@/components/token-refresh-error-icon", () => ({
  TokenRefreshErrorIcon: () => null,
}))
vi.mock("@/features/inboxes/components/add-channel-button", () => ({
  AddChannelButton: () => <span data-testid="add-channel" />,
}))
vi.mock(
  "@/features/inboxes/components/channel-health/channel-health-sheet",
  () => ({ ChannelHealthSheet: () => null }),
)
vi.mock("@/features/inboxes/components/inbox-contact-count", () => ({
  InboxContactCountCell: () => null,
}))
vi.mock(
  "../src/features/integration-messenger/components/messenger-disconnect",
  () => ({ MessengerDisconnect: () => null }),
)
vi.mock(
  "../src/features/integration-messenger/components/messenger-token-actions",
  () => ({
    MessengerTokenActions: () => null,
    UPDATE_TOKEN_PARAM: "updateToken",
  }),
)
vi.mock("../src/features/channel-connect/lib/registry", () => ({
  CONNECT_CHANNEL_REGISTRY: { messenger: { manualTokenConnect: {} } },
}))

const { MessengerManage } = await import(
  "../src/features/integration-messenger/messenger-manage"
)

describe("MessengerManage for an account with no Messenger OAuth credential", () => {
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

  test("still lists its pages and the add button", async () => {
    const promises = Promise.resolve([
      {
        data: [
          {
            id: "1",
            inboxId: "10",
            name: "Acme Shoes",
            tokenRefreshError: null,
            connectedWith: "system_user",
          },
        ],
      },
    ]) as never

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <Suspense fallback={null}>
            <MessengerManage isEnabled promises={promises} workspaceId="ws-1" />
          </Suspense>
        </NextIntlClientProvider>,
      )
      await promises
    })

    expect(container.textContent).toContain("Acme Shoes")
    expect(
      container.querySelector('[data-testid="add-channel"]'),
    ).not.toBeNull()
    expect(container.textContent).not.toContain(
      messages.messages.needToAddSettings,
    )
  })
})

describe("MessengerManage when Messenger cannot be connected", () => {
  test("shows the settings notice and no connect UI", async () => {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const promises = Promise.resolve([{ data: [] }]) as never

    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <Suspense fallback={null}>
            <MessengerManage
              isEnabled={false}
              promises={promises}
              workspaceId="ws-1"
            />
          </Suspense>
        </NextIntlClientProvider>,
      )
      await promises
    })

    expect(container.textContent).toContain(messages.messages.needToAddSettings)
    expect(container.querySelector('[data-testid="add-channel"]')).toBeNull()
    act(() => root.unmount())
    container.remove()
  })
})
