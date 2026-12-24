// @vitest-environment jsdom

import type {
  CostEntry,
  TrackingLink,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsTrackingLinksView } from "@/features/ads/components/ads-tracking-links-view"

const mocks = vi.hoisted(() => ({
  listTrackingLinks: vi.fn(),
  createTrackingLink: vi.fn(),
  updateTrackingLink: vi.fn(),
  deleteTrackingLink: vi.fn(),
  listCostEntries: vi.fn(),
  createCostEntry: vi.fn(),
  deleteCostEntry: vi.fn(),
  copy: vi.fn(),
  toastError: vi.fn(),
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
    ...rest
  }: {
    children: ReactNode
    href: string
  } & Record<string, unknown>) => (
    <a {...rest} href={href}>
      {children}
    </a>
  ),
}))
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}))
vi.mock("@/hooks/use-clipboard", () => ({
  useClipboard: () => ({ handleCopy: mocks.copy }),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      listTrackingLinks: mocks.listTrackingLinks,
      createTrackingLink: mocks.createTrackingLink,
      updateTrackingLink: mocks.updateTrackingLink,
      deleteTrackingLink: mocks.deleteTrackingLink,
      listCostEntries: mocks.listCostEntries,
      createCostEntry: mocks.createCostEntry,
      deleteCostEntry: mocks.deleteCostEntry,
    },
  },
}))

const LINK: TrackingLink = {
  id: "7",
  name: "Banner Zalo",
  campaignName: "Tet",
  network: "zalo",
  inboxId: "11",
  inboxName: "Shop Telegram",
  channel: "telegram",
  adKey: "at:7",
  ref: "at_abc",
  url: "https://t.me/shop_bot?start=at_abc",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}
const ENTRY: CostEntry = {
  id: "90",
  trackingLinkId: "7",
  fromDate: "2026-12-10",
  toDate: "2026-12-16",
  amount: "700000",
  currency: "VND",
  createdAt: "2026-12-17T00:00:00.000Z",
}
const INBOXES: {
  id: string
  name: string
  channel: "telegram" | "messenger"
}[] = [{ id: "11", name: "Shop Telegram", channel: "telegram" }]

describe("AdsTrackingLinksView", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.listTrackingLinks.mockResolvedValue({ data: [LINK] })
    mocks.listCostEntries.mockResolvedValue({ data: [ENTRY] })
    mocks.deleteTrackingLink.mockResolvedValue(undefined)
    mocks.deleteCostEntry.mockResolvedValue(undefined)
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  const render = async (
    options: { canManage?: boolean; inboxes?: typeof INBOXES } = {},
  ) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    await act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsTrackingLinksView
            canManage={options.canManage ?? true}
            inboxOptions={options.inboxes ?? INBOXES}
            workspaceId="ws-1"
          />
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() =>
      expect(document.body.textContent).not.toContain("aria-busy"),
    )
  }

  const buttonWith = (text: string) =>
    Array.from(document.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(text),
    )
  const submitButton = () =>
    document.querySelector<HTMLButtonElement>("form button[type=submit]")
  const click = (text: string) =>
    act(() => {
      buttonWith(text)?.click()
    })
  const menuItems = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  /** Opens the row's "..." menu (base-ui opens on click). */
  const openRowMenu = () =>
    act(() => {
      document
        .querySelector(
          'button[aria-label^="ads.trackingLinks.actions.menuAria"]',
        )
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  /** Opens the row menu (unless open) and picks the item with `text`. */
  const pick = async (text: string) => {
    if (menuItems().length === 0) {
      await openRowMenu()
    }
    const item = menuItems().find((entry) => entry.textContent === text)
    if (!item) {
      throw new Error(`no menu item ${text}`)
    }
    await act(() => {
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  }
  const type = (name: string, value: string) =>
    act(() => {
      const input = document.querySelector<HTMLInputElement>(
        `input[name="${name}"]`,
      )
      if (!input) {
        throw new Error(`no input ${name}`)
      }
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setter?.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

  test("lists the links, shows the notes and copies a link", async () => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )

    expect(document.body.textContent).toContain("Tet")
    expect(document.body.textContent).toContain("ads.trackingLinks.note")
    expect(document.body.textContent).toContain("ads.trackingLinks.docsNote")
    await openRowMenu()
    expect(
      document.querySelector(
        "a[href='/space/ws-1/ads/ad-performance?network=zalo']",
      ),
    ).not.toBeNull()
    await pick("ads.trackingLinks.actions.copy")
    expect(mocks.copy).toHaveBeenCalledWith(LINK.url)
  })

  test("shows only a skeleton while loading, then the empty state when there are no links", async () => {
    mocks.listTrackingLinks.mockReturnValue(new Promise(() => undefined))
    await render()
    expect(document.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(document.body.textContent).not.toContain("ads.trackingLinks.empty")
  })

  test("shows the empty state once loaded without links", async () => {
    mocks.listTrackingLinks.mockResolvedValue({ data: [] })
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("ads.trackingLinks.empty"),
    )
  })

  test("a link whose inbox can no longer build it cannot be copied", async () => {
    mocks.listTrackingLinks.mockResolvedValue({
      data: [{ ...LINK, url: null }],
    })
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.linkUnavailable",
      ),
    )
    await openRowMenu()
    expect(menuItems().map((item) => item.textContent)).not.toContain(
      "ads.trackingLinks.actions.copy",
    )
  })

  test("a read-only member sees no write buttons but can copy and view costs", async () => {
    await render({ canManage: false })
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )

    expect(buttonWith("ads.trackingLinks.create")).toBeUndefined()
    await openRowMenu()
    expect(menuItems().map((item) => item.textContent)).toEqual([
      "ads.trackingLinks.actions.copy",
      "ads.trackingLinks.actions.costs",
      "ads.trackingLinks.actions.viewReport",
    ])
    await pick("ads.trackingLinks.actions.costs")
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.costs.range",
      ),
    )
    expect(buttonWith("actions.delete")).toBeUndefined()
  })

  test("creating a link shows it ready with a Copy link button and the Telegram note", async () => {
    mocks.createTrackingLink.mockResolvedValue({
      ...LINK,
      network: "telegram",
    })
    await render()
    await click("ads.trackingLinks.create")
    await type("name", "Banner Zalo")
    await vi.waitFor(() =>
      expect(submitButton()?.hasAttribute("disabled")).toBe(false),
    )
    await act(() => {
      document.querySelector("form")?.requestSubmit()
    })

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.ready.title",
      ),
    )
    expect(mocks.createTrackingLink).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        name: "Banner Zalo",
        network: "zalo",
        inboxId: "11",
        campaignName: null,
      }),
      expect.anything(),
    )
    expect(document.body.textContent).toContain(LINK.url)
    expect(document.body.textContent).toContain(
      "ads.trackingLinks.ready.telegramBot",
    )
    await click("ads.trackingLinks.actions.copy")
    expect(mocks.copy).toHaveBeenCalledWith(LINK.url)
  })

  test("with no eligible inbox the form says so and cannot be submitted", async () => {
    await render({ inboxes: [] })
    await click("ads.trackingLinks.create")
    await type("name", "Banner Zalo")

    expect(document.body.textContent).toContain(
      "ads.trackingLinks.form.noInbox",
    )
    expect(submitButton()?.hasAttribute("disabled")).toBe(true)
    expect(mocks.createTrackingLink).not.toHaveBeenCalled()
  })

  test("a channel the link cannot be built for shows its own message", async () => {
    mocks.createTrackingLink.mockRejectedValue(
      new ORPCError("trackingLinkChannelUnsupported", { status: 422 }),
    )
    await render()
    await click("ads.trackingLinks.create")
    await type("name", "Banner Zalo")
    await vi.waitFor(() =>
      expect(submitButton()?.hasAttribute("disabled")).toBe(false),
    )
    await act(() => {
      document.querySelector("form")?.requestSubmit()
    })

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "ads.trackingLinks.errors.channelUnsupported",
      ),
    )
  })

  test("the cost dialog sends dates, a plain decimal amount and the currency, and shows an overlap error", async () => {
    mocks.createCostEntry.mockRejectedValue(
      new ORPCError("costEntryOverlap", { status: 409 }),
    )
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("ads.trackingLinks.actions.enterCost")
    await type("fromDate", "2026-12-10")
    await type("toDate", "2026-12-16")
    await type("amount", "1.200.000")
    await vi.waitFor(() =>
      expect(buttonWith("actions.save")?.hasAttribute("disabled")).toBe(false),
    )
    await act(() => {
      document.querySelector("form")?.requestSubmit()
    })

    await vi.waitFor(() =>
      expect(mocks.createCostEntry).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          trackingLinkId: "7",
          fromDate: "2026-12-10",
          toDate: "2026-12-16",
          amount: "1200000",
          currency: "VND",
        },
        expect.anything(),
      ),
    )
    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "ads.trackingLinks.errors.overlap",
      ),
    )
  })

  test("deleting a link asks first and deletes only after confirming", async () => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("actions.delete")

    expect(document.body.textContent).toContain("ads.trackingLinks.deleteTitle")
    expect(mocks.deleteTrackingLink).not.toHaveBeenCalled()
    const confirm = Array.from(document.querySelectorAll("button")).filter(
      (button) => button.textContent === "actions.delete",
    )
    await act(() => confirm.at(-1)?.click())

    await vi.waitFor(() =>
      expect(mocks.deleteTrackingLink).toHaveBeenCalledWith(
        { workspaceId: "ws-1", id: "7" },
        expect.anything(),
      ),
    )
  })

  test("deleting a cost entry asks first and deletes only after confirming", async () => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("ads.trackingLinks.actions.costs")
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.costs.range",
      ),
    )
    // The costs dialog's own Delete is the last one on the page.
    await act(() => {
      Array.from(document.querySelectorAll("button"))
        .filter((button) => button.textContent === "actions.delete")
        .at(-1)
        ?.click()
    })

    expect(document.body.textContent).toContain(
      "ads.trackingLinks.costs.deleteTitle",
    )
    expect(mocks.deleteCostEntry).not.toHaveBeenCalled()
    const confirm = Array.from(document.querySelectorAll("button")).filter(
      (button) => button.textContent === "actions.delete",
    )
    await act(() => confirm.at(-1)?.click())

    await vi.waitFor(() =>
      expect(mocks.deleteCostEntry).toHaveBeenCalledWith(
        { workspaceId: "ws-1", id: "90" },
        expect.anything(),
      ),
    )
  })

  test("a member who manages gets every row action in one menu, so none is clipped on a phone", async () => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    expect(buttonWith("ads.trackingLinks.actions.copy")).toBeUndefined()
    await openRowMenu()
    expect(menuItems().map((item) => item.textContent)).toEqual([
      "ads.trackingLinks.actions.copy",
      "actions.edit",
      "ads.trackingLinks.actions.enterCost",
      "ads.trackingLinks.actions.costs",
      "ads.trackingLinks.actions.viewReport",
      "actions.delete",
    ])
  })

  test("Edit renames the ad and its campaign; an emptied campaign is sent as none", async () => {
    mocks.updateTrackingLink.mockResolvedValue({ ...LINK, name: "Banner 2" })
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("actions.edit")
    expect(
      document.querySelector<HTMLInputElement>('input[name="name"]')?.value,
    ).toBe("Banner Zalo")
    await type("name", "Banner 2")
    await type("campaignName", "")
    await vi.waitFor(() =>
      expect(buttonWith("actions.save")?.hasAttribute("disabled")).toBe(false),
    )
    await act(() => {
      document.querySelector("form")?.requestSubmit()
    })

    await vi.waitFor(() =>
      expect(mocks.updateTrackingLink).toHaveBeenCalledWith(
        { workspaceId: "ws-1", id: "7", name: "Banner 2", campaignName: null },
        expect.anything(),
      ),
    )
  })

  test.each([
    ["-5"],
    ["abc"],
    ["0"],
  ])("the cost dialog refuses the amount %s instead of saving its digits", async (amount) => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("ads.trackingLinks.actions.enterCost")
    await type("fromDate", "2026-12-10")
    await type("toDate", "2026-12-16")
    await type("amount", amount)
    await vi.waitFor(() =>
      expect(buttonWith("actions.save")?.hasAttribute("disabled")).toBe(false),
    )
    await act(() => {
      document.querySelector("form")?.requestSubmit()
    })

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.errors.invalidAmount",
      ),
    )
    expect(mocks.createCostEntry).not.toHaveBeenCalled()
  })

  test("the cost dialog says when a date is not a real day (a date input then holds no value)", async () => {
    await render()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Banner Zalo"),
    )
    await pick("ads.trackingLinks.actions.enterCost")
    await type("fromDate", "2026-12-10")
    await type("fromDate", "2026-02-30")
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.trackingLinks.errors.invalidDate",
      ),
    )
    expect(buttonWith("actions.save")?.hasAttribute("disabled")).toBe(true)
  })
})

describe("inboxesForNetwork", () => {
  const inboxes = [
    { id: "1", name: "Page", channel: "messenger" as const },
    { id: "2", name: "Bot", channel: "telegram" as const },
  ]

  test("Telegram Ads lists Telegram inboxes only; other networks list every inbox", async () => {
    const { inboxesForNetwork } = await import(
      "@/features/ads/components/ads-tracking-link-create-dialog"
    )
    expect(inboxesForNetwork(inboxes, "telegram")).toEqual([inboxes[1]])
    expect(inboxesForNetwork(inboxes, "zalo")).toEqual(inboxes)
    expect(inboxesForNetwork(inboxes, "line")).toEqual(inboxes)
  })
})
