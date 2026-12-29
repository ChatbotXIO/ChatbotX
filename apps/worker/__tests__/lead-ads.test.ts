import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Hoist mock references
// ---------------------------------------------------------------------------

const {
  mockIdentify,
  mockFindMatching,
  mockIncrementLeadsHandled,
  mockClaim,
  mockRelease,
  mockSetFormName,
  mockGetLeadgenFormName,
  mockSetRichSystemFieldByKey,
  mockContactUpdate,
  mockSetValueByKey,
  mockGetLead,
  mockDetect,
  mockGetLeadAdAttribution,
  mockSetAdAttribution,
  mockMarkAttemptDone,
  mockIsAttemptCurrent,
  mockLinkExistingContact,
  mockLinkNewContact,
  mockAcceptReceipt,
  mockResolveBinding,
} = vi.hoisted(() => ({
  mockIdentify: vi.fn(),
  mockFindMatching: vi.fn(),
  mockIncrementLeadsHandled: vi.fn(),
  mockClaim: vi.fn(),
  mockRelease: vi.fn(),
  mockSetFormName: vi.fn(),
  mockGetLeadgenFormName: vi.fn(),
  mockSetRichSystemFieldByKey: vi.fn(),
  mockContactUpdate: vi.fn(),
  mockSetValueByKey: vi.fn(),
  mockGetLead: vi.fn(),
  mockDetect: vi.fn(),
  mockGetLeadAdAttribution: vi.fn(),
  mockSetAdAttribution: vi.fn(),
  mockMarkAttemptDone: vi.fn(),
  mockIsAttemptCurrent: vi.fn(),
  mockLinkExistingContact: vi.fn(),
  mockLinkNewContact: vi.fn(),
  mockAcceptReceipt: vi.fn(),
  mockResolveBinding: vi.fn(),
}))

class MockAdsLeadErasedError extends Error {}

const RICH_FIELDS = [
  "phone",
  "phone_number",
  "email",
  "full_name",
  "first_name",
  "last_name",
]

vi.mock("@chatbotx.io/business", () => ({
  AdsLeadErasedError: MockAdsLeadErasedError,
  isRichSystemContactField: (name: string) => RICH_FIELDS.includes(name),
  contactService: {
    setRichSystemFieldByKey: mockSetRichSystemFieldByKey,
    update: mockContactUpdate,
  },
  contactCustomFieldService: { setValueByKey: mockSetValueByKey },
  facebookLeadAdsAutomationService: {
    findMatching: mockFindMatching,
    incrementLeadsHandled: mockIncrementLeadsHandled,
  },
  facebookLeadAdsLeadService: {
    claim: mockClaim,
    release: mockRelease,
    setFormName: mockSetFormName,
    setAdAttribution: mockSetAdAttribution,
    markAttemptDone: mockMarkAttemptDone,
    isAttemptCurrent: mockIsAttemptCurrent,
    touchHeartbeat: vi.fn(),
    linkExistingContact: mockLinkExistingContact,
    linkNewContact: mockLinkNewContact,
    acceptReceipt: mockAcceptReceipt,
    readRolloutMode: vi.fn().mockResolvedValue("legacy"),
  },
  webhookRouteService: { resolveBinding: mockResolveBinding },
}))

vi.mock("@chatbotx.io/integration-messenger/apis/leadgen", () => ({
  getLead: mockGetLead,
  getLeadAdAttribution: mockGetLeadAdAttribution,
  getLeadgenFormName: mockGetLeadgenFormName,
}))

vi.mock("../src/services/integrations", () => ({
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: mockIdentify,
  },
}))

vi.mock("../src/integration/handlers/received-message", () => ({
  detectContactAndConversation: mockDetect,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const mockLogProviderError = vi.fn()
vi.mock("@chatbotx.io/business/ads-lead/ingress", () => ({
  bringReceiptForward: vi.fn(),
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: (...args: unknown[]) => mockLogProviderError(...args),
}))

const { processLeadgen } = await import("../src/integration/handlers/lead-ads")

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const JOB = {
  integrationType: "messenger",
  integrationIdentifier: "page-1",
  leadgenId: "lead-1",
  formId: "form-1",
  adgroupId: "adgroup-1",
  receiptScope: {
    workspaceId: "ws-1",
    integrationId: "int-1",
    ownerUserId: null,
    appId: "app-1",
    routeFamily: "platform",
    stampedAt: "2026-12-27T00:00:00.000Z",
  },
}

/** The Page's binding now: connected through app-1, in a root-tenant workspace. */
const PAGE_BINDING = {
  workspaceId: "ws-1",
  integrationId: "int-1",
  pageAppId: "app-1",
  workspaceOwnerId: "owner-1",
  tenantOwnerId: null,
}

/**
 * `defaultJobOptions.attempts` is 2. The handler only writes an `ErrorLog` row
 * once the retries are spent, so the default fixture is the final attempt.
 */
const bullJob = (attemptsMade = 1) =>
  ({ attemptsMade, opts: { attempts: 2 } }) as never

const INBOX = { id: "inbox-1", workspaceId: "ws-1", channel: "messenger" }
const INTEGRATION_ROW = {
  id: "int-1",
  auth: {
    tokens: { accessToken: "page-token" },
    metadata: { version: "v23.0" },
  },
}

const INBOX_URL =
  "https://business.facebook.com/latest/26669534262722585?nav_ref=thread_view_by_psid"

function leadWith(fields: Array<{ name: string; values: string[] }>) {
  return {
    id: "lead-1",
    created_time: "2026-07-23T13:30:50+0000",
    field_data: fields,
  }
}

function primeResolvers() {
  mockIdentify.mockResolvedValue({
    inbox: INBOX,
    integrationRow: INTEGRATION_ROW,
  })
  mockIsAttemptCurrent.mockResolvedValue(true)
  mockLinkExistingContact.mockResolvedValue(true)
  mockClaim.mockResolvedValue({ kind: "claimed", id: "claim-1" })
  mockGetLeadAdAttribution.mockResolvedValue({ id: "lead-1" })
  mockSetAdAttribution.mockResolvedValue(undefined)
  mockDetect.mockResolvedValue({
    contact: { id: "contact-1" },
    contactInbox: { id: "ci-1" },
    conversation: { id: "conv-1" },
    isNewContact: false,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResolveBinding.mockResolvedValue(PAGE_BINDING)
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("processLeadgen", () => {
  test("no matching automation: does nothing", async () => {
    mockIdentify.mockResolvedValue({
      inbox: INBOX,
      integrationRow: INTEGRATION_ROW,
    })
    mockFindMatching.mockResolvedValue(undefined)

    await processLeadgen(JOB, bullJob())

    expect(mockClaim).not.toHaveBeenCalled()
    expect(mockGetLead).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
  })

  test("dedup: a re-delivered lead (claim returns null) is a no-op", async () => {
    mockIdentify.mockResolvedValue({
      inbox: INBOX,
      integrationRow: INTEGRATION_ROW,
    })
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockClaim.mockResolvedValue({ kind: "skipped" })

    await processLeadgen(JOB, bullJob())

    expect(mockGetLead).not.toHaveBeenCalled()
    expect(mockDetect).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
  })

  test("failure after the claim: releases it and rethrows so the retry reprocesses", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockRejectedValue(new Error("graph 500"))

    await expect(processLeadgen(JOB, bullJob())).rejects.toThrow("graph 500")

    expect(mockRelease).toHaveBeenCalledWith({ id: "claim-1" })
    expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
  })

  test("failure after the claim: a failing release does not mask the original error", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockDetect.mockRejectedValue(new Error("mac quota exceeded"))
    mockRelease.mockRejectedValue(new Error("db down"))

    await expect(processLeadgen(JOB, bullJob())).rejects.toThrow(
      "mac quota exceeded",
    )

    expect(mockRelease).toHaveBeenCalledWith({ id: "claim-1" })
  })

  // `attempts: 2` means an ungated log would write two rows for one logical
  // failure — the same double-count the terminal-only rule elsewhere avoids.
  test("failure on a non-final attempt: no error-log row until retries are spent", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockRejectedValue(new Error("graph 500"))

    await expect(processLeadgen(JOB, bullJob(0))).rejects.toThrow("graph 500")

    expect(mockLogProviderError).not.toHaveBeenCalled()
    expect(mockRelease).toHaveBeenCalledWith({ id: "claim-1" })
  })

  test("failure on the final attempt: writes one error-log row", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockRejectedValue(new Error("graph 500"))

    await expect(processLeadgen(JOB, bullJob())).rejects.toThrow("graph 500")

    expect(mockLogProviderError).toHaveBeenCalledTimes(1)
    expect(mockLogProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "facebook-ads",
        workspaceId: "ws-1",
      }),
    )
  })

  test("no inbox_url: skips contact creation and counter", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "email", values: ["a@b.com"] }]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockDetect).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
  })

  test("specific-form mapping: routes system vs custom targets and counts", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [
        { key: "email", label: "Email", type: "EMAIL", target: "email" },
        { key: "phone_number", label: "Phone", type: "PHONE", target: "phone" },
        { key: "salary", label: "Salary", type: "CUSTOM", target: "12345" },
      ],
    })
    mockGetLead.mockResolvedValue(
      leadWith([
        { name: "inbox_url", values: [INBOX_URL] },
        { name: "email", values: ["a@b.com"] },
        { name: "phone_number", values: ["+234701"] },
        { name: "salary", values: ["1000"] },
      ]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockSetRichSystemFieldByKey).toHaveBeenCalledWith(
      expect.objectContaining({ fieldName: "email", value: "a@b.com" }),
    )
    expect(mockSetRichSystemFieldByKey).toHaveBeenCalledWith(
      expect.objectContaining({ fieldName: "phone", value: "+234701" }),
    )
    expect(mockSetValueByKey).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: "12345", value: "1000" }),
    )
    expect(mockLinkExistingContact).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      network: "meta",
      leadgenId: "lead-1",
      contactId: "contact-1",
      leadId: "claim-1",
    })
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
    expect(mockMarkAttemptDone).toHaveBeenCalledWith({ id: "claim-1" })
  })

  test("a blank mapped phone is ignored, never written as a clear", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [
        { key: "phone_number", label: "Phone", type: "PHONE", target: "phone" },
      ],
    })
    mockGetLead.mockResolvedValue(
      leadWith([
        { name: "inbox_url", values: [INBOX_URL] },
        { name: "phone_number", values: ["  "] },
      ]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockSetRichSystemFieldByKey).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  test("all-forms: auto-maps standard fields (incl. gender) and counts", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([
        { name: "inbox_url", values: [INBOX_URL] },
        { name: "email", values: ["a@b.com"] },
        { name: "phone_number", values: ["+234701"] },
        { name: "gender", values: ["male"] },
      ]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockSetRichSystemFieldByKey).toHaveBeenCalledWith(
      expect.objectContaining({ fieldName: "email" }),
    )
    expect(mockSetRichSystemFieldByKey).toHaveBeenCalledWith(
      expect.objectContaining({ fieldName: "phone" }),
    )
    expect(mockContactUpdate).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "contact-1" },
      { gender: "male" },
    )
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  test("creates the contact with the lead's full name as given", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({ id: "auto-1", fieldMapping: [] })
    mockGetLead.mockResolvedValue(
      leadWith([
        { name: "inbox_url", values: [INBOX_URL] },
        { name: "full_name", values: ["Nagy Laszlo Bence"] },
      ]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockDetect).toHaveBeenCalledWith(
      expect.objectContaining({
        incomingContact: expect.objectContaining({
          firstName: "Nagy Laszlo Bence",
          displayName: "Nagy Laszlo Bence",
        }),
      }),
    )
  })

  test("claims the lead with the form and adgroup ids and the automation's form name", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: "Summer promo",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )

    await processLeadgen(JOB, bullJob())

    expect(mockClaim).toHaveBeenCalledWith({
      automationId: "auto-1",
      workspaceId: "ws-1",
      leadgenId: "lead-1",
      formId: "form-1",
      formName: "Summer promo",
      adgroupId: "adgroup-1",
      route: expect.objectContaining({ pageId: "page-1", formId: "form-1" }),
    })
    expect(mockGetLeadgenFormName).not.toHaveBeenCalled()
    expect(mockSetFormName).not.toHaveBeenCalled()
  })

  test("all-forms automation: looks the form name up from the page's forms", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: null,
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadgenFormName.mockResolvedValue("Winter promo")

    await processLeadgen(JOB, bullJob())

    expect(mockGetLeadgenFormName).toHaveBeenCalledWith(
      "page-1",
      "form-1",
      "page-token",
      "v23.0",
    )
    expect(mockSetFormName).toHaveBeenCalledWith({
      id: "claim-1",
      formName: "Winter promo",
    })
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  test("all-forms automation: a form the page does not list stores nothing", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: null,
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadgenFormName.mockResolvedValue(undefined)

    await processLeadgen(JOB, bullJob())

    expect(mockSetFormName).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  test("all-forms automation: a failing form lookup never fails the lead", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: null,
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadgenFormName.mockRejectedValue(new Error("graph #200"))

    await expect(processLeadgen(JOB, bullJob())).resolves.toBeUndefined()

    expect(mockSetFormName).not.toHaveBeenCalled()
    expect(mockRelease).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  test("stores the ad, ad set and campaign the lead came from", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: "Form",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadAdAttribution.mockResolvedValue({
      id: "lead-1",
      ad_id: "ad-9",
      ad_name: "Summer ad",
      adset_id: "adset-2",
      adset_name: "VN 18-35",
      campaign_id: "campaign-4",
      campaign_name: "Summer sale",
    })

    await processLeadgen(JOB, bullJob())

    expect(mockGetLeadAdAttribution).toHaveBeenCalledTimes(1)
    expect(mockGetLeadAdAttribution).toHaveBeenCalledWith(
      "lead-1",
      "page-token",
      "v23.0",
      { withNames: true },
    )
    expect(mockSetAdAttribution).toHaveBeenCalledWith({
      id: "claim-1",
      adId: "ad-9",
      adName: "Summer ad",
      adsetId: "adset-2",
      adsetName: "VN 18-35",
      campaignId: "campaign-4",
      campaignName: "Summer sale",
    })
  })

  test("a denied names read still stores the ad, ad set and campaign ids", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: "Form",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadAdAttribution
      .mockRejectedValueOnce(new Error("graph #100 ads_read"))
      .mockResolvedValueOnce({
        id: "lead-1",
        ad_id: "ad-9",
        adset_id: "adset-2",
        campaign_id: "campaign-4",
      })

    await processLeadgen(JOB, bullJob())

    expect(mockGetLeadAdAttribution).toHaveBeenNthCalledWith(
      2,
      "lead-1",
      "page-token",
      "v23.0",
      { withNames: false },
    )
    expect(mockSetAdAttribution).toHaveBeenCalledWith({
      id: "claim-1",
      adId: "ad-9",
      adName: undefined,
      adsetId: "adset-2",
      adsetName: undefined,
      campaignId: "campaign-4",
      campaignName: undefined,
    })
  })

  test("a failing ad attribution read keeps the webhook ad id and never fails the lead", async () => {
    primeResolvers()
    mockFindMatching.mockResolvedValue({
      id: "auto-1",
      formName: "Form",
      fieldMapping: [],
    })
    mockGetLead.mockResolvedValue(
      leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
    )
    mockGetLeadAdAttribution.mockRejectedValue(new Error("graph #100"))
    mockSetAdAttribution.mockRejectedValueOnce(new Error("db down"))

    await expect(processLeadgen(JOB, bullJob())).resolves.toBeUndefined()

    expect(mockSetAdAttribution).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claim-1", adId: "adgroup-1" }),
    )
    expect(mockRelease).not.toHaveBeenCalled()
    expect(mockIncrementLeadsHandled).toHaveBeenCalledWith("auto-1")
  })

  describe("handover to the receipt engine", () => {
    const primeLeadWithPsid = () => {
      primeResolvers()
      mockFindMatching.mockResolvedValue({ id: "auto-1", fieldMapping: [] })
      mockGetLead.mockResolvedValue(
        leadWith([{ name: "inbox_url", values: [INBOX_URL] }]),
      )
    }

    test("a delivery without a stamp is stored quarantined and never fetched or claimed", async () => {
      primeResolvers()
      mockAcceptReceipt.mockResolvedValue({ stored: true, receiptId: null })
      const { receiptScope: _omitted, ...unstamped } = JOB

      await processLeadgen(unstamped, bullJob())

      expect(mockAcceptReceipt).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          state: "quarantined",
          onlyInReceiptsMode: false,
        }),
      )
      expect(mockFindMatching).not.toHaveBeenCalled()
      expect(mockClaim).not.toHaveBeenCalled()
      expect(mockGetLead).not.toHaveBeenCalled()
    })

    test("a stamp that no longer matches the Page's binding fails before anything is fetched", async () => {
      primeResolvers()
      // The Page was reconnected through another app after the delivery was stamped.
      mockResolveBinding.mockResolvedValue({
        ...PAGE_BINDING,
        pageAppId: "app-2",
      })

      await expect(processLeadgen(JOB, bullJob())).rejects.toThrow(
        "lead_receipt_scope_mismatch",
      )

      expect(mockClaim).not.toHaveBeenCalled()
      expect(mockGetLead).not.toHaveBeenCalled()
    })

    test("a lead the claim turned into a receipt is not processed", async () => {
      primeResolvers()
      mockFindMatching.mockResolvedValue({ id: "auto-1", fieldMapping: [] })
      mockClaim.mockResolvedValue({ kind: "receipt" })

      await processLeadgen(JOB, bullJob())

      expect(mockGetLead).not.toHaveBeenCalled()
      expect(mockDetect).not.toHaveBeenCalled()
    })

    test("a new contact records its identity inside its creation transaction, then links contact-first", async () => {
      primeLeadWithPsid()
      mockDetect.mockImplementation(
        async (props: {
          onNewContact: (tx: unknown, c: unknown) => unknown
        }) => {
          await props.onNewContact("tx", {
            contactId: "contact-9",
            contactInboxId: "ci-9",
          })
          return {
            contact: { id: "contact-9" },
            contactInbox: { id: "ci-9" },
            conversation: { id: "conv-9" },
            isNewContact: true,
          }
        },
      )

      await processLeadgen(JOB, bullJob())

      expect(mockLinkNewContact).toHaveBeenCalledWith(
        {
          workspaceId: "ws-1",
          network: "meta",
          leadgenId: "lead-1",
          contactId: "contact-9",
        },
        "tx",
      )
      expect(mockLinkExistingContact).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        network: "meta",
        leadgenId: "lead-1",
        contactId: "contact-9",
        leadId: "claim-1",
      })
    })

    test("an erased lead stops the attempt as handled: no release, no retry, no error log", async () => {
      primeLeadWithPsid()
      mockDetect.mockRejectedValue(new MockAdsLeadErasedError())

      await expect(processLeadgen(JOB, bullJob())).resolves.toBeUndefined()

      expect(mockMarkAttemptDone).toHaveBeenCalledWith({ id: "claim-1" })
      expect(mockRelease).not.toHaveBeenCalled()
      expect(mockLogProviderError).not.toHaveBeenCalled()
      expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
    })

    test("an existing contact deleted before the link leaves the lead unlinked and handled", async () => {
      primeLeadWithPsid()
      mockLinkExistingContact.mockResolvedValue(false)

      await processLeadgen(JOB, bullJob())

      expect(mockMarkAttemptDone).toHaveBeenCalledWith({ id: "claim-1" })
      expect(mockSetFormName).not.toHaveBeenCalled()
      expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
    })

    test("a superseded attempt stops silently without releasing the row the receipt engine owns", async () => {
      primeLeadWithPsid()
      mockIsAttemptCurrent.mockResolvedValue(false)

      await expect(processLeadgen(JOB, bullJob())).resolves.toBeUndefined()

      expect(mockDetect).not.toHaveBeenCalled()
      expect(mockRelease).not.toHaveBeenCalled()
      expect(mockLogProviderError).not.toHaveBeenCalled()
      expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
    })

    test("a failure after the receipt engine took the lead over is neither released nor retried", async () => {
      primeLeadWithPsid()
      mockDetect.mockRejectedValue(new Error("graph 500"))
      mockIsAttemptCurrent.mockResolvedValueOnce(true).mockResolvedValue(false)

      await expect(processLeadgen(JOB, bullJob())).resolves.toBeUndefined()

      expect(mockRelease).not.toHaveBeenCalled()
      expect(mockLogProviderError).not.toHaveBeenCalled()
    })

    test("a supersede between link and mapping stops before the counter", async () => {
      primeLeadWithPsid()
      mockFindMatching.mockResolvedValue({
        id: "auto-1",
        fieldMapping: [
          { key: "email", label: "Email", type: "", target: "email" },
        ],
      })
      mockGetLead.mockResolvedValue(
        leadWith([
          { name: "inbox_url", values: [INBOX_URL] },
          { name: "email", values: ["a@b.com"] },
        ]),
      )
      // Current for the first two checks (before and after the contact), then superseded.
      mockIsAttemptCurrent
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true)
        .mockResolvedValue(false)

      await processLeadgen(JOB, bullJob())

      expect(mockSetRichSystemFieldByKey).not.toHaveBeenCalled()
      expect(mockIncrementLeadsHandled).not.toHaveBeenCalled()
      expect(mockRelease).not.toHaveBeenCalled()
    })

    test("a lead without a PSID is handled, not released", async () => {
      primeResolvers()
      mockFindMatching.mockResolvedValue({ id: "auto-1", fieldMapping: [] })
      mockGetLead.mockResolvedValue(leadWith([]))

      await processLeadgen(JOB, bullJob())

      expect(mockMarkAttemptDone).toHaveBeenCalledWith({ id: "claim-1" })
      expect(mockRelease).not.toHaveBeenCalled()
    })
  })
})
