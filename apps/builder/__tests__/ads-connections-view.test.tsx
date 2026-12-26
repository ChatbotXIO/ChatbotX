// @vitest-environment jsdom

import type { ConnectionStatuses } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsConnectionsView } from "@/features/ads/components/ads-connections-view"

const mocks = vi.hoisted(() => ({
  listConnectionStatuses: vi.fn(),
  executed: [] as unknown[][],
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: ReactNode
    href: string
    className?: string
  }) => (
    <a className={className} href={href}>
      {children}
    </a>
  ),
}))
// `execute` records the bound action and runs `onSuccess`, like a finished action.
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: string,
    options?: { onSuccess?: (result: { data?: unknown }) => void },
  ) => ({
    execute: (...args: unknown[]) => {
      mocks.executed.push([action, ...args])
      options?.onSuccess?.({ data: undefined })
    },
    isPending: false,
  }),
}))
vi.mock("@/features/integration-facebook-ads/actions/connect.action", () => ({
  connectFacebookAds: { bind: () => "connect" },
}))
vi.mock(
  "@/features/integration-facebook-ads/actions/disconnect.action",
  () => ({
    disconnectFacebookAdsAction: { bind: () => "disconnect" },
  }),
)
vi.mock("@/features/integration-tiktok-ads/actions/connect.action", () => ({
  connectTiktokAds: { bind: () => "connect-tiktok" },
}))
vi.mock("@/features/integration-tiktok-ads/actions/disconnect.action", () => ({
  disconnectTiktokAdsAction: { bind: () => "disconnect-tiktok" },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      listConnectionStatuses: mocks.listConnectionStatuses,
      // Sync is switched off here, so a card's sync line is that one notice.
      getSyncHealth: () =>
        Promise.resolve({
          enabled: false,
          networks: [],
          networkStatuses: ["meta", "google", "tiktok"].map((network) => ({
            network,
            syncStatus: "switchedOff",
            discovery: {
              status: "notStarted",
              lastAttemptAt: null,
              lastCompletedAt: null,
              lastErrorCategory: null,
              nextAttemptAt: null,
            },
          })),
          nextAllowedRediscoveryAt: null,
          accounts: [],
        }),
    },
  },
}))

const ITEMS: ConnectionStatuses["items"] = [
  { kind: "adsWide", network: "meta", label: "Acme Ads", status: "connected" },
  {
    kind: "clickToMessage",
    network: "meta",
    channel: "messenger",
    integrationId: "11",
    inboxId: "21",
    label: "Acme Page",
    status: "reconnectRequired",
  },
  {
    kind: "googleAds",
    network: "google",
    label: null,
    status: "notConnected",
  },
]
const withAdsWide = (
  status: "connected" | "reconnectRequired" | "notConnected",
) => ITEMS.map((item) => (item.kind === "adsWide" ? { ...item, status } : item))

describe("AdsConnectionsView", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.listConnectionStatuses.mockReset()
    mocks.executed.length = 0
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      items: ITEMS,
    })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (canManage: boolean) => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsConnectionsView canManage={canManage} workspaceId="ws-1" />
        </QueryClientProvider>,
      )
    })
  }
  const settled = (text: string) =>
    vi.waitFor(() => expect(container.textContent).toContain(text))
  const control = (label: string, scope: ParentNode = container) =>
    Array.from(scope.querySelectorAll("button, a")).find(
      (element) => element.textContent?.trim() === label,
    ) as HTMLElement | undefined
  const click = (element: HTMLElement | undefined) =>
    act(() => element?.click())

  test("shows skeletons only while loading", () => {
    mocks.listConnectionStatuses.mockReturnValue(new Promise(() => undefined))

    render(true)

    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.textContent).not.toContain("ads.connections.kinds")
    expect(container.textContent).not.toContain("messages.errorLoadingData")
  })

  test("renders the Meta Ads and Google Ads cards only, with their status badges", async () => {
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    expect(container.textContent).toContain(
      "ads.connections.kinds.adsWide.title",
    )
    expect(container.textContent).toContain(
      "ads.connections.kinds.googleAds.title",
    )
    // Click-to-Message accounts have their own list; Conversions API its own section.
    expect(container.textContent).not.toContain(
      "ads.connections.kinds.clickToMessage",
    )
    expect(container.textContent).not.toContain("Acme Page")
    expect(container.textContent).toContain("ads.connections.status.connected")
    expect(container.textContent).toContain(
      "ads.connections.status.notConnected",
    )
  })

  test("a member with ads gets Connect/Disconnect inline and a link to the Google Ads page", async () => {
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    expect(
      Array.from(container.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["/space/ws-1/ads/connections/google-ads"])
    expect(control("actions.disconnect")).toBeDefined()
  })

  test("a view-only member sees the states and the ask-an-admin line, with no buttons and no links", async () => {
    render(false)
    await settled("ads.connections.kinds.googleAds.title")

    expect(container.textContent).toContain("ads.connections.askSuperAdmin")
    expect(container.querySelector("button")).toBeNull()
    expect(container.querySelector("a")).toBeNull()
  })

  test("a member who manages does not see the ask line", async () => {
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    expect(container.textContent).not.toContain("ads.connections.askSuperAdmin")
  })

  test("Connect starts the Ads-wide flow and returns to this page", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      items: withAdsWide("notConnected"),
    })
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    click(control("actions.connect"))

    expect(mocks.executed).toEqual([["connect", "adsConnections"]])
    expect(control("actions.disconnect")).toBeUndefined()
  })

  test("a connection that needs reconnecting offers Reconnect and Disconnect", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      items: withAdsWide("reconnectRequired"),
    })
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    click(control("ads.overview.actions.reconnect"))

    expect(mocks.executed).toEqual([["connect", "adsConnections"]])
    expect(control("actions.disconnect")).toBeDefined()
  })

  test("Disconnect asks for confirmation and only the confirm button disconnects", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    render(true)
    await settled("ads.connections.kinds.googleAds.title")

    click(control("actions.disconnect"))
    expect(mocks.executed).toEqual([])
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain(
      "ads.connections.disconnect.description",
    )

    click(control("actions.cancel", document.body))
    expect(mocks.executed).toEqual([])

    click(control("actions.disconnect"))
    click(
      control(
        "actions.disconnect",
        document.body.querySelector('[role="dialog"]') as HTMLElement,
      ),
    )

    expect(mocks.executed).toEqual([["disconnect"]])
    expect(invalidate).toHaveBeenCalled()
  })

  test("a failed load shows the error and Retry reloads", async () => {
    mocks.listConnectionStatuses.mockRejectedValueOnce(new Error("boom"))
    render(true)
    await settled("messages.errorLoadingData")
    expect(container.textContent).not.toContain("ads.connections.kinds")

    click(control("actions.retry"))

    await settled("ads.connections.kinds.googleAds.title")
    expect(container.textContent).not.toContain("messages.errorLoadingData")
    expect(mocks.listConnectionStatuses).toHaveBeenCalledTimes(2)
  })
  test("one connection kind the server could not read is named with a retry, and the other cards stay", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: ["tiktokAds"],
      items: ITEMS,
    })
    render(true)
    await settled("ads.connections.unavailable")
    expect(container.textContent).toContain(
      "ads.connections.kinds.adsWide.title",
    )
    expect(container.textContent).toContain(
      "ads.connections.kinds.googleAds.title",
    )
    click(control("actions.retry"))
    await vi.waitFor(() =>
      expect(mocks.listConnectionStatuses).toHaveBeenCalledTimes(2),
    )
  })

  test("a workspace with only Click-to-Message connections still sees Meta's sync on the Meta Ads card", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      // Ads-wide not connected; one Click-to-Message connection (reconnect required).
      items: withAdsWide("notConnected"),
    })
    render(true)
    await settled("ads.connections.sync.network.switchedOff")
  })

  test("hidden Meta with only a Click-to-Message connection: Meta's sync gets its own card, with no Ads-wide controls", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      // The server drops the absent Ads-wide connection of a hidden network.
      items: ITEMS.filter((item) => item.kind === "clickToMessage"),
    })
    render(true)
    await settled("ads.connections.sync.networkCard.description")
    // The hidden network's brand never comes back as the card's title.
    expect(container.textContent).not.toContain(
      "ads.connections.kinds.adsWide.title",
    )
    expect(container.textContent).toContain("ads.nav.clickToMessage")
    expect(container.textContent).toContain(
      "ads.connections.sync.network.switchedOff",
    )
    expect(control("actions.connect")).toBeUndefined()
    expect(control("actions.disconnect")).toBeUndefined()
  })

  test("a network with its own card never gets a second sync card", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      items: withAdsWide("notConnected"),
    })
    render(true)
    await settled("ads.connections.sync.network.switchedOff")
    expect(container.textContent).not.toContain(
      "ads.connections.sync.networkCard.description",
    )
  })

  test("a connection that needs a reconnect keeps its sync lines", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({
      unavailableKinds: [],
      items: withAdsWide("reconnectRequired"),
    })
    render(true)
    await settled("ads.connections.sync.network.switchedOff")
  })

  describe("TikTok Ads card", () => {
    const tiktok = (
      status: "connected" | "notConnected",
      advertisers: { advertiserId: string; name: string }[] = [],
    ): ConnectionStatuses["items"][number] => ({
      kind: "tiktokAds",
      network: "tiktok",
      label: advertisers[0]?.name ?? null,
      status,
      capability: "pending",
      advertisers,
    })
    const withTiktok = (item: ConnectionStatuses["items"][number]) => ({
      unavailableKinds: [],
      items: [...ITEMS, item],
    })

    test("a not connected card offers Connect, which starts the TikTok action with no argument", async () => {
      mocks.listConnectionStatuses.mockResolvedValue(
        withTiktok(tiktok("notConnected")),
      )
      render(true)
      await settled("ads.connections.kinds.tiktokAds.title")

      const card = Array.from(container.querySelectorAll("div")).find(
        (element) =>
          element.textContent?.includes(
            "ads.connections.kinds.tiktokAds.title",
          ) && element.querySelector("button"),
      ) as HTMLElement
      click(control("actions.connect", card))

      expect(mocks.executed).toEqual([["connect-tiktok"]])
    })

    test("a connected card lists the advertisers (five, then +N) and disconnects only after the confirm dialog", async () => {
      const advertisers = Array.from({ length: 7 }, (_, index) => ({
        advertiserId: `${index}`,
        name: `Shop ${index}`,
      }))
      mocks.listConnectionStatuses.mockResolvedValue({
        unavailableKinds: [],
        items: [tiktok("connected", advertisers)],
      })
      render(true)
      await settled("ads.connections.kinds.tiktokAds.title")

      expect(container.textContent).toContain("Shop 4")
      expect(container.textContent).not.toContain("Shop 5")
      expect(container.textContent).toContain("ads.connections.tiktokAds.more")

      click(control("actions.disconnect"))
      expect(mocks.executed).toEqual([])
      const dialog = document.body.querySelector(
        '[role="dialog"]',
      ) as HTMLElement
      expect(dialog.textContent).toContain(
        "ads.connections.tiktokAds.disconnectDescription",
      )
      click(control("actions.disconnect", dialog))

      expect(mocks.executed).toEqual([["disconnect-tiktok"]])
    })

    test("a view-only member gets no TikTok control", async () => {
      mocks.listConnectionStatuses.mockResolvedValue(
        withTiktok(tiktok("notConnected")),
      )
      render(false)
      await settled("ads.connections.kinds.tiktokAds.title")

      expect(container.querySelector("button")).toBeNull()
    })
  })
})
