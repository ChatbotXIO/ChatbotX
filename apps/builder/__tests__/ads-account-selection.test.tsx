// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAccountSelection } from "@/features/ads/components/ads-account-selection"

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  listConnectionStatuses: vi.fn(),
  updateSettings: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/lib/orpc/orpc", () => ({ client: { adsAPI: mocks } }))

const SETTINGS_ALL = {
  phoneCountMode: "perAdClick",
  adAccounts: { meta: null, tiktok: null },
}

const account = (id: string, name: string) => ({
  id,
  name,
  network: "meta",
  currency: "VND",
  timezone: "Asia/Ho_Chi_Minh",
  status: "active",
  providerStatus: 1,
  selected: true,
})

describe("AdsAccountSelection", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    // jsdom has no PointerEvent; the checkbox builds one on click.
    window.PointerEvent ??= MouseEvent as unknown as typeof PointerEvent
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.getSettings.mockResolvedValue(SETTINGS_ALL)
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [account("act_1", "Shop A"), account("act_2", "Shop B")],
      complete: true,
      sources: [],
    })
    mocks.listConnectionStatuses.mockResolvedValue({ items: [] })
    mocks.updateSettings.mockResolvedValue(SETTINGS_ALL)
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

  const render = (canManage: boolean) =>
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsAccountSelection canManage={canManage} workspaceId="ws-1" />
        </QueryClientProvider>,
      )
    })
  const text = () => container.textContent ?? ""
  const META = "ads.connections.kinds.adsWide.title"
  const TIKTOK = "ads.connections.kinds.tiktokAds.title"
  const section = (network: string) =>
    container.querySelector<HTMLElement>(`section[aria-label="${network}"]`)
  const boxes = (network = META) =>
    Array.from(
      section(network)?.querySelectorAll<HTMLElement>('[role="checkbox"]') ??
        [],
    )
  const buttonByText = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === label,
    )
  const isOn = (box?: HTMLElement) => box?.getAttribute("aria-checked")
  const ready = () => vi.waitFor(() => expect(section(META)).not.toBeNull())

  test("lists every account ticked by default, one section per network with accounts", async () => {
    render(true)
    await ready()

    expect(mocks.listReportingAdAccounts).toHaveBeenCalledWith(
      { workspaceId: "ws-1", includeUnselected: true },
      expect.anything(),
    )
    expect(text()).toContain("Shop A")
    expect(text()).toContain("act_2 · VND")
    expect(boxes().map(isOn)).toEqual(["true", "true"])
    expect(section(TIKTOK)).toBeNull()
    expect(text()).not.toContain("ads.accountSelection.laterNotIncluded")
    expect(buttonByText("actions.save")?.hasAttribute("disabled")).toBe(true)
    expect(buttonByText("actions.cancel")).toBeUndefined()
  })

  test("saves once, only when something changed, with the ticked accounts", async () => {
    render(true)
    await ready()
    await act(async () => boxes()[0]?.click())

    expect(text()).toContain("ads.accountSelection.laterNotIncluded")
    expect(buttonByText("actions.save")?.hasAttribute("disabled")).toBe(false)
    expect(buttonByText("actions.cancel")).toBeDefined()
    await act(async () => buttonByText("actions.save")?.click())

    await vi.waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith(
        { workspaceId: "ws-1", adAccounts: { meta: ["act_2"] } },
        expect.anything(),
      ),
    )
    expect(mocks.updateSettings).toHaveBeenCalledTimes(1)
  })

  test("ticking every account again is no change, and Cancel resets", async () => {
    render(true)
    await ready()
    await act(async () => boxes()[0]?.click())
    await act(async () => boxes()[0]?.click())
    expect(text()).not.toContain("ads.accountSelection.laterNotIncluded")
    expect(buttonByText("actions.save")?.hasAttribute("disabled")).toBe(true)

    await act(async () => boxes()[1]?.click())
    await act(async () => buttonByText("actions.cancel")?.click())
    expect(boxes().map(isOn)).toEqual(["true", "true"])
    expect(text()).not.toContain("ads.accountSelection.laterNotIncluded")
  })

  test("Clear all leaves nothing ticked and blocks saving; Select all restores", async () => {
    render(true)
    await ready()
    await act(async () =>
      buttonByText("ads.accountSelection.clearAll")?.click(),
    )

    expect(boxes().map(isOn)).toEqual(["false", "false"])
    expect(text()).toContain("ads.accountSelection.pickOne")
    expect(buttonByText("actions.save")?.hasAttribute("disabled")).toBe(true)

    await act(async () =>
      buttonByText("ads.accountSelection.selectAll")?.click(),
    )
    expect(boxes().map(isOn)).toEqual(["true", "true"])
    expect(text()).not.toContain("ads.accountSelection.pickOne")
  })

  test("ids saved outside the listing stay when ticking the whole listing", async () => {
    mocks.getSettings.mockResolvedValue({
      ...SETTINGS_ALL,
      adAccounts: { meta: ["act_1", "act_gone"], tiktok: null },
    })
    render(true)
    await ready()
    expect(boxes().map(isOn)).toEqual(["true", "false"])
    await act(async () => boxes()[1]?.click())

    await act(async () => buttonByText("actions.save")?.click())
    await vi.waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          adAccounts: { meta: ["act_1", "act_gone", "act_2"] },
        },
        expect.anything(),
      ),
    )
  })

  test("an incomplete listing never turns the ticked accounts into all", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [account("act_1", "Shop A"), account("act_2", "Shop B")],
      complete: false,
      sources: [],
    })
    mocks.getSettings.mockResolvedValue({
      ...SETTINGS_ALL,
      adAccounts: { meta: ["act_1"], tiktok: null },
    })
    render(true)
    await ready()
    await act(async () => boxes()[1]?.click())

    await act(async () => buttonByText("actions.save")?.click())
    await vi.waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith(
        { workspaceId: "ws-1", adAccounts: { meta: ["act_1", "act_2"] } },
        expect.anything(),
      ),
    )
  })

  test("Select all keeps saved ids outside the listing, or an incomplete listing's choice, never null", async () => {
    mocks.getSettings.mockResolvedValue({
      ...SETTINGS_ALL,
      adAccounts: { meta: ["act_1", "act_gone"], tiktok: null },
    })
    render(true)
    await ready()
    await act(async () =>
      buttonByText("ads.accountSelection.selectAll")?.click(),
    )
    await act(async () => buttonByText("actions.save")?.click())

    await vi.waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          adAccounts: { meta: ["act_1", "act_gone", "act_2"] },
        },
        expect.anything(),
      ),
    )
  })

  test("a member without the ads permission sees the choice but cannot change or save", async () => {
    mocks.getSettings.mockResolvedValue({
      ...SETTINGS_ALL,
      adAccounts: { meta: ["act_1"], tiktok: null },
    })
    render(false)
    await ready()

    expect(boxes().map(isOn)).toEqual(["true", "false"])
    expect(boxes().every((box) => box.hasAttribute("data-disabled"))).toBe(true)
    expect(buttonByText("actions.save")).toBeUndefined()
  })

  test("renders nothing when no network lists an account", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [],
      complete: true,
      sources: [],
    })
    render(true)
    await vi.waitFor(() =>
      expect(mocks.listConnectionStatuses).toHaveBeenCalled(),
    )
    await act(async () => undefined)

    expect(text()).toBe("")
  })
})
