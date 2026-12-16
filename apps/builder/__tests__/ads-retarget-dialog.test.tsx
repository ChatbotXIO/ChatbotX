// @vitest-environment jsdom

import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  RetargetAudienceDialog,
  type RetargetDialogState,
  useRetargetDialogState,
} from "@/features/ads/components/ads-retarget-dialog"
import type { AdsInboxOption } from "@/features/ads/hooks/use-ads-report-scope"

const mockExecute = vi.hoisted(() => vi.fn())

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: mockExecute, isPending: false }),
}))
vi.mock("@/features/ads/actions/retarget", () => ({
  retargetAdAction: { bind: () => "retarget" },
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    integrationFacebookAdsAPI: {
      listAdAccounts: vi
        .fn()
        .mockResolvedValue({ data: [{ id: "act_1", name: "Account" }] }),
      listCustomAudiences: vi.fn().mockResolvedValue({ data: [] }),
    },
  },
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => ({
  Dialog: ({ children, open }: { children: ReactNode; open: boolean }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => children,
  DialogDescription: ({ children }: { children: ReactNode }) => children,
  DialogFooter: ({ children }: { children: ReactNode }) => children,
  DialogHeader: ({ children }: { children: ReactNode }) => children,
  DialogTitle: ({ children }: { children: ReactNode }) => children,
}))
// A native select keyed by its items, so a test can pick a value.
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({
    items,
    onValueChange,
    value,
  }: {
    items: { label: string; value: string }[]
    onValueChange: (value: string) => void
    value: string
  }) => (
    <select
      data-first={items[0]?.value}
      onChange={(event) => onValueChange(event.target.value)}
      value={value}
    >
      <option value="" />
      {items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
  SelectContent: () => null,
  SelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
}))

const range = { from: "2026-12-01", to: "2026-12-14" }

describe("RetargetAudienceDialog channel", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mockExecute.mockReset()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const ad: RetargetDialogState = { adId: "ad-1", adName: "Ad one" }
  const render = async (
    channel?: AdsEligibleChannelType,
    inboxes: AdsInboxOption[] = [],
    reportRange = range,
  ) => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <RetargetAudienceDialog
            channel={channel}
            dialog={ad}
            inboxes={inboxes}
            onOpenChange={vi.fn()}
            range={reportRange}
            timezone="Asia/Ho_Chi_Minh"
            workspaceId="ws-1"
          />
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() =>
      expect(
        container.querySelector<HTMLSelectElement>("select[data-first=act_1]"),
      ).not.toBeNull(),
    )
    await vi.waitFor(() =>
      expect(
        container.querySelector<HTMLSelectElement>("select[data-first=act_1]")
          ?.value,
      ).toBe("act_1"),
    )
  }
  const confirmButton = () =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("ads.analytics.retargetDialog.confirm"),
    ) as HTMLButtonElement
  const channelSelect = () =>
    container.querySelector<HTMLSelectElement>("select[data-first=whatsapp]")

  test("under All channels the submit waits for a channel and sends the chosen one", async () => {
    await render()

    expect(confirmButton().disabled).toBe(true)

    const select = channelSelect() as HTMLSelectElement
    act(() => {
      select.value = "instagram"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(confirmButton().disabled).toBe(false)
    act(() => confirmButton().click())

    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "instagram", adAccountId: "act_1" }),
    )
  })

  test("a concrete page channel is preselected and not asked again", async () => {
    await render("messenger")

    expect(channelSelect()).toBeNull()
    act(() => confirmButton().click())

    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "messenger" }),
    )
  })

  test("a one-day range covers that whole day of the report timezone", async () => {
    const day = { from: "2026-12-14", to: "2026-12-14" }
    await render("messenger", [], day)
    act(() => confirmButton().click())

    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date("2026-12-13T17:00:00.000Z"),
        until: new Date("2026-12-14T16:59:59.999Z"),
      }),
    )
  })

  describe("inbox selection", () => {
    const wa = (id: string, integrationId: string): AdsInboxOption => ({
      id,
      name: `WA ${id}`,
      channel: "whatsapp",
      integrationId,
    })
    const inboxSelect = () =>
      container.querySelector<HTMLSelectElement>("select[data-first='21']")
    const submitted = () => mockExecute.mock.calls.at(-1)?.[0]

    test("no inbox selected: the audience is the whole channel", async () => {
      await render("whatsapp")

      expect(inboxSelect()).toBeNull()
      act(() => confirmButton().click())

      expect(submitted()).toEqual(
        expect.objectContaining({ channel: "whatsapp" }),
      )
      expect(submitted().integrationWhatsappId).toBeUndefined()
    })

    test("one inbox: its integration id is used and no inbox is asked", async () => {
      await render("whatsapp", [wa("22", "802")])

      expect(inboxSelect()).toBeNull()
      act(() => confirmButton().click())

      expect(submitted().integrationWhatsappId).toBe("802")
    })

    test("several inboxes: submit waits for one of them and sends only its integration", async () => {
      await render("whatsapp", [wa("21", "801"), wa("23", "803")])

      expect(confirmButton().disabled).toBe(true)
      const select = inboxSelect() as HTMLSelectElement
      expect(Array.from(select.options).map((option) => option.value)).toEqual([
        "",
        "21",
        "23",
      ])

      act(() => {
        select.value = "23"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(confirmButton().disabled).toBe(false)
      act(() => confirmButton().click())

      expect(submitted().integrationWhatsappId).toBe("803")
      expect(mockExecute).toHaveBeenCalledTimes(1)
    })
  })
})

describe("useRetargetDialogState", () => {
  let container: HTMLDivElement
  let root: Root
  let open: (state: RetargetDialogState) => void
  let current: RetargetDialogState

  type Scope = Parameters<typeof useRetargetDialogState>[0]
  function Probe({ scope }: { scope: Scope }) {
    const [state, setState] = useRetargetDialogState(scope)
    current = state
    open = setState
    return null
  }
  const draw = (scope: Scope) => act(() => root.render(<Probe scope={scope} />))
  const opened: RetargetDialogState = { adId: "ad-1", adName: "Ad one" }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test.each([
    [
      "the inbox selection changes",
      { channel: "whatsapp", inboxIds: ["22"], selectionEmpty: false },
    ],
    [
      "the channel changes",
      { channel: "messenger", inboxIds: ["21"], selectionEmpty: false },
    ],
    [
      "the selection becomes unusable",
      { channel: "whatsapp", inboxIds: ["21"], selectionEmpty: true },
    ],
  ] as const)("closes the open dialog when %s", (_label, next) => {
    draw({ channel: "whatsapp", inboxIds: ["21"], selectionEmpty: false })
    act(() => open(opened))
    expect(current).toEqual(opened)

    draw(next)

    expect(current).toBeNull()
  })

  test("keeps the dialog while the scope is unchanged", () => {
    draw({ channel: "whatsapp", inboxIds: ["21"], selectionEmpty: false })
    act(() => open(opened))

    draw({ channel: "whatsapp", inboxIds: ["21"], selectionEmpty: false })

    expect(current).toEqual(opened)
  })
})
