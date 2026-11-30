// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type QueryState = {
  data?: unknown
  isError: boolean
  isPending: boolean
  isSuccess: boolean
  refetch: () => void
}

const state = vi.hoisted(() => ({
  connections: {} as QueryState,
  destinations: {} as QueryState,
}))

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "" }),
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values?.network ? `${key}:${values.network}` : key,
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => state.connections,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {
      privateListChannelPostConnectionsAPI: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("@/features/social-posts/hooks/use-publish-destinations", () => ({
  usePublishDestinations: () => state.destinations,
}))
vi.mock(
  "@/features/social-accounts/hooks/use-publish-destinations-realtime-sync",
  () => ({ usePublishDestinationsRealtimeSync: () => undefined }),
)
vi.mock(
  "@/features/social-accounts/hooks/use-recheck-publish-permissions",
  () => ({ useRecheckPublishPermissions: () => undefined }),
)
vi.mock("@/features/social-accounts/components/connect-result-banner", () => ({
  ConnectResultBanner: () => null,
}))
vi.mock("@/features/social-accounts/components/tiktok-publishing-card", () => ({
  TikTokPublishingCard: () => null,
}))
vi.mock("@/features/social-accounts/components/connect-flow-button", () => ({
  ConnectFlowButton: () => <button type="button">CONNECT</button>,
}))
vi.mock("@/features/social-accounts/components/connect-page-row", () => ({
  ConnectPageRow: () => <li />,
}))
vi.mock("@/features/social-accounts/components/provider-avatar", () => ({
  ProviderAvatar: () => <span />,
  ProviderNetworkIcon: () => <span />,
}))

const { ConnectView } = await import(
  "@/features/social-accounts/components/connect-view"
)

const query = (overrides: Partial<QueryState>): QueryState => ({
  isError: false,
  isPending: false,
  isSuccess: false,
  refetch: vi.fn(),
  ...overrides,
})
const settled = (data: unknown) => query({ data, isSuccess: true })

describe("ConnectView loading", () => {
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

  const render = () =>
    act(() =>
      root.render(
        <ConnectView
          canManage
          connectableProviders={[]}
          creatableProviders={["facebook", "instagram", "threads", "tiktok"]}
          readOnly={false}
          workspaceId="7"
        />,
      ),
    )

  test("shows no network, and no 'none connected', while the destinations load", () => {
    state.destinations = query({ isPending: true })
    state.connections = settled({ items: [] })
    render()
    expect(container.textContent).not.toContain("noneConnected")
    expect(container.querySelectorAll("section")).toHaveLength(0)
  })

  test("shows no network while the connection states load", () => {
    state.destinations = settled({ items: [] })
    state.connections = query({ isPending: true })
    render()
    expect(container.textContent).not.toContain("noneConnected")
    expect(container.querySelectorAll("section")).toHaveLength(0)
  })

  test("shows no network when the destinations failed, only the retry", () => {
    state.destinations = query({ isError: true })
    state.connections = settled({ items: [] })
    render()
    expect(container.querySelectorAll("section")).toHaveLength(0)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })

  test("draws all four networks once both reads settled", () => {
    state.destinations = settled({ items: [] })
    state.connections = settled({ items: [] })
    render()
    expect(container.querySelectorAll("section")).toHaveLength(4)
  })
})
