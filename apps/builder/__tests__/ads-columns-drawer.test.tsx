// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsColumnsDrawer } from "@/features/ads/components/ads-columns-drawer"
import { useAdsViewPreferences } from "@/features/ads/hooks/use-ads-view-preferences"
import {
  ADS_COLUMN_PRESETS,
  columnDef,
  DEFAULT_COLUMNS,
} from "@/features/ads/lib/ads-columns"

const mocks = vi.hoisted(() => ({
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: mocks.updateViewPreferences,
    },
  },
}))
// Dragging is dnd-kit's: a stand-in that drops the last shown column first.
vi.mock("@chatbotx.io/ui/components/ui/sortable", () => ({
  Sortable: ({
    children,
    onValueChange,
    value,
  }: {
    children: React.ReactNode
    onValueChange: (next: string[]) => void
    value: string[]
  }) => (
    <div>
      <button
        data-testid="drag-last-first"
        onClick={() =>
          onValueChange([value.at(-1) ?? "", ...value.slice(0, -1)])
        }
        type="button"
      >
        drag
      </button>
      {children}
    </div>
  ),
  SortableContent: ({ children }: { children: React.ReactNode }) => (
    <ol>{children}</ol>
  ),
  SortableItem: ({
    children,
    value,
  }: {
    children: React.ReactNode
    value: string
  }) => <li data-shown={value}>{children}</li>,
  SortableItemHandle: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}))

// The network picked in the filter; each test sets it before it renders.
let pickedNetwork: "google" | "tiktok" | null = null

function Harness() {
  const preferences = useAdsViewPreferences("ws-1")
  return (
    <>
      <output data-testid="columns">{preferences.columns.join(",")}</output>
      <AdsColumnsDrawer
        columns={preferences.columns}
        network={pickedNetwork}
        onChange={preferences.saveColumns}
      />
    </>
  )
}

describe("AdsColumnsDrawer", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    pickedNetwork = null
    vi.stubGlobal("PointerEvent", MouseEvent)
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    // The server keeps what was saved and reads it back.
    let stored: { columns: unknown; overviewCards: unknown } = {
      columns: null,
      overviewCards: null,
    }
    mocks.getViewPreferences.mockImplementation(() => Promise.resolve(stored))
    mocks.updateViewPreferences.mockImplementation(({ columns }) => {
      stored = { ...stored, columns }
      return Promise.resolve(stored)
    })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() =>
      expect(mocks.getViewPreferences).toHaveBeenCalledTimes(1),
    )
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("ads.columnsDrawer.open"))
        ?.click(),
    )
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("ads.columnsDrawer.title"),
    )
  }
  const shown = () =>
    container.querySelector("[data-testid=columns]")?.textContent
  const bodyButton = (text: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent === text,
    )
  const switchOf = (label: string) =>
    Array.from(document.body.querySelectorAll("li"))
      .find((li) => li.querySelector("label")?.textContent?.startsWith(label))
      ?.querySelector<HTMLElement>("[role=switch]")
  const savedColumns = () =>
    mocks.updateViewPreferences.mock.calls.at(-1)?.[0].columns

  test("turning a column off saves the rest in order and shows it at once", async () => {
    await render()

    await act(async () => switchOf("ads.attributed.columns.reach")?.click())

    expect(savedColumns()).toEqual({
      version: 1,
      visible: DEFAULT_COLUMNS.filter((id) => id !== "reach"),
    })
    await vi.waitFor(() => expect(shown()?.split(",")).not.toContain("reach"))
    // Saved, then read again from the server.
    await vi.waitFor(() =>
      expect(mocks.getViewPreferences).toHaveBeenCalledTimes(2),
    )
  })

  test("turning a column on adds it at the end", async () => {
    await render()

    await act(async () => switchOf("ads.attributed.columns.leads")?.click())

    expect(savedColumns()?.visible.at(-1)).toBe("leads")
  })

  test("a network-only column is offered only where that network is picked", async () => {
    pickedNetwork = "google"
    await render()
    expect(
      switchOf("ads.attributed.columns.tiktokDirectMessageConversations"),
    ).toBeUndefined()
    expect(
      switchOf("ads.attributed.columns.tiktokMessagingAppConversations"),
    ).toBeUndefined()
    expect(switchOf("ads.attributed.columns.conversions")).toBeDefined()
    expect(switchOf("ads.attributed.columns.reach")).toBeDefined()
  })

  test("a change on one network keeps the columns another network shows", async () => {
    mocks.getViewPreferences.mockResolvedValue({
      columns: { version: 1, visible: ["conv", "spend", "ttdm"] },
      overviewCards: null,
    })
    pickedNetwork = "google"
    await render()
    await vi.waitFor(() => expect(shown()).toBe("conv,spend,ttdm"))

    await act(async () => switchOf("ads.attributed.columns.spend")?.click())

    expect(savedColumns()?.visible).toEqual(["conv", "ttdm"])
  })

  test("shown columns come in two groups, ours then the network's, as in the table", async () => {
    mocks.getViewPreferences.mockResolvedValue({
      columns: { version: 1, visible: ["spend", "conv", "impr", "phone"] },
      overviewCards: null,
    })
    await render()
    await vi.waitFor(() => expect(shown()).toBe("spend,conv,impr,phone"))

    const groups = Array.from(document.body.querySelectorAll("ol")).map(
      (list) =>
        Array.from(list.querySelectorAll("[data-shown]")).map((item) =>
          item.getAttribute("data-shown"),
        ),
    )
    expect(groups).toEqual([
      ["conv", "phone"],
      ["spend", "impr"],
    ])
  })

  test("dragging within a group saves the new order, ours first", async () => {
    await render()
    const ours = DEFAULT_COLUMNS.filter((id) => columnDef(id).group === "own")
    const theirs = DEFAULT_COLUMNS.filter(
      (id) => columnDef(id).group === "network",
    )

    // The network group's list.
    await act(async () =>
      document.body
        .querySelectorAll<HTMLButtonElement>("[data-testid=drag-last-first]")[1]
        ?.click(),
    )

    expect(savedColumns()?.visible).toEqual([
      ...ours,
      theirs.at(-1),
      ...theirs.slice(0, -1),
    ])
  })

  test("a preset replaces the columns; Reset goes back to the default", async () => {
    await render()

    await act(async () => bodyButton("ads.columnsDrawer.preset.sales")?.click())
    expect(savedColumns()).toEqual({
      version: 1,
      visible: ADS_COLUMN_PRESETS.sales,
    })
    await vi.waitFor(() =>
      expect(shown()).toBe(ADS_COLUMN_PRESETS.sales.join(",")),
    )

    await act(async () => bodyButton("ads.viewPreferences.reset")?.click())
    expect(savedColumns()).toBeNull()
    await vi.waitFor(() => expect(shown()).toBe(DEFAULT_COLUMNS.join(",")))
  })

  test("the last column cannot be turned off", async () => {
    mocks.getViewPreferences.mockResolvedValue({
      columns: { version: 1, visible: ["conv"] },
      overviewCards: null,
    })
    await render()

    await vi.waitFor(() => expect(shown()).toBe("conv"))
    expect(
      switchOf("ads.attributed.columns.conversations")?.hasAttribute(
        "data-disabled",
      ),
    ).toBe(true)
  })

  test("search narrows the list of columns", async () => {
    await render()
    const input = document.body.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )

    act(() => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set
        setter?.call(input, "roas")
        input.dispatchEvent(new Event("input", { bubbles: true }))
      }
    })

    const listed = Array.from(document.body.querySelectorAll("li label")).map(
      (label) => label.textContent,
    )
    expect(listed).toHaveLength(1)
    expect(listed[0]).toContain("ads.attributed.columns.purchaseRoas")
  })

  test("a failed save goes back and says so", async () => {
    mocks.updateViewPreferences.mockRejectedValue(new Error("boom"))
    await render()

    await act(async () => switchOf("ads.attributed.columns.reach")?.click())

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "ads.viewPreferences.saveError",
      ),
    )
    await vi.waitFor(() => expect(shown()).toBe(DEFAULT_COLUMNS.join(",")))
  })
})
