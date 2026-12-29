import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const LEAD = {
  id: "1",
  state: "ready",
  source: "meta",
  network: "meta",
  leadgenId: "l-1",
  formId: null,
  formName: "Form",
  adId: null,
  adName: null,
  adsetId: null,
  adsetName: null,
  campaignId: null,
  campaignName: null,
  contactId: null,
  status: "converted",
  value: "10.000000",
  currency: "VND",
  version: 3,
  isTest: false,
  recovered: false,
  erased: false,
  submittedAt: null,
  receivedAt: null,
  closedAt: null,
  failureReason: null,
  answers: [{ name: "Email", values: ["a@b.c"] }],
  history: [
    {
      fromStatus: "",
      toStatus: "new",
      version: 0,
      via: "rule",
      actorUserId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      fromStatus: "new",
      toStatus: "converted",
      version: 1,
      via: "ui",
      actorUserId: "7",
      createdAt: "2026-01-02T00:00:00.000Z",
    },
    {
      fromStatus: "converted",
      toStatus: "converted",
      version: 2,
      via: "ui",
      actorUserId: "7",
      createdAt: "2026-01-03T00:00:00.000Z",
    },
  ],
}

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      key: () => ["ads"],
      getLead: {
        queryOptions: () => ({
          queryKey: ["ads", "getLead"],
          queryFn: () => LEAD,
        }),
      },
      eraseLead: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    },
  },
}))
// The signals section has its own test (ads-lead-signals-ui).
vi.mock("@/features/ads/components/leads/ads-lead-signals", () => ({
  AdsLeadSignals: () => null,
}))
vi.mock("@/features/ads/components/leads/ads-leads-list", () => ({
  useLeadLabels: () => ({ network: (network: string) => network }),
}))

const { AdsLeadSheet } = await import(
  "../src/features/ads/components/leads/ads-lead-sheet"
)

const TABBABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex="0"]'

describe("lead detail sheet", () => {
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

  const renderSheet = async () => {
    const queryClient = new QueryClient()
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <button type="button">behind the sheet</button>
            <AdsLeadSheet
              canErase={false}
              leadId="1"
              mutations={
                {
                  changeStatus: vi.fn(),
                  changeValue: vi.fn(),
                  isChanging: false,
                  isSettingValue: false,
                } as never
              }
              onClose={vi.fn()}
              workspaceId="w-1"
            />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    // Wait for the lead itself, not a fixed delay: a busy runner may take longer than any sleep.
    await act(async () => {
      await vi.waitFor(
        () =>
          expect(document.body.textContent).toContain(
            messages.ads.leads.sheet.history,
          ),
        { timeout: 5000 },
      )
    })
  }

  /**
   * What a Tab does in a browser: focus the next tabbable element in document order (the focus guards
   * included), wrapping at the end, then wait for the dialog to move focus back inside (it does so in an
   * animation frame).
   */
  const pressTab = async () => {
    const tabbable = Array.from(
      document.body.querySelectorAll<HTMLElement>(TABBABLE),
    ).filter((element) => !element.closest("[inert]"))
    const index = tabbable.indexOf(document.activeElement as HTMLElement)
    await act(async () => {
      tabbable[(index + 1) % tabbable.length]?.focus()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  test("shows a value change as a value change, not as converted to converted", async () => {
    await renderSheet()
    const text = document.body.textContent ?? ""
    expect(text).toContain("New → Converted")
    expect(text).toContain(messages.ads.leads.sheet.valueChanged)
    expect(text).not.toContain("Converted → Converted")
  })

  test("Tab from the last control stays inside the sheet", async () => {
    await renderSheet()
    const popup = document.querySelector('[data-slot="sheet-content"]')
    const buttons = Array.from(popup?.querySelectorAll("button") ?? [])
    const first = buttons[0]
    const last = buttons.at(-1)
    expect(last?.textContent).toBe("Close")
    await act(async () => last?.focus())
    await pressTab()
    expect(document.activeElement).toBe(first)
    for (let step = 0; step < 30; step += 1) {
      await pressTab()
      expect(popup?.contains(document.activeElement)).toBe(true)
    }
  })
})
