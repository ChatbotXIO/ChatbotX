// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connect: vi.fn(async () => undefined),
  disconnect: vi.fn(async () => undefined),
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}|${Object.values(values).join("|")}` : key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { data: [] }, isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: { kind: string }) => ({
    executeAsync: action.kind === "connect" ? mocks.connect : mocks.disconnect,
    isPending: false,
  }),
}))
vi.mock("@/lib/orpc/orpc", () => ({ client: {} }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsCampaignAPI: {
      listMessagingAds: {
        queryOptions: () => ({}),
        key: () => ["list"],
      },
      getMessagingAdsInsights: { key: () => ["insights"] },
    },
  },
}))
vi.mock("@/features/ads-campaign/actions/connect.action", () => ({
  connectMessagingAdsAction: { bind: () => ({ kind: "connect" }) },
  connectPartnershipAdsAction: { bind: () => ({ kind: "partnership" }) },
}))
vi.mock("@/features/ads-campaign/actions/disconnect.action", () => ({
  disconnectMessagingAdsAction: { bind: () => ({ kind: "disconnect" }) },
}))
vi.mock("@/features/ads-campaign/components/campaign-list-table", () => ({
  CampaignListTable: () => <span data-table />,
}))
vi.mock(
  "@/features/ads-campaign/components/create-ad-wizard/create-ad-wizard-dialog",
  () => ({ CreateAdWizardDialog: () => null }),
)
vi.mock("@/features/common/components/disconnect-integration-dialog", () => ({
  DisconnectIntegrationDialog: ({
    featureLabel,
    open,
  }: {
    featureLabel: string
    open: boolean
  }) => (open ? <div data-disconnect-dialog>{featureLabel}</div> : null),
}))
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({ children }: { children: ReactNode }) => children,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ children }: { children: ReactNode }) => children,
  SelectTrigger: ({ children }: { children: ReactNode }) => children,
  SelectValue: () => null,
}))

const { MessagingAdsBox } = await import(
  "@/features/ads-campaign/components/messaging-ads-box"
)

let container: HTMLDivElement
let root: Root
const render = (props: { connected: boolean; reconnectNeeded: boolean }) =>
  act(() => {
    root.render(
      <MessagingAdsBox
        channel="messenger"
        initialConnectionState={{
          connected: props.connected,
          reconnectNeeded: props.reconnectNeeded,
        }}
        integrationId="im-1"
        workspaceId="ws-1"
      />,
    )
  })
const buttonTexts = () =>
  Array.from(container.querySelectorAll("button")).map(
    (button) => button.textContent,
  )

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("Click to Message Ads box — connect and disconnect (the page already requires `ads`)", () => {
  test("Disconnect opens the confirmation dialog, which names the connection", () => {
    render({ connected: true, reconnectNeeded: false })

    expect(container.querySelector("[data-disconnect-dialog]")).toBeNull()
    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "actions.disconnect")
        ?.click(),
    )

    expect(
      container.querySelector("[data-disconnect-dialog]")?.textContent,
    ).toBe(
      "ads.connections.joinedLabel|clickToMessageAds.title|fields.messenger.label",
    )
    expect(mocks.disconnect).not.toHaveBeenCalled()
  })

  test("a connected box offers Create and the ads list", () => {
    render({ connected: true, reconnectNeeded: false })

    expect(buttonTexts()).toContain("adsCampaign.createCta")
    expect(container.querySelector("[data-table]")).not.toBeNull()
  })

  test("Connect shows when nothing is connected", () => {
    render({ connected: false, reconnectNeeded: false })

    expect(buttonTexts()).toContain("adsCampaign.box.connectCta")
  })

  test("a connection that needs a reconnect offers Reconnect and Disconnect, not Create", () => {
    render({ connected: false, reconnectNeeded: true })

    expect(buttonTexts()).toEqual([
      "actions.disconnect",
      "adsCampaign.box.reconnectCta",
    ])
  })
})
