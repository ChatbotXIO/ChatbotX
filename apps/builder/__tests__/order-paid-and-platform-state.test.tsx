// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { click, type Mounted, mount } from "./helpers/google-ads-ui"

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  onSuccess: null as null | ((result: { data: unknown }) => unknown),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: vi.fn() },
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    _action: unknown,
    options: { onSuccess: (result: { data: unknown }) => unknown },
  ) => {
    mocks.onSuccess = options.onSuccess
    return { isPending: false, execute: vi.fn() }
  },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { ordersAPI: { listContactOrdersAPI: { key: () => [] } } },
}))
vi.mock("@/lib/errors/safe-action-error-handler", () => ({
  toastActionError: () => vi.fn(),
}))
vi.mock("@/features/orders/actions/inbox-order.action", () => ({
  markOrderPaidAction: { bind: () => vi.fn() },
}))
vi.mock(
  "@/features/integration-google-ads/actions/update-order-purchase.action",
  () => ({ updateGoogleAdsOrderPurchaseAction: { bind: () => vi.fn() } }),
)
vi.mock(
  "@/features/integration-google-ads/hooks/use-invalidate-google-ads",
  () => ({ useInvalidateGoogleAds: () => vi.fn() }),
)
vi.mock("@/features/tiktok-events/actions/tiktok-events.action", () => ({
  updateTiktokOrderPurchaseAction: { bind: () => vi.fn() },
}))

const { MarkOrderPaidButton } = await import(
  "@/features/orders/components/mark-order-paid-button"
)
const { OrderPurchaseSection } = await import(
  "@/features/integration-google-ads/components/order-purchase-section"
)
const { OrderPurchaseSwitches } = await import(
  "@/features/tiktok-events/components/order-purchase-switches"
)

let ui: Mounted
beforeEach(() => {
  ui = mount()
  mocks.toastSuccess.mockClear()
  // jsdom has none; the switch builds its click from it.
  vi.stubGlobal("PointerEvent", MouseEvent)
})
afterEach(() => {
  ui.unmount()
  vi.unstubAllGlobals()
})

const switches = () =>
  Array.from(ui.container.querySelectorAll<HTMLElement>("[role=switch]"))
const checked = () =>
  switches().map((element) => element.getAttribute("aria-checked"))

describe("the order page's mark-paid toast", () => {
  test.each([
    ["a queued Purchase", true, "inboxPanel.paidAndPurchaseQueued"],
    ["no Purchase", false, "inboxPanel.paidMarked"],
  ])("says %s", async (_case, purchaseQueued, message) => {
    ui.render(
      <MarkOrderPaidButton
        order={{
          id: "2",
          source: "manual",
          status: "accepted",
          paymentMethod: "cod",
          paymentStatus: "unpaid",
        }}
        workspaceId="1"
      />,
    )

    await mocks.onSuccess?.({
      data: { purchaseQueued },
    })

    expect(mocks.toastSuccess).toHaveBeenCalledWith(message)
  })
})

describe("the moved order settings follow the saved values", () => {
  const googleSection = (enabled: boolean) => (
    <OrderPurchaseSection
      canManage
      orderPurchase={{
        enabled,
        conversionActionId: null,
        conversionActions: [],
        suggestedConversionActionId: null,
        accountReady: true,
      }}
      workspaceId="1"
    />
  )

  test("Google Ads", () => {
    ui.render(googleSection(false))
    click(switches()[0])
    expect(checked()).toEqual(["true"])

    ui.render(googleSection(true))
    expect(checked()).toEqual(["true"])
    ui.render(googleSection(false))
    expect(checked()).toEqual(["false"])
  })

  const tiktokSwitches = (orderPurchaseEnabled: boolean) => (
    <OrderPurchaseSwitches
      canManage
      connection={{
        connected: true,
        status: "connected",
        pixelCode: "C4",
        testEventCode: null,
        sendAllOrders: false,
        orderPurchaseEnabled,
        connectedAt: null,
        tokenRefusedAt: null,
      }}
      workspaceId="1"
    />
  )

  test("TikTok", () => {
    ui.render(tiktokSwitches(true))
    expect(checked()).toEqual(["true", "false"])

    ui.render(tiktokSwitches(false))
    expect(checked()).toEqual(["false", "false"])
  })
})
