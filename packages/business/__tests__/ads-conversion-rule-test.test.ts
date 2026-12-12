import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findOrFail: vi.fn(),
  findEventIntegration: vi.fn(),
  sendTestEvent: vi.fn(),
  sendConversionEvent: vi.fn(),
}))

vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: { findOrFail: mocks.findOrFail },
}))
vi.mock("../src/meta-conversions/delivery", () => ({
  findEventIntegration: mocks.findEventIntegration,
}))
vi.mock("../src/meta-conversions/service", () => ({
  metaConversionsService: { sendTestEvent: mocks.sendTestEvent },
}))
vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  sendConversionEvent: mocks.sendConversionEvent,
  ensureDataset: vi.fn(),
  buildDatasetName: vi.fn(),
}))

const { testAdsConversionRule } = await import(
  "../src/ads-conversion/rule-test"
)

const rule = (overrides: object = {}) => ({
  id: "301",
  workspaceId: "1",
  channel: "messenger",
  integrationWhatsappId: null,
  integrationMessengerId: "201",
  integrationInstagramId: null,
  eventType: "lead",
  valueSource: "none",
  value: null,
  currency: null,
  ...overrides,
})

const input = {
  workspaceId: "1",
  id: "301",
  testEventCode: "TEST1",
  contact: "id:c-1",
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findOrFail.mockResolvedValue(rule())
  mocks.findEventIntegration.mockResolvedValue({ id: "201", workspaceId: "1" })
  mocks.sendTestEvent.mockResolvedValue({ contactId: "c-1" })
})

describe("testAdsConversionRule", () => {
  test("posts the rule's event to Test Events with the request's code and contact, nothing stored", async () => {
    const result = await testAdsConversionRule(input)

    expect(result).toEqual({ contactId: "c-1" })
    expect(mocks.findEventIntegration).toHaveBeenCalledWith("messenger", {
      integrationId: "201",
      workspaceId: "1",
    })
    expect(mocks.sendTestEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "messenger",
        testEventCode: "TEST1",
        contact: "id:c-1",
        sample: { eventName: "LeadSubmitted" },
        send: mocks.sendConversionEvent,
      }),
    )
  })

  test.each([
    [
      "a fixed value",
      {
        eventType: "purchase",
        valueSource: "fixed",
        value: "9.5",
        currency: "USD",
      },
      { eventName: "Purchase", value: "9.5", currency: "USD" },
    ],
    [
      "an order total without an order-backed amount",
      { eventType: "orderShipped", valueSource: "orderTotal", currency: null },
      { eventName: "OrderShipped" },
    ],
    [
      "no value",
      { eventType: "orderCanceled" },
      { eventName: "OrderCanceled" },
    ],
  ])("a rule with %s posts what it would report", async (_label, change, sample) => {
    mocks.findOrFail.mockResolvedValue(rule(change))

    await testAdsConversionRule(input)

    expect(mocks.sendTestEvent.mock.calls[0]?.[0].sample).toEqual(sample)
  })

  test("a code is required and malformed ones are refused before anything is read", async () => {
    for (const testEventCode of ["", "bad code!"]) {
      await expect(
        testAdsConversionRule({ ...input, testEventCode }),
      ).rejects.toThrow()
    }
    await expect(
      testAdsConversionRule({
        workspaceId: "1",
        id: "301",
        testEventCode: "T1",
      } as never),
    ).rejects.toThrow()
    expect(mocks.findOrFail).not.toHaveBeenCalled()
    expect(mocks.sendTestEvent).not.toHaveBeenCalled()
  })

  test("passes the member access guard through, and a gone integration or unsupported channel is refused", async () => {
    const assertContactAccess = vi.fn()
    await testAdsConversionRule(input, {
      assertContactAccess,
      canMatchByEmailOrPhone: false,
    })
    expect(mocks.sendTestEvent.mock.calls[0]?.[0].assertContactAccess).toBe(
      assertContactAccess,
    )
    expect(mocks.sendTestEvent.mock.calls[0]?.[0].canMatchByEmailOrPhone).toBe(
      false,
    )

    mocks.findEventIntegration.mockResolvedValue(null)
    await expect(testAdsConversionRule(input)).rejects.toMatchObject({
      code: "notFound",
    })

    mocks.findOrFail.mockResolvedValue(rule({ channel: "facebook" }))
    await expect(testAdsConversionRule(input)).rejects.toMatchObject({
      code: "channelUnsupported",
    })
  })
})
