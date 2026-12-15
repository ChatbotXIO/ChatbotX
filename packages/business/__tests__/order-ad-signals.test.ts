import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getAdSignals: vi.fn(),
  setAdSignals: vi.fn(),
  countMeta: vi.fn(),
  getGoogle: vi.fn(),
  updateGoogle: vi.fn(),
  getTiktok: vi.fn(),
  updateTiktok: vi.fn(),
  findWorkspace: vi.fn(),
  findContactInbox: vi.fn(),
  sendManualEvent: vi.fn(),
  getMetaOrderEvents: vi.fn(),
  setMetaOrderEvents: vi.fn(),
}))

vi.mock("../src/ads-conversion/order-event-rules", () => ({
  getMetaOrderEvents: mocks.getMetaOrderEvents,
  setMetaOrderEvents: mocks.setMetaOrderEvents,
}))

vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: {
    getAdSignals: mocks.getAdSignals,
    setAdSignals: mocks.setAdSignals,
  },
}))
vi.mock("../src/conversions/service", () => ({
  conversionsService: { countConnectedMetaDestinations: mocks.countMeta },
}))
vi.mock("../src/google-ads/order-purchase", () => ({
  getGoogleAdsOrderPurchase: mocks.getGoogle,
  updateGoogleAdsOrderPurchase: mocks.updateGoogle,
  sendOrderGoogleAdsConversion: vi.fn(),
}))
vi.mock("../src/tiktok-events/service", () => ({
  tiktokEventsService: {
    getConnection: mocks.getTiktok,
    update: mocks.updateTiktok,
  },
}))
vi.mock("../src/tiktok-events/order-purchase", () => ({
  sendOrderTiktokPurchase: vi.fn(),
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { findByIdForWorkspace: mocks.findContactInbox },
}))
vi.mock("../src/meta-conversions/manual-event", () => ({
  sendManualEvent: mocks.sendManualEvent,
}))

import type { OrderModel } from "@chatbotx.io/database/types"
import {
  getOrderAdSignals,
  updateOrderAdSignals,
} from "../src/order/ad-signals"
import { sendOrderPurchaseSignal } from "../src/order/purchase-signal"

const editor = { kind: "api" } as const

const googleView = {
  enabled: false,
  conversionActionId: null,
  conversionActions: [],
  suggestedConversionActionId: null,
  accountReady: false,
}

const tiktokView = (connected: boolean) => ({
  connected,
  status: connected ? "connected" : "notConnected",
  orderPurchaseEnabled: true,
  sendAllOrders: false,
})

const paidOrder = {
  id: "o-1",
  workspaceId: "ws-1",
  number: 7,
  source: "manual",
  status: "accepted",
  paymentStatus: "paid",
  contactInboxId: "ci-1",
  conversationId: "conv-1",
} as unknown as OrderModel

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAdSignals.mockResolvedValue({ meta: true })
  mocks.countMeta.mockResolvedValue(2)
  mocks.getGoogle.mockResolvedValue(googleView)
  mocks.getTiktok.mockResolvedValue(tiktokView(true))
  mocks.findWorkspace.mockResolvedValue({ id: "ws-1" })
  mocks.findContactInbox.mockResolvedValue({ id: "ci-1" })
  mocks.sendManualEvent.mockResolvedValue({ id: "ev-1", status: "sent" })
  mocks.getMetaOrderEvents.mockResolvedValue([])
})

describe("getOrderAdSignals", () => {
  test("reads every platform's switch from where it is stored", async () => {
    expect(await getOrderAdSignals("ws-1")).toEqual({
      meta: { enabled: true, connectedDestinations: 2, orderEvents: [] },
      googleAds: googleView,
      tiktok: {
        enabled: true,
        sendAllOrders: false,
        connected: true,
        status: "connected",
      },
    })
  })
})

describe("updateOrderAdSignals", () => {
  test("changes only the platforms given", async () => {
    await updateOrderAdSignals("ws-1", { meta: { enabled: false } }, editor)
    expect(mocks.setAdSignals).toHaveBeenCalledWith("ws-1", { meta: false })
    expect(mocks.updateGoogle).not.toHaveBeenCalled()
    expect(mocks.updateTiktok).not.toHaveBeenCalled()
  })

  test("passes Google Ads and TikTok to their own services", async () => {
    await updateOrderAdSignals(
      "ws-1",
      {
        googleAds: { enabled: true, conversionActionId: "123" },
        tiktok: { enabled: false },
      },
      editor,
    )
    expect(mocks.updateGoogle).toHaveBeenCalledWith("ws-1", {
      enabled: true,
      conversionActionId: "123",
    })
    expect(mocks.updateTiktok).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      orderPurchaseEnabled: false,
      sendAllOrders: undefined,
    })
  })

  test("refuses TikTok without a connection and saves nothing", async () => {
    mocks.getTiktok.mockResolvedValue(tiktokView(false))
    await expect(
      updateOrderAdSignals(
        "ws-1",
        {
          meta: { enabled: false },
          tiktok: { enabled: true },
        },
        editor,
      ),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    expect(mocks.setAdSignals).not.toHaveBeenCalled()
    expect(mocks.updateTiktok).not.toHaveBeenCalled()
  })

  test("a refused Google action saves nothing else", async () => {
    mocks.updateGoogle.mockRejectedValue(new Error("refused"))
    await expect(
      updateOrderAdSignals(
        "ws-1",
        {
          googleAds: { enabled: true, conversionActionId: "bad" },
          meta: { enabled: false },
        },
        editor,
      ),
    ).rejects.toThrow("refused")
    expect(mocks.setAdSignals).not.toHaveBeenCalled()
  })
})

describe("updateOrderAdSignals: Meta order events", () => {
  test("passes the order events to the rules with the editor", async () => {
    await updateOrderAdSignals(
      "ws-1",
      { meta: { orderEvents: { orderShipped: true, orderCanceled: false } } },
      editor,
    )
    expect(mocks.setMetaOrderEvents).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      events: { orderShipped: true, orderCanceled: false },
      editor,
    })
    expect(mocks.setAdSignals).not.toHaveBeenCalled()
  })

  test("refuses turning one on without a connected Meta destination", async () => {
    mocks.countMeta.mockResolvedValue(0)
    await expect(
      updateOrderAdSignals(
        "ws-1",
        { meta: { enabled: true, orderEvents: { orderCreated: true } } },
        editor,
      ),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    expect(mocks.setMetaOrderEvents).not.toHaveBeenCalled()
    expect(mocks.setAdSignals).not.toHaveBeenCalled()
  })

  test("turning them off needs no connection", async () => {
    mocks.countMeta.mockResolvedValue(0)
    await updateOrderAdSignals(
      "ws-1",
      { meta: { orderEvents: { orderCreated: false } } },
      editor,
    )
    expect(mocks.setMetaOrderEvents).toHaveBeenCalled()
  })
})

describe("sendOrderPurchaseSignal", () => {
  test("sends the Meta Purchase while Meta is on", async () => {
    expect(await sendOrderPurchaseSignal(paidOrder)).toEqual({
      status: "submitted",
      eventId: "ev-1",
      capiStatus: "sent",
    })
  })

  test("skips when the store turned Meta off", async () => {
    mocks.getAdSignals.mockResolvedValue({ meta: false })
    expect(await sendOrderPurchaseSignal(paidOrder)).toEqual({
      status: "skipped",
      reason: "disabled",
    })
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
  })
})
