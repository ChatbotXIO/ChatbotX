import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const state = vi.hoisted(() => ({
  signals: {
    items: [] as unknown[],
    nextCursor: null,
    setup: null as unknown,
  },
  destinations: [] as unknown[],
  retry: vi.fn(),
  save: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      key: () => ["ads"],
      listLeadSignals: {
        queryOptions: () => ({
          queryKey: ["ads", "listLeadSignals"],
          queryFn: () => state.signals,
        }),
      },
      listLeadSignalDestinations: {
        queryOptions: () => ({
          queryKey: ["ads", "listLeadSignalDestinations"],
          queryFn: () => ({ destinations: state.destinations }),
        }),
      },
      retryLeadSignal: {
        mutationOptions: () => ({ mutationFn: state.retry }),
      },
      setLeadSignalDestination: {
        mutationOptions: () => ({ mutationFn: state.save }),
      },
      testLeadSignalDestination: {
        mutationOptions: () => ({ mutationFn: vi.fn() }),
      },
    },
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "w-1" }))

const { AdsLeadSignals } = await import(
  "../src/features/ads/components/leads/ads-lead-signals"
)
const { LeadStatusSection } = await import(
  "../src/features/conversions/components/lead-status-section"
)
const { ConversionsAccessProvider } = await import(
  "../src/features/conversions/components/conversions-access-provider"
)

const lead = (overrides: Record<string, unknown> = {}) =>
  ({ id: "9", source: "form", ...overrides }) as never

const signal = (overrides: Record<string, unknown> = {}) => ({
  id: "5",
  leadId: "9",
  network: "google",
  adAccountId: "123",
  stage: "qualified",
  state: "pending",
  reason: null,
  eventTime: "2026-12-28T01:00:00.000Z",
  value: null,
  currency: null,
  sentAt: null,
  attempts: 0,
  createdAt: "2026-12-28T01:00:00.000Z",
  ...overrides,
})

const googleSetup = (configuredStages: string[]) => ({
  network: "google",
  availability: { available: true },
  configuredStages,
})

const access = {
  canSend: true,
  isSuperAdmin: false,
  canManageAds: true,
  mustPickContact: false,
  canUseOrders: false,
  canSearchContacts: true,
  targetCountry: null,
  defaultCurrency: { chat: "VND", inStore: "VND" },
  isExpired: false,
}

describe("lead status screens", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    state.retry.mockReset()
    state.save.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  const renderWith = async (node: React.ReactNode) => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <ConversionsAccessProvider access={access}>
              {node}
            </ConversionsAccessProvider>
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  test("a failed signal says why in words and can be retried", async () => {
    state.signals = {
      items: [
        signal({ state: "failed", reason: "needsReconnect" }),
        signal({ id: "6", stage: "converted", state: "cancelled" }),
      ],
      nextCursor: null,
      setup: googleSetup(["qualified", "converted"]),
    }
    await renderWith(<AdsLeadSignals lead={lead()} workspaceId="w-1" />)

    expect(container.textContent).toContain("Could not send to Google")
    expect(container.textContent).toContain(
      "Reconnect Google Ads, then try again.",
    )
    // A signal that was taken back never happened: it is not shown.
    expect(container.textContent).not.toContain("Converted")
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Try again",
    )
    await act(async () => {
      retry?.click()
      await Promise.resolve()
    })
    expect(state.retry).toHaveBeenCalledWith(
      { workspaceId: "w-1", signalId: "5" },
      expect.anything(),
    )
  })

  test("says where to set it up when nothing is, and what a network needs when it cannot send", async () => {
    state.signals = {
      items: [],
      nextCursor: null,
      setup: googleSetup([]),
    }
    await renderWith(<AdsLeadSignals lead={lead()} workspaceId="w-1" />)
    expect(container.textContent).toContain("not sent anywhere yet")
    expect(
      container.querySelector('a[href="/space/w-1/conversions/destinations"]'),
    ).not.toBeNull()
  })

  test("says what a network needs when it cannot send yet", async () => {
    state.signals = {
      items: [],
      nextCursor: null,
      setup: {
        network: "meta",
        availability: { available: false, needs: "crmDataset" },
        configuredStages: [],
      },
    }
    await renderWith(<AdsLeadSignals lead={lead()} workspaceId="w-1" />)
    expect(container.textContent).toContain(
      "Meta cannot receive lead status yet",
    )
    expect(container.textContent).toContain("Meta CRM dataset")
  })

  test("a conversation lead is told it is reported from Conversions, a lead with no network shows nothing", async () => {
    state.signals = { items: [], nextCursor: null, setup: null }
    await renderWith(
      <AdsLeadSignals
        lead={lead({ source: "conversation" })}
        workspaceId="w-1"
      />,
    )
    expect(container.textContent).toContain("reported from Conversions")

    await renderWith(<AdsLeadSignals lead={lead()} workspaceId="w-1" />)
    expect(container.textContent).toBe("")
  })

  test("the destinations screen lets Google be set up and says what Meta and TikTok need", async () => {
    state.destinations = [
      {
        network: "google",
        adAccountId: "123",
        adAccountName: "Shop account",
        availability: { available: true },
        supportedStages: ["qualified", "converted"],
        stages: {
          qualified: {
            conversionActionId: "1",
            conversionActionName: "Qualified",
          },
        },
        needsSaveAgain: true,
        conversionActions: [{ id: "1", name: "Qualified", category: null }],
      },
      {
        network: "meta",
        adAccountId: null,
        adAccountName: null,
        availability: { available: false, needs: "crmDataset" },
        supportedStages: ["new", "qualified", "converted"],
        stages: {},
        needsSaveAgain: false,
        conversionActions: [],
      },
      {
        network: "tiktok",
        adAccountId: null,
        adAccountName: null,
        availability: { available: false, needs: "leadManagementScope" },
        supportedStages: ["new", "qualified", "converted"],
        stages: {},
        needsSaveAgain: false,
        conversionActions: [],
      },
    ]
    await renderWith(<LeadStatusSection />)

    expect(container.textContent).toContain("Lead status")
    expect(container.textContent).toContain("Account Shop account")
    expect(container.textContent).toContain(
      "Save again to send new lead changes",
    )
    expect(container.textContent).toContain("Needs the Meta CRM dataset")
    expect(container.textContent).toContain(
      "Needs the TikTok Lead Management permission",
    )
    expect(container.textContent).toContain("Not available yet")
    const buttons = Array.from(container.querySelectorAll("button"))
    const save = buttons.find((button) => button.textContent === "Save")
    // Nothing was changed, but the account did: saving again is how it goes on.
    expect(save?.hasAttribute("disabled")).toBe(false)
    expect(
      buttons.some((button) => button.textContent === "Test Qualified"),
    ).toBe(true)
    expect(
      buttons.some((button) => button.textContent === "Test Converted"),
    ).toBe(false)
  })
})
