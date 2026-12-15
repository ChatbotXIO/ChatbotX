import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findConnection: vi.fn(),
  updateConnection: vi.fn(),
  upsertConnection: vi.fn(),
  checkToken: vi.fn(),
  findEventByEventId: vi.fn(),
  insertEvent: vi.fn(),
  findEvent: vi.fn(),
  setEventStatus: vi.fn(),
  findDetail: vi.fn(),
  findInbox: vi.fn(),
  findWorkspace: vi.fn(),
  enqueue: vi.fn(),
  getJob: vi.fn(),
  track: vi.fn(),
  decrypt: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  tiktokEventsRepository: {
    findConnection: mocks.findConnection,
    updateConnection: mocks.updateConnection,
    upsertConnection: mocks.upsertConnection,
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
  integrationQueue: { getJob: mocks.getJob },
}))
vi.mock("@chatbotx.io/integration-tiktok/apis/events", async (original) => ({
  isTiktokTokenRefused: (
    await original<
      typeof import("@chatbotx.io/integration-tiktok/apis/events")
    >()
  ).isTiktokTokenRefused,
  trackTiktokEvents: mocks.track,
  checkTiktokEventsToken: mocks.checkToken,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: {
    decryptObject: mocks.decrypt,
    encryptObject: async (value: unknown) => ({ sealed: value }),
  },
}))

import type { OrderModel } from "@chatbotx.io/database/types"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { deliverTiktokConversionEvent } from "../src/tiktok-events/deliver"
import {
  buildTiktokPurchasePayload,
  hashTiktokUser,
  sendOrderTiktokPurchase,
} from "../src/tiktok-events/order-purchase"
import { tiktokSendJobId } from "../src/tiktok-events/record-event"
import { tiktokEventsService } from "../src/tiktok-events/service"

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
  workspaceId: "ws-1",
  tokenRefusedAt: null as Date | null,
  pixelCode: "C4ABCDEF12345",
  accessToken: { blob: "x" },
  testEventCode: null,
  sendAllOrders: false,
  orderPurchaseEnabled: true,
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
    expect(result).toEqual({
      status: "submitted",
      eventId: "row-1",
      state: "queued",
    })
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

  test("answers how the recorded event stands when asked again", async () => {
    mocks.findEventByEventId.mockResolvedValue({
      id: "row-0",
      workspaceId: "ws-1",
      status: "sent",
    })
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "submitted",
      eventId: "row-0",
      state: "sent",
    })
    expect(mocks.insertEvent).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failed enqueue keeps the event recorded for the sweeper", async () => {
    mocks.enqueue.mockRejectedValueOnce(new Error("redis down"))
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "submitted",
      eventId: "row-1",
      state: "recorded",
    })
  })

  test("asked again, a pending event whose job is gone is queued again", async () => {
    const remove = vi.fn()
    mocks.findEventByEventId.mockResolvedValue({
      id: "row-0",
      workspaceId: "ws-1",
      status: "pending",
    })
    mocks.getJob.mockResolvedValue({
      getState: async () => "completed",
      remove,
    })
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "submitted",
      eventId: "row-0",
      state: "queued",
    })
    expect(remove).toHaveBeenCalled()
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { tiktokConversionEventId: "row-0", workspaceId: "ws-1" },
      }),
      { jobId: tiktokSendJobId("row-0") },
    )
  })

  test("asked again, a pending event with a live job is left alone", async () => {
    mocks.findEventByEventId.mockResolvedValue({
      id: "row-0",
      workspaceId: "ws-1",
      status: "pending",
    })
    mocks.getJob.mockResolvedValue({ getState: async () => "delayed" })
    expect((await sendOrderTiktokPurchase(order)).status).toBe("submitted")
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("skips while order reports are turned off", async () => {
    mocks.findConnection.mockResolvedValue({
      ...connection,
      orderPurchaseEnabled: false,
    })
    expect(await sendOrderTiktokPurchase(order)).toEqual({
      status: "skipped",
      reason: "disabled",
    })
    expect(mocks.insertEvent).not.toHaveBeenCalled()
  })

  test.each([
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
  const pendingRow = {
    id: "row-1",
    status: "pending",
    pixelCode: "C4ABCDEF12345",
    payload: { event: "x" },
  }

  test("an event recorded for another pixel is skipped, never sent to the new one", async () => {
    mocks.findEvent.mockResolvedValue({ ...pendingRow, pixelCode: "OLDPIXEL" })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.track).not.toHaveBeenCalled()
    expect(mocks.setEventStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "skipped", error: "pixelChanged" }),
    )
  })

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

  test("fails a refused token at once and marks the connection", async () => {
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
    expect(mocks.updateConnection).toHaveBeenCalledWith("ws-1", {
      tokenRefusedAt: expect.any(Date),
    })
  })

  test("clears a refused token once TikTok accepts a send", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.findConnection.mockResolvedValue({
      ...connection,
      tokenRefusedAt: new Date("2026-12-12T00:00:00Z"),
    })
    mocks.track.mockResolvedValue({ ok: true, requestId: "r" })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.updateConnection).toHaveBeenCalledWith("ws-1", {
      tokenRefusedAt: null,
    })
  })

  test("does not mark the connection for an event TikTok refused", async () => {
    mocks.findEvent.mockResolvedValue(pendingRow)
    mocks.track.mockResolvedValue({
      ok: false,
      retryable: false,
      code: 40_002,
      message: "bad field",
    })
    await deliverTiktokConversionEvent(input, {
      attempt: 1,
      isFinalAttempt: false,
    })
    expect(mocks.updateConnection).not.toHaveBeenCalled()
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

describe("tiktokEventsService.connect", () => {
  const input = {
    workspaceId: "ws-1",
    pixelCode: "c4abcdef12345",
    accessToken: "a-token-long-enough-for-tiktok",
  }

  beforeEach(() => {
    mocks.upsertConnection.mockResolvedValue({
      ...connection,
      createdAt: new Date("2026-12-13T00:00:00Z"),
    })
  })

  test("refuses a token TikTok will not take and saves nothing", async () => {
    mocks.checkToken.mockResolvedValue({
      status: "refused",
      code: 40_105,
      message: "invalid token",
    })
    await expect(tiktokEventsService.connect(input)).rejects.toMatchObject({
      code: "tiktokPermissionDenied",
    })
    expect(mocks.upsertConnection).not.toHaveBeenCalled()
  })

  test("saves a checked token", async () => {
    mocks.checkToken.mockResolvedValue({ status: "valid" })
    const view = await tiktokEventsService.connect(input)
    expect(mocks.checkToken).toHaveBeenCalledWith({
      accessToken: input.accessToken,
      pixelCode: "C4ABCDEF12345",
    })
    expect(view).toMatchObject({
      connected: true,
      status: "connected",
      tokenVerified: true,
    })
  })

  test("saves the token when TikTok cannot be reached", async () => {
    mocks.checkToken.mockResolvedValue({
      status: "unverified",
      message: "timeout",
    })
    expect(await tiktokEventsService.connect(input)).toMatchObject({
      tokenVerified: false,
    })
  })
})
