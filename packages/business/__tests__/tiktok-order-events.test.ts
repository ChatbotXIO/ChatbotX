import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isEnabled: vi.fn(),
  findConnection: vi.fn(),
  findEventByEventId: vi.fn(),
  insertEvent: vi.fn(),
  findEvent: vi.fn(),
  setEventStatus: vi.fn(),
  findDetail: vi.fn(),
  findInbox: vi.fn(),
  findWorkspace: vi.fn(),
  enqueue: vi.fn(),
  track: vi.fn(),
  decrypt: vi.fn(),
}))

vi.mock("../src/enterprise/tenant/platform-features", () => ({
  isPlatformFeatureEnabled: mocks.isEnabled,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  tiktokEventsRepository: {
    findConnection: mocks.findConnection,
    findEventByEventId: mocks.findEventByEventId,
    insertEvent: mocks.insertEvent,
    findEvent: mocks.findEvent,
    setEventStatus: mocks.setEventStatus,
  },
  orderRepository: { findDetail: mocks.findDetail },
  inboxRepository: { findById: mocks.findInbox },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    sendTiktokConversionEvent: "sendTiktokConversionEvent",
  },
  enqueueIntegrationJob: mocks.enqueue,
}))
vi.mock("@chatbotx.io/integration-tiktok/apis/events", () => ({
  trackTiktokEvents: mocks.track,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: { decryptObject: mocks.decrypt },
}))

import type { OrderModel } from "@chatbotx.io/database/types"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { deliverTiktokConversionEvent } from "../src/tiktok-events/deliver"
import {
  buildTiktokPurchasePayload,
  hashTiktokUser,
  sendOrderTiktokPurchase,
  tiktokSendJobId,
} from "../src/tiktok-events/order-purchase"

const order = {
  id: "101",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  contactId: "c-1",
  number: 1042,
  total: 250_000,
  currency: "VND",
  customerPhone: "0912 345 678",
  customerEmail: " Buyer@Example.com ",
  paidAt: new Date("2026-12-11T08:00:00Z"),
} as unknown as OrderModel

const connection = {
  pixelCode: "C4ABCDEF12345",
  accessToken: { blob: "x" },
  testEventCode: null,
  sendAllOrders: false,
}

const line = {
  productId: "p-1",
  variantId: null,
  sku: "SHIRT-M",
  name: "Shirt",
  unitPrice: 125_000,
  quantity: 2,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isEnabled.mockResolvedValue(true)
  mocks.findConnection.mockResolvedValue(connection)
  mocks.findEventByEventId.mockResolvedValue(null)
  mocks.findInbox.mockResolvedValue({ workspaceId: "ws-1", channel: "tiktok" })
  mocks.findWorkspace.mockResolvedValue({ targetCountry: "VN" })
  mocks.findDetail.mockResolvedValue({ items: [line] })
  mocks.insertEvent.mockImplementation((input) => ({
    id: "row-1",
    ...input,
  }))
  mocks.decrypt.mockResolvedValue({ accessToken: "token" })
})

describe("hashTiktokUser", () => {
  test("hashes the E.164 phone, the normalized email and the contact id", async () => {
    const user = await hashTiktokUser({
      phone: "0912 345 678",
      email: " Buyer@Example.com ",
      contactId: "c-1",
      targetCountry: "VN",
    })
    expect(user).toEqual({
      phone: await sha256Hex("+84912345678"),
      email: await sha256Hex("buyer@example.com"),
      external_id: await sha256Hex("c-1"),
    })
  })

  test("leaves out what does not normalize", async () => {
    const user = await hashTiktokUser({
      phone: "12",
      email: "not-an-email",
      contactId: null,
      targetCountry: "VN",
    })
    expect(user).toEqual({})
  })
})

describe("buildTiktokPurchasePayload", () => {
  test("is a Purchase keyed by the order with its lines", () => {
    const payload = buildTiktokPurchasePayload({
      order,
      lines: [line],
      user: { phone: "h" },
      occurredAt: new Date("2026-12-11T08:00:00Z"),
    })
    expect(payload).toEqual({
      event: "Purchase",
      event_time: 1_796_976_000,
      event_id: "order-purchase-101",
      user: { phone: "h" },
      properties: {
        currency: "VND",
        value: 250_000,
        order_id: "1042",
        content_type: "product",
        contents: [
          {
            content_id: "SHIRT-M",
            content_name: "Shirt",
            quantity: 2,
            price: 125_000,
          },
        ],
      },
    })
  })
})

describe("sendOrderTiktokPurchase", () => {
  test("records the event and queues its send once", async () => {
    const result = await sendOrderTiktokPurchase(order)
    expect(result).toEqual({ status: "submitted", eventId: "row-1" })
    expect(mocks.insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "order-purchase-101",
        pixelCode: "C4ABCDEF12345",
        value: 250_000,
      }),
    )
    const [, options] = mocks.enqueue.mock.calls[0] ?? []
    expect(options.jobId).toBe(tiktokSendJobId("row-1"))
    expect(options.jobId).not.toContain(":")
  })

  test("answers the recorded event when asked again", async () => {
    mocks.findEventByEventId.mockResolvedValue({ id: "row-0" })
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "submitted",
      eventId: "row-0",
    })
    expect(mocks.insertEvent).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test.each([
    ["featureDisabled", () => mocks.isEnabled.mockResolvedValue(false)],
    ["notConnected", () => mocks.findConnection.mockResolvedValue(null)],
    [
      "notTiktokOrder",
      () =>
        mocks.findInbox.mockResolvedValue({
          workspaceId: "ws-1",
          channel: "messenger",
        }),
    ],
  ])("skips with %s", async (reason, arrange) => {
    arrange()
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "skipped",
      reason,
    })
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("reports any channel's order with send all orders on", async () => {
    mocks.findInbox.mockResolvedValue({ channel: "messenger" })
    mocks.findConnection.mockResolvedValue({
      ...connection,
      sendAllOrders: true,
    })
    expect((await sendOrderTiktokPurchase(order)).status).toBe("submitted")
  })

  test("skips a buyer TikTok cannot match", async () => {
    expect(
      await sendOrderTiktokPurchase({
        ...order,
        customerPhone: null,
        customerEmail: null,
      }),
    ).toEqual({ status: "skipped", reason: "noCustomerIdentity" })
  })
})

describe("deliverTiktokConversionEvent", () => {
  const input = { tiktokConversionEventId: "row-1", workspaceId: "ws-1" }
  const pendingRow = { id: "row-1", status: "pending", payload: { event: "x" } }

  test("marks the event sent", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.track.mockResolvedValue({ ok: true, requestId: "r" })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.track).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: "token",
        pixelCode: "C4ABCDEF12345",
        events: [pendingRow.payload],
      }),
    )
    expect(mocks.setEventStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "sent" }),
    )
  })

  test("leaves a sent event alone", async () => {
    mocks.findEvent.mockResolvedValue({ ...pendingRow, status: "sent" })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.track).not.toHaveBeenCalled()
  })

  test("throws a retryable refusal before the last attempt", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.track.mockResolvedValue({
      ok: false,
      retryable: true,
      code: 50_000,
      message: "busy",
    })
    await expect(
      deliverTiktokConversionEvent(input, {
        attempt: 1,
        isFinalAttempt: false,
      }),
    ).rejects.toThrow("busy")
  })

  test("fails a refusal on the last attempt", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.track.mockResolvedValue({
      ok: false,
      retryable: false,
      code: 40_001,
      message: "bad token",
    })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.setEventStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: "40001: bad token" }),
    )
  })

  test("skips when the connection was removed", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.findConnection.mockResolvedValue(null)
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.setEventStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "skipped", error: "notConnected" }),
    )
    expect(mocks.track).not.toHaveBeenCalled()
  })
})
