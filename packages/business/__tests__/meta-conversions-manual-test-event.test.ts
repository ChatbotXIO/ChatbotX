import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  assertSendable: vi.fn(),
  assertEventTimeAccepted: vi.fn(),
  sendTestEvent: vi.fn(),
  sendConversionEvent: vi.fn(),
  isProviderException: vi.fn(),
  resolveContactMessagingId: vi.fn(),
}))

vi.mock("../src/meta-conversions/manual-event", () => ({
  prepareManualEvent: mocks.prepare,
  assertSendable: mocks.assertSendable,
  assertEventTimeAccepted: mocks.assertEventTimeAccepted,
}))
vi.mock("../src/meta-conversions/service", () => ({
  metaConversionsService: { sendTestEvent: mocks.sendTestEvent },
}))
vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  sendConversionEvent: mocks.sendConversionEvent,
}))
vi.mock("../src/meta-conversions/dataset-provisioner", () => ({
  capiDatasetProvisioner: (channel: string) => `provision:${channel}`,
}))
vi.mock("../src/meta-conversions/offline-event", () => ({
  isProviderException: mocks.isProviderException,
}))
vi.mock("../src/meta-conversions/channel-identity", () => ({
  resolveContactMessagingId: mocks.resolveContactMessagingId,
}))

const { sendManualTestEvent } = await import(
  "../src/meta-conversions/manual-test-event"
)
const { CapiTestEventError } = await import(
  "../src/meta-conversions/test-event-error"
)

const occurredAt = new Date("2026-12-04T10:00:00.000Z")
const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "contact-1",
  referral: { ctwaClid: "click-1" },
  sourceId: "psid-1",
}
const input = {
  workspace: { id: "ws-1", targetCountry: "VN" },
  contactInbox,
  event: "purchase" as const,
  value: "100000",
  testEventCode: "TEST12345",
}
const target = {
  channel: "messenger",
  integration: { id: "int-1" },
  inbox: { id: "inbox-1" },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.prepare.mockResolvedValue({
    input: { ...input, eventName: "Purchase", occurredAt },
    fields: { value: "100000", currency: "VND" },
    loaded: target,
  })
  mocks.assertSendable.mockReturnValue(target)
  mocks.sendTestEvent.mockResolvedValue({ contactId: null })
  mocks.resolveContactMessagingId.mockReturnValue("messaging-id")
})

describe("sendManualTestEvent", () => {
  test("posts the real event's name, value and currency for this customer, with the code of this request", async () => {
    await sendManualTestEvent(input)

    expect(mocks.sendTestEvent).toHaveBeenCalledWith({
      channel: "messenger",
      integration: target.integration,
      testEventCode: "TEST12345",
      messagingId: "messaging-id",
      provisionDataset: "provision:messenger",
      send: mocks.sendConversionEvent,
      sample: { eventName: "Purchase", value: "100000", currency: "VND" },
    })
    expect(mocks.resolveContactMessagingId).toHaveBeenCalledWith("messenger", {
      sourceId: "psid-1",
      ctwaClid: "click-1",
    })
  })

  test("is judged exactly like a send: the event's time and the destination are checked first", async () => {
    mocks.assertEventTimeAccepted.mockImplementation(() => {
      throw new Error("too old")
    })

    await expect(sendManualTestEvent(input)).rejects.toThrow("too old")
    expect(mocks.sendTestEvent).not.toHaveBeenCalled()

    mocks.assertEventTimeAccepted.mockReset()
    mocks.assertSendable.mockImplementation(() => {
      throw new Error("not connected")
    })
    await expect(sendManualTestEvent(input)).rejects.toThrow("not connected")
    expect(mocks.sendTestEvent).not.toHaveBeenCalled()
    expect(mocks.assertEventTimeAccepted).toHaveBeenCalledWith(occurredAt)
  })

  test("a code Events Manager would not show, and a disconnected destination, are declared refusals", async () => {
    mocks.sendTestEvent.mockRejectedValueOnce(
      new CapiTestEventError("testEventCodeInvalid"),
    )
    await expect(sendManualTestEvent(input)).rejects.toMatchObject({
      code: "testEventCodeInvalid",
    })

    mocks.sendTestEvent.mockRejectedValueOnce(
      new CapiTestEventError("capiDisconnected"),
    )
    await expect(sendManualTestEvent(input)).rejects.toMatchObject({
      code: "destinationNotConnected",
    })
  })

  test.each([
    ["invalidMessagingId", "contactNoConversation"],
    ["contactNoConversation", "contactNoConversation"],
    ["contactNotFound", "contactNotFound"],
  ] as const)("a customer whose chat cannot carry a test says so (%s), not that the destination is disconnected", async (reason, code) => {
    mocks.sendTestEvent.mockRejectedValueOnce(new CapiTestEventError(reason))

    await expect(sendManualTestEvent(input)).rejects.toMatchObject({ code })
  })

  test("Meta refusing the test is testEventFailed with Meta's own text; anything else is rethrown", async () => {
    const providerError = new Error("(#100) Invalid parameter")
    mocks.isProviderException.mockImplementation(
      (error: unknown) => error === providerError,
    )
    mocks.sendTestEvent.mockRejectedValueOnce(providerError)
    await expect(sendManualTestEvent(input)).rejects.toMatchObject({
      code: "testEventFailed",
      message: "(#100) Invalid parameter",
    })

    mocks.sendTestEvent.mockRejectedValueOnce(new Error("database down"))
    await expect(sendManualTestEvent(input)).rejects.toThrow("database down")
  })
})
