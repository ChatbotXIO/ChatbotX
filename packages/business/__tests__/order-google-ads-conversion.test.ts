import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getOrderPurchase: vi.fn(),
  getConsent: vi.fn(),
  record: vi.fn(),
  findGoogleClickAttribution: vi.fn(),
  findLatestGoogleClickInboxByContact: vi.fn(),
  getSetup: vi.fn(),
  updateOrderPurchase: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    findGoogleClickAttribution: mocks.findGoogleClickAttribution,
  },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    findLatestGoogleClickInboxByContact:
      mocks.findLatestGoogleClickInboxByContact,
  },
}))
vi.mock("../src/google-ads-settings/service", () => ({
  googleAdsSettingsService: {
    getOrderPurchase: mocks.getOrderPurchase,
    getConsent: mocks.getConsent,
    updateOrderPurchase: mocks.updateOrderPurchase,
  },
}))
vi.mock("../src/integration-google-ads/service", () => ({
  integrationGoogleAdsService: { getSetup: mocks.getSetup },
}))
vi.mock("../src/google-ads/record-conversion", () => ({
  recordGoogleAdsConversion: mocks.record,
}))

import {
  getGoogleAdsOrderPurchase,
  sendOrderGoogleAdsConversion,
  updateGoogleAdsOrderPurchase,
} from "../src/google-ads/order-purchase"

const order = {
  id: "900",
  workspaceId: "1",
  contactId: "50",
  contactInboxId: "70",
  total: 400_000,
  currency: "vnd",
} as never

const notProvided = {
  adUserData: { type: "notProvided" },
  adPersonalization: { type: "notProvided" },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getOrderPurchase.mockResolvedValue({
    enabled: true,
    conversionActionId: "123",
  })
  mocks.getConsent.mockResolvedValue({ status: "absent", consent: notProvided })
  mocks.findGoogleClickAttribution.mockResolvedValue({ id: "70" })
  mocks.record.mockResolvedValue({ status: "queued", event: { id: "e1" } })
})

describe("sendOrderGoogleAdsConversion", () => {
  test("reports the order once, by its id, with its value and currency", async () => {
    await expect(sendOrderGoogleAdsConversion(order)).resolves.toEqual({
      status: "submitted",
      eventId: "e1",
    })
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "order",
        contactInboxId: "70",
        conversionActionId: "123",
        value: "400000",
        currency: "vnd",
        dedupMode: "id",
        dedupId: "900",
      }),
    )
  })

  test("is skipped while the workspace has not turned it on", async () => {
    mocks.getOrderPurchase.mockResolvedValue({
      enabled: false,
      conversionActionId: "123",
    })
    await expect(sendOrderGoogleAdsConversion(order)).resolves.toEqual({
      status: "skipped",
      reason: "notConfigured",
    })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("falls back to the customer's latest clicked conversation", async () => {
    mocks.findGoogleClickAttribution.mockResolvedValue(null)
    mocks.findLatestGoogleClickInboxByContact.mockResolvedValue({ id: "71" })
    await sendOrderGoogleAdsConversion(order)
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "71" }),
    )
  })

  test("a customer without a Google click is answered with Google's refusal", async () => {
    mocks.record.mockResolvedValue({ status: "noClick" })
    await expect(sendOrderGoogleAdsConversion(order)).resolves.toEqual({
      status: "skipped",
      reason: "noClick",
    })
  })

  test("an unreadable consent sends nothing", async () => {
    mocks.getConsent.mockResolvedValue({ status: "invalid" })
    await expect(sendOrderGoogleAdsConversion(order)).resolves.toEqual({
      status: "skipped",
      reason: "consentInvalid",
    })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("an error is logged and answered, never thrown", async () => {
    mocks.record.mockRejectedValue(new Error("boom"))
    await expect(sendOrderGoogleAdsConversion(order)).resolves.toEqual({
      status: "skipped",
      reason: "error",
    })
  })
})

describe("order settings", () => {
  const setup = {
    readiness: "ready",
    integration: {
      conversionActions: [
        {
          id: "1",
          name: "Lead",
          category: "SUBMIT_LEAD_FORM",
          status: "ENABLED",
        },
        { id: "2", name: "Old", category: "PURCHASE", status: "REMOVED" },
        { id: "3", name: "Purchase", category: "PURCHASE", status: "ENABLED" },
      ],
    },
  }

  test("lists sendable actions and suggests the first purchase one", async () => {
    mocks.getSetup.mockResolvedValue(setup)
    mocks.getOrderPurchase.mockResolvedValue({
      enabled: false,
      conversionActionId: null,
    })
    const view = await getGoogleAdsOrderPurchase("1")
    expect(view.conversionActions.map((action) => action.id)).toEqual([
      "1",
      "3",
    ])
    expect(view.suggestedConversionActionId).toBe("3")
    expect(view.accountReady).toBe(true)
  })

  test("refuses to turn on with an action that cannot receive conversions", async () => {
    mocks.getSetup.mockResolvedValue(setup)
    await expect(
      updateGoogleAdsOrderPurchase("1", {
        enabled: true,
        conversionActionId: "2",
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(mocks.updateOrderPurchase).not.toHaveBeenCalled()
  })
})
