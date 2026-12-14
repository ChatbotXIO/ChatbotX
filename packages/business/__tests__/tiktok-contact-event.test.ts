import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findConnection: vi.fn(),
  findEventByEventId: vi.fn(),
  insertEvent: vi.fn(),
  findContact: vi.fn(),
  findWorkspace: vi.fn(),
  enqueue: vi.fn(),
  getJob: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  tiktokEventsRepository: {
    findConnection: mocks.findConnection,
    findEventByEventId: mocks.findEventByEventId,
    insertEvent: mocks.insertEvent,
  },
  inboxRepository: {},
  orderRepository: {},
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueIntegrationJob: mocks.enqueue,
  integrationQueue: { getJob: mocks.getJob },
  IntegrationJobAction: {
    sendTiktokConversionEvent: "sendTiktokConversionEvent",
  },
}))
vi.mock("../src/contact/service", () => ({
  contactService: { findById: mocks.findContact },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))

import {
  recordTiktokContactEvent,
  tiktokContactEventId,
} from "../src/tiktok-events/contact-event"

const SHA256_HEX = /^[0-9a-f]{64}$/

const input = {
  workspaceId: "1",
  contactId: "7",
  eventName: "Lead",
  eventKey: "flow-step:5:order:A-1",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findConnection.mockResolvedValue({ pixelCode: "PIXEL" })
  mocks.findEventByEventId.mockResolvedValue(null)
  mocks.findContact.mockResolvedValue({
    id: "7",
    phoneNumber: "+84901234567",
    email: "a@example.com",
  })
  mocks.findWorkspace.mockResolvedValue({ id: "1", targetCountry: "VN" })
  mocks.insertEvent.mockImplementation((values) =>
    Promise.resolve({ id: "900", workspaceId: values.workspaceId }),
  )
})

describe("recordTiktokContactEvent", () => {
  test("records the event with hashed identity and queues its send", async () => {
    const outcome = await recordTiktokContactEvent({
      ...input,
      value: "49.90",
      currency: "vnd",
      orderId: "A-1",
    })

    expect(outcome).toEqual({
      status: "recorded",
      state: "queued",
      eventRowId: "900",
      created: true,
    })
    const row = mocks.insertEvent.mock.calls[0]?.[0]
    expect(row).toMatchObject({
      workspaceId: "1",
      orderId: null,
      contactId: "7",
      eventName: "Lead",
      value: 49.9,
      currency: "VND",
      pixelCode: "PIXEL",
    })
    expect(row.eventId).toBe(await tiktokContactEventId(input.eventKey))
    expect(row.payload.properties).toEqual({
      value: 49.9,
      currency: "VND",
      order_id: "A-1",
    })
    expect(row.payload.user.phone).toMatch(SHA256_HEX)
    expect(row.payload.user.email).toMatch(SHA256_HEX)
    expect(JSON.stringify(row.payload)).not.toContain("a@example.com")
    expect(mocks.enqueue).toHaveBeenCalledWith(
      {
        type: "sendTiktokConversionEvent",
        data: { tiktokConversionEventId: "900", workspaceId: "1" },
      },
      { jobId: "tiktok-event-send-900" },
    )
  })

  test("an event without a value carries no value", async () => {
    await recordTiktokContactEvent(input)
    expect(mocks.insertEvent.mock.calls[0]?.[0].payload.properties).toEqual({})
  })

  test("the same key is reported once", async () => {
    mocks.findEventByEventId.mockResolvedValue({
      id: "800",
      workspaceId: "1",
      status: "failed",
    })
    expect(await recordTiktokContactEvent(input)).toEqual({
      status: "recorded",
      state: "failed",
      eventRowId: "800",
      created: false,
    })
    expect(mocks.findContact).not.toHaveBeenCalled()
    expect(mocks.insertEvent).not.toHaveBeenCalled()
  })

  test("refuses without a connection, a matchable contact or a valid value", async () => {
    mocks.findConnection.mockResolvedValueOnce(null)
    expect(await recordTiktokContactEvent(input)).toEqual({
      status: "refused",
      reason: "notConnected",
    })

    mocks.findContact.mockResolvedValueOnce({
      id: "7",
      phoneNumber: null,
      email: null,
    })
    expect(await recordTiktokContactEvent(input)).toEqual({
      status: "refused",
      reason: "noCustomerIdentity",
    })

    for (const money of [
      { value: "abc", currency: "VND" },
      { value: "10" },
      { currency: "VND" },
      { value: "10", currency: "VNDX" },
    ]) {
      expect(await recordTiktokContactEvent({ ...input, ...money })).toEqual({
        status: "refused",
        reason: "invalidValue",
      })
    }
    expect(mocks.insertEvent).not.toHaveBeenCalled()
  })

  test("a concurrent run that recorded first is reported as that record stands", async () => {
    mocks.insertEvent.mockResolvedValueOnce(null)
    mocks.findEventByEventId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "801", workspaceId: "1", status: "sent" })
    expect(await recordTiktokContactEvent(input)).toEqual({
      status: "recorded",
      state: "sent",
      eventRowId: "801",
      created: false,
    })
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a failed enqueue leaves the event recorded, not lost", async () => {
    mocks.enqueue.mockRejectedValueOnce(new Error("redis down"))
    expect(await recordTiktokContactEvent(input)).toMatchObject({
      status: "recorded",
      state: "recorded",
      eventRowId: "900",
    })
  })
})
