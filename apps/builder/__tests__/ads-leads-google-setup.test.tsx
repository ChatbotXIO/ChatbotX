import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const endpoint = (overrides: Record<string, unknown> = {}) => ({
  id: "1",
  network: "google",
  adAccountId: "1234567890",
  adAccountName: "Shop account",
  url: "https://app.test/integrations/ads-leads/google/abc",
  keyHint: "wxyz",
  previousKeyValidUntil: null,
  lastReceivedAt: null,
  lastTestReceivedAt: null,
  createdAt: "2026-12-28T00:00:00.000Z",
  ...overrides,
})

const state = vi.hoisted(() => ({
  items: [] as unknown[],
  created: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      key: () => ["ads"],
      listLeadWebhookEndpoints: {
        queryOptions: () => ({
          queryKey: ["ads", "listLeadWebhookEndpoints", state.items.length],
          queryFn: () => ({ items: state.items }),
        }),
      },
      createLeadWebhookEndpoint: {
        mutationOptions: () => ({ mutationFn: state.created }),
      },
      rotateLeadWebhookEndpointKey: {
        mutationOptions: () => ({ mutationFn: vi.fn() }),
      },
      deleteLeadWebhookEndpoint: {
        mutationOptions: () => ({ mutationFn: vi.fn() }),
      },
    },
  },
}))

const { AdsLeadsGoogleSetup } = await import(
  "../src/features/ads/components/leads/ads-leads-google-setup"
)

describe("Google lead form setup", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  const renderScreen = async () => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <AdsLeadsGoogleSetup workspaceId="w-1" />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  test("offers to make the address when there is none", async () => {
    state.items = []
    await renderScreen()
    expect(container.textContent).toContain("Make the address")
    expect(container.textContent).not.toContain("Waiting for test data")
  })

  test("shows the URL, the hidden key and that it is waiting for test data", async () => {
    state.items = [endpoint()]
    await renderScreen()
    const values = Array.from(container.querySelectorAll("input")).map(
      (input) => input.value,
    )
    expect(values).toContain(
      "https://app.test/integrations/ads-leads/google/abc",
    )
    expect(container.textContent).toContain("Key ending in wxyz")
    expect(container.textContent).toContain("Waiting for test data")
    expect(container.textContent).toContain("Shop account")
  })

  test("shows the received test lead instead of waiting once Google has sent one", async () => {
    state.items = [
      endpoint({
        lastTestReceivedAt: "2026-12-28T09:30:00.000Z",
        lastReceivedAt: "2026-12-28T09:30:00.000Z",
      }),
    ]
    await renderScreen()
    expect(container.textContent).toContain("Test lead received on")
    expect(container.textContent).not.toContain("Waiting for test data")
  })
})
