// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isPlatformAdmin: vi.fn().mockResolvedValue(false),
  isSuperAdmin: vi.fn().mockReturnValue(false),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  resolveWorkspaceAccess: vi.fn(),
  findOrFail: vi.fn(),
  isDatabaseError: vi.fn().mockReturnValue(false),
  getCurrentUserId: vi.fn().mockResolvedValue("user-1"),
  getAllWorkspaceMembers: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn().mockResolvedValue(null),
  hasWorkspacePermission: vi.fn(),
  buildContactPermissionScope: vi.fn(),
  contactIdFor: vi.fn().mockResolvedValue("9"),
  sendCapiTestEventFor: vi.fn().mockResolvedValue({ contactId: "9" }),
  refusalCodeOf: vi.fn(),
  getEvent: vi.fn().mockResolvedValue({ customer: { contactId: "9" } }),
  retryConversionEvent: vi.fn().mockResolvedValue({ id: "mc_1" }),
  resendMetaCapiEvent: vi.fn().mockResolvedValue({ id: "mc_2" }),
  sendOfflineEvents: vi.fn().mockResolvedValue({ results: [] }),
  sendManualEvent: vi.fn().mockResolvedValue({ id: "5", status: "sent" }),
  sendManualTestEvent: vi.fn().mockResolvedValue(undefined),
  previewManualEvent: vi.fn().mockResolvedValue({ ready: true, issues: [] }),
  findByContactWithInboxes: vi.fn().mockResolvedValue({ id: "c-1" }),
  resolveContactInboxForConversation: vi
    .fn()
    .mockResolvedValue({ channel: "messenger", inboxId: "77" }),
  testAdsConversionRule: vi.fn().mockResolvedValue({ contactId: "9" }),
  updateSettings: vi.fn().mockResolvedValue({ orderEventDedup: "perSource" }),
  removeRule: vi.fn().mockResolvedValue(undefined),
  batchCreateRules: vi.fn().mockResolvedValue([]),
  createConversionRule: vi.fn().mockResolvedValue({ id: "7" }),
  updateConversionRule: vi.fn().mockResolvedValue({ id: "7" }),
  createImportUpload: vi.fn().mockResolvedValue({ fileId: "1" }),
  requestCancel: vi.fn().mockResolvedValue({ cancelled: true }),
  startConversionEventImportFor: vi.fn().mockResolvedValue({ importId: "5" }),
  testConversionImportRowFor: vi.fn().mockResolvedValue({
    rowNumber: 2,
    matchedAs: "chat",
    event: "Purchase",
    sent: true,
  }),
  assertSendNotRateLimited: vi.fn().mockResolvedValue(undefined),
  isSendRateLimited: vi.fn().mockResolvedValue(false),
  peekImportHeadersForApi: vi.fn().mockResolvedValue(["Email"]),
  importTemplateFile: vi.fn().mockResolvedValue({ fileName: "t.xlsx" }),
}))

// Wrap the real predicate so a test can assert the action gate delegates to it.
vi.mock("@chatbotx.io/business/workspace-member/permissions", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/business/workspace-member/permissions")
  >("@chatbotx.io/business/workspace-member/permissions")
  mocks.hasWorkspacePermission.mockImplementation(actual.hasWorkspacePermission)
  return { ...actual, hasWorkspacePermission: mocks.hasWorkspacePermission }
})

vi.mock("@chatbotx.io/business", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )),
  isPlatformAdmin: mocks.isPlatformAdmin,
  isSuperAdmin: mocks.isSuperAdmin,
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  resolveWorkspaceAccess: mocks.resolveWorkspaceAccess,
  retryConversionEvent: mocks.retryConversionEvent,
  resendMetaCapiEvent: mocks.resendMetaCapiEvent,
  sendOfflineEvents: mocks.sendOfflineEvents,
  sendManualEvent: mocks.sendManualEvent,
  sendManualTestEvent: mocks.sendManualTestEvent,
  previewManualEvent: mocks.previewManualEvent,
  conversationService: {
    findByContactWithInboxes: mocks.findByContactWithInboxes,
    resolveContactInboxForConversation:
      mocks.resolveContactInboxForConversation,
  },
  testAdsConversionRule: mocks.testAdsConversionRule,
  conversionsService: {
    getEvent: mocks.getEvent,
    updateSettings: mocks.updateSettings,
  },
  batchCreate: mocks.batchCreateRules,
  adsConversionService: {
    remove: mocks.removeRule,
    createFromRequest: mocks.createConversionRule,
    updateFromRequest: mocks.updateConversionRule,
  },
}))

vi.mock("@chatbotx.io/business/import/conversion-event-import-request", () => ({
  startConversionEventImportFromRequest: mocks.startConversionEventImportFor,
  sendConversionImportSampleRowFromRequest: mocks.testConversionImportRowFor,
}))

vi.mock("@chatbotx.io/business/import", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business/import")>(
    "@chatbotx.io/business/import",
  )),
  createImportUpload: mocks.createImportUpload,
  importService: { requestCancel: mocks.requestCancel },
}))

vi.mock("@/features/import/lib/peek-import-headers-for-api", () => ({
  peekImportHeadersForApi: mocks.peekImportHeadersForApi,
}))

vi.mock("@/features/conversions/lib/import-template", () => ({
  conversionEventImportTemplateFile: mocks.importTemplateFile,
}))

vi.mock("@/features/conversions/lib/rate-limit", () => ({
  assertConversionEventsSendNotRateLimited: mocks.assertSendNotRateLimited,
  isConversionEventsSendRateLimited: mocks.isSendRateLimited,
}))

vi.mock("@/features/meta-conversions/lib/capi-operations", () => ({
  sendCapiTestEventFor: mocks.sendCapiTestEventFor,
  capiTestEventRefusalCodeOf: mocks.refusalCodeOf,
  throwCapiTestEventRefusal: (error: Error) => {
    throw error
  },
}))

vi.mock("@/features/contacts/permissions", () => ({
  buildContactPermissionScope: mocks.buildContactPermissionScope,
}))

vi.mock("@/lib/public-api/member-scope", async () => {
  const { hasWorkspacePermission } = await vi.importActual<
    typeof import("@chatbotx.io/business/workspace-member/permissions")
  >("@chatbotx.io/business/workspace-member/permissions")
  return {
    contactIdFor: mocks.contactIdFor,
    // The real rule: a workspace token has no member; a member needs `emailAndPhone`.
    callerCanViewEmailAndPhone: (context: {
      member?: { permissions: Record<string, boolean> } | null
    }) =>
      !context.member ||
      hasWorkspacePermission(context.member.permissions, "emailAndPhone"),
    assertConversationAccessForCaller: vi
      .fn()
      .mockResolvedValue({ id: "11", workspaceId: "123" }),
  }
})

vi.mock("@/lib/tenant/request-tenant", async () =>
  (await import("./helpers/workspace-action-mocks")).requestTenantMock(),
)

vi.mock("@chatbotx.io/business/audit", async () =>
  (await import("./helpers/workspace-action-mocks")).auditMock(),
)

vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: mocks.findOrFail,
  isDatabaseError: mocks.isDatabaseError,
}))

vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: mocks.getAllWorkspaceMembers,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mocks.getCurrentUserId,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", async () =>
  (await import("./helpers/workspace-action-mocks")).guestRateLimitMock(),
)

vi.mock("@/lib/workspace/authorize-workspace-access", async () =>
  (
    await import("./helpers/workspace-action-mocks")
  ).authorizeWorkspaceAccessMock(mocks.checkWorkspaceOwnerAccess),
)

vi.mock("next/headers", async () =>
  (await import("./helpers/workspace-action-mocks")).nextHeadersMock(),
)

vi.mock("@/lib/log", async () =>
  (await import("./helpers/workspace-action-mocks")).logMock(),
)

vi.mock("next-intl/server", async () =>
  (await import("./helpers/workspace-action-mocks")).nextIntlServerMock(),
)

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { MetaConversionsRequestError, eventActionRefusedError } = await import(
  "@chatbotx.io/business"
)
const {
  retryConversionEventAction,
  resendConversionEventAction,
  sendConversionContactEventAction,
  sendConversionEventsAction,
  sendConversionTestEventAction,
} = await import("@/features/conversions/actions/event")
const {
  cancelConversionImportAction,
  createConversionImportUploadAction,
  getConversionImportTemplateAction,
  peekConversionImportHeadersAction,
  startConversionImportAction,
  testConversionImportRowAction,
} = await import("@/features/conversions/actions/import")
const {
  batchCreateConversionRulesAction,
  createConversionRuleAction,
  deleteConversionRuleAction,
  testConversionRuleAction,
  updateConversionRuleAction,
} = await import("@/features/conversions/actions/rule")
const { sendManualCapiEventAction } = await import(
  "@/features/meta-conversions/actions/send-manual-capi-event.action"
)
const { updateConversionSettingsAction } = await import(
  "@/features/conversions/actions/settings"
)

const user = { id: "user-1", mustChangePassword: false }
const WORKSPACE_ID = "123"

const tagRule = { type: "tagApplied" as const, tagIds: ["1"] }
const destinationKey = "meta:messenger:integration:5"

/** What each action does and the service it must reach (its own business function). */
const callers = {
  retry: () => retryConversionEventAction(WORKSPACE_ID, { id: "mc_1" }),
  resend: () =>
    resendConversionEventAction(WORKSPACE_ID, {
      id: "mc_1",
      idempotencyKey: "k1",
    }),
  send: () =>
    sendConversionEventsAction(WORKSPACE_ID, {
      dryRun: true,
      events: [{ event: "lead", customer: { email: "a@example.com" } }],
    }),
  contactSend: () =>
    sendConversionContactEventAction(WORKSPACE_ID, {
      contactId: "9",
      expectedDestinationKey: "meta:messenger:77",
      event: "lead",
      phone: "0901234567",
      dryRun: false,
      idempotencyKey: "k-1",
    }),
  // The Inbox popover's send: the same permission as every other conversions send.
  inboxSend: () =>
    sendManualCapiEventAction(WORKSPACE_ID, "11", {
      eventName: "LeadSubmitted",
      email: "a@example.com",
      idempotencyKey: "k-inbox",
    }),
  testSend: () =>
    sendConversionTestEventAction(WORKSPACE_ID, "5", {
      channel: "messenger",
      testEventCode: "TEST123",
      contact: "id:9",
    }),
  upload: () =>
    createConversionImportUploadAction(WORKSPACE_ID, {
      fileName: "sales.csv",
      mimeType: "text/csv",
      fileSize: 100,
    }),
  startImport: () =>
    startConversionImportAction(WORKSPACE_ID, { fileId: "1", dryRun: true }),
  testImportRow: () =>
    testConversionImportRowAction(WORKSPACE_ID, {
      fileId: "1",
      testEventCode: "TEST123",
    }),
  cancelImport: () => cancelConversionImportAction(WORKSPACE_ID, { id: "5" }),
  template: () => getConversionImportTemplateAction(WORKSPACE_ID, {}),
  headers: () =>
    peekConversionImportHeadersAction(WORKSPACE_ID, { fileId: "9" }),
  settings: () =>
    updateConversionSettingsAction(WORKSPACE_ID, {
      orderEventDedup: "perSource",
    }),
  createRule: () =>
    createConversionRuleAction(WORKSPACE_ID, {
      destinationKey,
      eventType: "lead",
      trigger: tagRule,
    }),
  updateRule: () =>
    updateConversionRuleAction(WORKSPACE_ID, { id: "7", enabled: false }),
  deleteRule: () => deleteConversionRuleAction(WORKSPACE_ID, { id: "7" }),
  batchRules: () =>
    batchCreateConversionRulesAction(WORKSPACE_ID, {
      rule: { eventType: "lead", trigger: tagRule },
      destinationKeys: [destinationKey],
    }),
  testRule: () =>
    testConversionRuleAction(WORKSPACE_ID, {
      id: "7",
      testEventCode: "TEST123",
      contact: "id:9",
    }),
}

/** The one business function each action must reach. */
const services = {
  retry: mocks.retryConversionEvent,
  resend: mocks.resendMetaCapiEvent,
  send: mocks.sendOfflineEvents,
  contactSend: mocks.sendManualEvent,
  inboxSend: mocks.sendManualEvent,
  testSend: mocks.sendCapiTestEventFor,
  upload: mocks.createImportUpload,
  startImport: mocks.startConversionEventImportFor,
  testImportRow: mocks.testConversionImportRowFor,
  cancelImport: mocks.requestCancel,
  template: mocks.importTemplateFile,
  headers: mocks.peekImportHeadersForApi,
  settings: mocks.updateSettings,
  createRule: mocks.createConversionRule,
  updateRule: mocks.updateConversionRule,
  deleteRule: mocks.removeRule,
  batchRules: mocks.batchCreateRules,
  testRule: mocks.testAdsConversionRule,
} satisfies Record<keyof typeof callers, unknown>

const names = Object.keys(callers) as (keyof typeof callers)[]
/** Cleanup that keeps working after the trial ends (invariant 14). */
const allowedWhenExpired: (keyof typeof callers)[] = [
  "cancelImport",
  "deleteRule",
]

function mockMember(permissions: Record<string, boolean>) {
  mocks.resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: WORKSPACE_ID, ownerId: "owner-1" },
    member: { userId: "user-1", permissions },
    isSupportSession: false,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getCurrentUserId.mockResolvedValue("user-1")
  mocks.findOrFail.mockResolvedValue(user)
  mocks.getAllWorkspaceMembers.mockResolvedValue({
    workspaceMembers: [],
    workspaces: [],
  })
  mocks.checkWorkspaceOwnerAccess.mockResolvedValue(null)
  mocks.buildContactPermissionScope.mockReturnValue({})
  mocks.getEvent.mockResolvedValue({ customer: { contactId: "9" } })
})

describe("conversions actions: who may write", () => {
  test.each(names)("%s runs for a member holding conversions", async (name) => {
    mockMember({ conversions: true })

    const result = await callers[name]()

    expect(result?.serverError).toBeUndefined()
    expect(services[name]).toHaveBeenCalledTimes(1)
  })

  test.each(
    names,
  )("%s runs for a super admin without the key", async (name) => {
    mockMember({ superAdmin: true })

    const result = await callers[name]()

    expect(result?.serverError).toBeUndefined()
    expect(services[name]).toHaveBeenCalledTimes(1)
  })

  test.each(
    names,
  )("%s refuses a member who may only read analytics, before any service runs", async (name) => {
    mockMember({ analytics: true, contacts: true, ecommerce: true })

    const result = await callers[name]()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(services[name]).not.toHaveBeenCalled()
  })

  test("the gate delegates to hasWorkspacePermission with the conversions key", async () => {
    mockMember({ conversions: true })

    await callers.retry()

    expect(mocks.hasWorkspacePermission).toHaveBeenCalledWith(
      { conversions: true },
      "conversions",
    )
  })
})

describe("conversions actions: expired trial", () => {
  beforeEach(() => {
    mockMember({ conversions: true })
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue("trialExpired")
  })

  test.each(
    names.filter((name) => !allowedWhenExpired.includes(name)),
  )("%s is blocked before any service runs", async (name) => {
    const result = await callers[name]()

    expect(result?.serverError).toBeDefined()
    expect(services[name]).not.toHaveBeenCalled()
  })

  test.each(allowedWhenExpired)("%s still works", async (name) => {
    const result = await callers[name]()

    expect(result?.serverError).toBeUndefined()
    expect(services[name]).toHaveBeenCalledTimes(1)
  })

  test("an expired-trial cleanup still needs the conversions permission", async () => {
    mockMember({ analytics: true })

    const result = await callers.deleteRule()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(mocks.removeRule).not.toHaveBeenCalled()
  })
})

describe("conversions actions: audit stamping", () => {
  beforeEach(() => mockMember({ conversions: true }))

  test("a resend, an offline send, an import and a rule carry the signed-in member", async () => {
    await callers.resend()
    await callers.send()
    await callers.startImport()
    await callers.upload()
    await callers.createRule()
    await callers.updateRule()
    await callers.batchRules()

    expect(mocks.resendMetaCapiEvent).toHaveBeenCalledWith(
      expect.objectContaining({ createdById: "user-1", idempotencyKey: "k1" }),
    )
    expect(mocks.sendOfflineEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        createdById: "user-1",
        workspaceId: WORKSPACE_ID,
      }),
      expect.anything(),
    )
    expect(mocks.startConversionEventImportFor).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
    )
    expect(mocks.createImportUpload).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", type: "conversionEvents" }),
    )
    expect(mocks.createConversionRule).toHaveBeenCalledWith(
      expect.objectContaining({
        editor: { kind: "member", userId: "user-1" },
      }),
    )
    expect(mocks.updateConversionRule).toHaveBeenCalledWith(
      expect.objectContaining({
        editor: { kind: "member", userId: "user-1" },
      }),
    )
    expect(mocks.batchCreateRules).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID }),
      { kind: "member", userId: "user-1" },
    )
  })
})

describe("conversions actions: refusals come back as data", () => {
  beforeEach(() => mockMember({ conversions: true }))

  test("a rule saved over someone else's change is a refusal the browser words, not a thrown error", async () => {
    mocks.updateConversionRule.mockRejectedValueOnce(
      new ChatbotXException("English text", "ruleVersionConflict", 409),
    )

    const result = await callers.updateRule()

    expect(result?.serverError).toBeUndefined()
    expect(result?.data).toEqual({
      success: false,
      refusal: "ruleVersionConflict",
    })
  })

  test("a rule failure the member cannot act on is still thrown", async () => {
    mocks.createConversionRule.mockRejectedValueOnce(new Error("db down"))

    const result = await callers.createRule()

    expect(result?.data).toBeUndefined()
    expect(result?.serverError).toBeDefined()
  })

  test.each([
    ["conversionImportAlreadyRunning", "alreadyRunning"],
    ["conversionImportLimitReached", "limitReached"],
    ["destinationNotConnected", "destinationNotConnected"],
  ])("starting an import refused with %s is the refusal %s", async (code, refusal) => {
    mocks.startConversionEventImportFor.mockRejectedValueOnce(
      new ChatbotXException("English text", code, 409),
    )

    const result = await callers.startImport()

    expect(result?.data).toEqual({ success: false, refusal })
  })

  test("a sample row the import would refuse names its outcome code, and nothing else leaks", async () => {
    const refused = new ChatbotXException(
      "English text",
      "conversionImportSampleRowRefused",
      422,
    )
    refused.data = { reason: "expired", rowCode: "eventTooOld" }
    mocks.testConversionImportRowFor.mockRejectedValueOnce(refused)

    const result = await callers.testImportRow()

    expect(result?.data).toEqual({
      success: false,
      refusal: "sampleRowRefused",
      rowCode: "eventTooOld",
    })
  })

  test("a sample row the file does not have is its own refusal", async () => {
    mocks.testConversionImportRowFor.mockRejectedValueOnce(
      new ChatbotXException(
        "English text",
        "conversionImportSampleRowNotFound",
        422,
      ),
    )

    const result = await callers.testImportRow()

    expect(result?.data).toEqual({
      success: false,
      refusal: "sampleRowNotFound",
      rowCode: undefined,
    })
  })

  test("a sample row that went out is reported with how it matched", async () => {
    const result = await callers.testImportRow()

    expect(result?.data).toEqual({
      success: true,
      rowNumber: 2,
      matchedAs: "chat",
      event: "Purchase",
    })
  })

  test("a sample send is held to the same per-workspace limit as the public route", async () => {
    await callers.testImportRow()

    expect(mocks.assertSendNotRateLimited).toHaveBeenCalledWith(WORKSPACE_ID)
  })

  test("a sample send over the rate limit comes back as data, worded by the wizard", async () => {
    mocks.assertSendNotRateLimited.mockRejectedValueOnce(
      new ChatbotXException("Too many requests", "tooManyRequests", 429),
    )

    const result = await callers.testImportRow()

    expect(result?.serverError).toBeUndefined()
    expect(result?.data).toEqual({
      success: false,
      refusal: "rateLimited",
      rowCode: undefined,
    })
    expect(mocks.testConversionImportRowFor).not.toHaveBeenCalled()
  })

  test.each([
    ["importUnsupportedFileType", "unsupportedFileType"],
    ["importFileTooLarge", "fileTooLarge"],
    ["importTooManyRows", "tooManyRows"],
  ])("an upload refused with %s is the refusal %s", async (code, refusal) => {
    mocks.createImportUpload.mockRejectedValueOnce(
      new ChatbotXException("English text", code, 400),
    )

    const result = await callers.upload()

    expect(result?.data).toEqual({ success: false, refusal })
  })

  test.each([
    ["importUnableToReadHeaders", "unreadable"],
    ["importFileTooLarge", "fileTooLarge"],
    ["importTooManyRows", "tooManyRows"],
    ["importUnsupportedFileType", "unsupportedFileType"],
  ])("reading headers refused with %s is the refusal %s, any other failure is thrown", async (code, refusal) => {
    mocks.peekImportHeadersForApi.mockRejectedValueOnce(
      new ChatbotXException("English text", code, 400),
    )
    expect((await callers.headers())?.data).toEqual({
      success: false,
      refusal,
    })

    mocks.peekImportHeadersForApi.mockRejectedValueOnce(new Error("boom"))
    expect((await callers.headers())?.serverError).toBeDefined()
  })

  test("an unexpected failure of a sample send is thrown, not shown as a refusal", async () => {
    mocks.testConversionImportRowFor.mockRejectedValueOnce(new Error("boom"))

    const result = await callers.testImportRow()

    expect(result?.data).toBeUndefined()
    expect(result?.serverError).toBeDefined()
  })
})

describe("conversions actions: reporting an event about a chatted customer", () => {
  beforeEach(() => mockMember({ conversions: true }))

  test("it sends through the customer's latest conversation, stamped with the member and the conversation", async () => {
    await callers.contactSend()

    expect(mocks.sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "lead",
        phone: "0901234567",
        idempotencyKey: "k-1",
        createdById: "user-1",
        conversationId: "c-1",
        contactInbox: { channel: "messenger", inboxId: "77" },
      }),
    )
  })

  test("a dry run only checks: it previews, sends nothing, and names the destination it chose", async () => {
    mockMember({ conversions: true, ecommerce: true })
    const result = await sendConversionContactEventAction(WORKSPACE_ID, {
      contactId: "9",
      expectedDestinationKey: "meta:messenger:77",
      event: "purchase",
      orderNumber: 12,
      dryRun: true,
      idempotencyKey: "k-1",
    })

    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
    expect(mocks.previewManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "purchase", orderNumber: 12 }),
    )
    expect(result?.data).toEqual({
      success: true,
      kind: "check",
      destinationKey: "meta:messenger:77",
      ready: true,
      issues: [],
    })
  })

  test("the time the member picked reaches the business function", async () => {
    await sendConversionContactEventAction(WORKSPACE_ID, {
      contactId: "9",
      expectedDestinationKey: "meta:messenger:77",
      event: "purchase",
      value: "10",
      occurredAt: new Date("2026-12-04T10:00:00.000Z"),
      dryRun: false,
      idempotencyKey: "k-1",
    })

    expect(mocks.sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        occurredAt: new Date("2026-12-04T10:00:00.000Z"),
      }),
    )
  })

  test("a test code sends the same event to Test events only: nothing is stored, nothing is sent for real", async () => {
    const result = await sendConversionContactEventAction(WORKSPACE_ID, {
      contactId: "9",
      expectedDestinationKey: "meta:messenger:77",
      event: "purchase",
      value: "10",
      dryRun: false,
      testEventCode: "TEST12345",
      idempotencyKey: "k-1",
    })

    expect(mocks.sendManualTestEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "purchase",
        value: "10",
        testEventCode: "TEST12345",
        contactInbox: { channel: "messenger", inboxId: "77" },
      }),
    )
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
    expect(result?.data).toEqual({
      success: true,
      kind: "test",
      destinationKey: "meta:messenger:77",
    })
  })

  test("a customer whose latest conversation moved to another destination is refused, nothing is sent", async () => {
    const result = await sendConversionContactEventAction(WORKSPACE_ID, {
      contactId: "9",
      expectedDestinationKey: "meta:messenger:5",
      event: "lead",
      phone: "0901234567",
      dryRun: false,
      idempotencyKey: "k-1",
    })

    expect(result?.data).toEqual({
      success: false,
      refusal: "destinationChanged",
    })
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
    expect(mocks.sendManualTestEvent).not.toHaveBeenCalled()
  })

  test("a declared refusal comes back as its stable code, never as the server's English", async () => {
    mocks.sendManualEvent.mockRejectedValueOnce(
      new MetaConversionsRequestError("orderEventAlreadySent", "English text"),
    )

    const result = await callers.contactSend()

    expect(result?.data).toEqual({
      success: false,
      refusal: "orderEventAlreadySent",
    })
    expect(result?.serverError).toBeUndefined()
  })

  test("an unexpected failure is thrown, so it can only reach the member as the generic message", async () => {
    mocks.sendManualEvent.mockRejectedValueOnce(new Error("boom"))

    const result = await callers.contactSend()

    expect(result?.data).toBeUndefined()
    expect(result?.serverError).toBeDefined()
  })

  test("a rate limit on the in-store route is a stable refusal too", async () => {
    mocks.assertSendNotRateLimited.mockRejectedValueOnce(
      new ChatbotXException("Too many requests.", "tooManyRequests", 429),
    )
    mockMember({ conversions: true })

    const result = await callers.send()

    expect(result?.data).toEqual({ success: false, refusal: "tooManyRequests" })
  })

  test("a customer outside the member's contact scope is refused before anything is read or sent", async () => {
    mocks.contactIdFor.mockRejectedValueOnce(new Error("Contact not found"))

    const result = await callers.contactSend()

    expect(result?.serverError).toBeDefined()
    expect(mocks.findByContactWithInboxes).not.toHaveBeenCalled()
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
  })

  test("a customer who never chatted has nothing to send through, and the dialog is told so by a code", async () => {
    mocks.findByContactWithInboxes.mockResolvedValueOnce(undefined)

    const result = await callers.contactSend()

    expect(result?.data).toEqual({ success: false, refusal: "noConversation" })
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
  })

  test("a customer who is not there is its own refusal, not 'never chatted'", async () => {
    mocks.contactIdFor.mockRejectedValueOnce(
      new ChatbotXException("Contact not found", "notFound", 404),
    )

    const result = await callers.contactSend()

    expect(result?.data).toEqual({ success: false, refusal: "contactNotFound" })
    expect(mocks.findByContactWithInboxes).not.toHaveBeenCalled()
  })

  test("a bare notFound (a replayed key whose event is gone) is the generic refusal", async () => {
    mocks.sendManualEvent.mockRejectedValueOnce(
      new MetaConversionsRequestError("notFound"),
    )

    const result = await callers.contactSend()

    expect(result?.data).toEqual({ success: false, refusal: "notFound" })
  })

  test("an order number needs the ecommerce permission, in the chat and the in-store send", async () => {
    const withOrder = () =>
      sendConversionContactEventAction(WORKSPACE_ID, {
        contactId: "9",
        expectedDestinationKey: "meta:messenger:77",
        event: "purchase",
        orderNumber: 12,
        dryRun: false,
        idempotencyKey: "k-1",
      })
    const inStoreWithOrder = () =>
      sendConversionEventsAction(WORKSPACE_ID, {
        dryRun: true,
        events: [
          {
            event: "purchase",
            orderNumber: 12,
            customer: { email: "a@example.com" },
          },
        ],
      })
    mockMember({ conversions: true })

    expect((await withOrder())?.data).toEqual({
      success: false,
      refusal: "orderNumberNotAllowed",
    })
    expect((await inStoreWithOrder())?.data).toEqual({
      success: false,
      refusal: "orderNumberNotAllowed",
    })
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
    expect(mocks.sendOfflineEvents).not.toHaveBeenCalled()

    mockMember({ conversions: true, ecommerce: true })
    expect((await withOrder())?.data).toMatchObject({ success: true })
  })

  test("a check and a test send share the send rate limit; a real chat send does not", async () => {
    const send = (extra: { dryRun: boolean; testEventCode?: string }) =>
      sendConversionContactEventAction(WORKSPACE_ID, {
        contactId: "9",
        expectedDestinationKey: "meta:messenger:77",
        event: "lead",
        phone: "0901234567",
        idempotencyKey: "k-1",
        ...extra,
      })

    await send({ dryRun: false })
    expect(mocks.assertSendNotRateLimited).not.toHaveBeenCalled()

    await send({ dryRun: true })
    await send({ dryRun: false, testEventCode: "TEST12345" })
    expect(mocks.assertSendNotRateLimited).toHaveBeenCalledTimes(2)

    mocks.assertSendNotRateLimited.mockRejectedValueOnce(
      new ChatbotXException("Too many requests.", "tooManyRequests", 429),
    )
    expect((await send({ dryRun: true }))?.data).toEqual({
      success: false,
      refusal: "tooManyRequests",
    })
  })
})

describe("conversions actions: Meta sends share the send bucket", () => {
  beforeEach(() => mockMember({ conversions: true }))

  const bucketed = ["retry", "resend", "testSend", "testRule"] as const

  test.each(
    bucketed,
  )("%s spends the send bucket and, past it, answers rateLimited as data and reaches no service", async (name) => {
    await callers[name]()
    expect(mocks.isSendRateLimited).toHaveBeenCalledWith(WORKSPACE_ID)
    services[name].mockClear()

    mocks.isSendRateLimited.mockResolvedValueOnce(true)
    const result = await callers[name]()

    expect(result?.serverError).toBeUndefined()
    expect(result?.data).toMatchObject({ success: false })
    expect(JSON.stringify(result?.data)).toContain("rateLimited")
    expect(services[name]).not.toHaveBeenCalled()
  })
})

describe("conversions actions: contact scope", () => {
  const assignedOnly = { restrictToAssignedUserId: "user-1" }
  const eventCallers = ["retry", "resend"] as const

  test.each(
    eventCallers,
  )("%s of a contact's event needs that contact inside the member's scope", async (name) => {
    mockMember({ conversions: true })
    mocks.contactIdFor.mockRejectedValueOnce(new Error("Contact not found"))

    const result = await callers[name]()

    expect(result?.serverError).toBeDefined()
    expect(mocks.contactIdFor).toHaveBeenCalledWith(
      expect.objectContaining({
        member: expect.objectContaining({ userId: "user-1" }),
      }),
      "id:9",
    )
    expect(services[name]).not.toHaveBeenCalled()
  })

  test.each(
    eventCallers,
  )("%s of a contact's event runs when the contact is in scope, even for an assigned-only member", async (name) => {
    mockMember({ conversions: true, onlyAssignedContacts: true })
    mocks.buildContactPermissionScope.mockReturnValue(assignedOnly)

    const result = await callers[name]()

    expect(result?.serverError).toBeUndefined()
    expect(services[name]).toHaveBeenCalledTimes(1)
  })

  test.each(
    eventCallers,
  )("%s of a contact-less event needs full contact access", async (name) => {
    mocks.getEvent.mockResolvedValue({ customer: { contactId: null } })
    mockMember({ conversions: true, onlyAssignedContacts: true })
    mocks.buildContactPermissionScope.mockReturnValue(assignedOnly)

    const result = await callers[name]()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(services[name]).not.toHaveBeenCalled()

    mocks.buildContactPermissionScope.mockReturnValue({})
    await callers[name]()
    expect(services[name]).toHaveBeenCalledTimes(1)
  })

  test.each(
    eventCallers,
  )("%s of an event that does not exist comes back as the notFound refusal, not a thrown error", async (name) => {
    const { conversionsErrors } = await import("@chatbotx.io/business")
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    mocks.getEvent.mockRejectedValue(
      new ChatbotXException(
        conversionsErrors.eventNotFound.message,
        conversionsErrors.eventNotFound.code,
        404,
      ),
    )
    mockMember({ conversions: true })

    const result = await callers[name]()

    expect(result?.data).toEqual({ success: false, refusal: "notFound" })
    expect(result?.serverError).toBeUndefined()
    expect(services[name]).not.toHaveBeenCalled()
  })

  const sendsBeyondOneConversation = [
    "send",
    "upload",
    "startImport",
    "headers",
    "testImportRow",
  ] as const

  test.each(
    sendsBeyondOneConversation,
  )("%s needs full contact access: a member limited to assigned contacts is refused", async (name) => {
    mockMember({ conversions: true, onlyAssignedContacts: true })
    mocks.buildContactPermissionScope.mockReturnValue(assignedOnly)

    const result = await callers[name]()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(services[name]).not.toHaveBeenCalled()
  })

  const importCallers = [
    "upload",
    "startImport",
    "headers",
    "testImportRow",
  ] as const

  test.each(
    importCallers,
  )("%s needs unrestricted contact access: a member with no contacts access is refused too", async (name) => {
    mockMember({ conversions: true })
    mocks.buildContactPermissionScope.mockReturnValue(null)

    const result = await callers[name]()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(services[name]).not.toHaveBeenCalled()
  })

  test("a member with no contacts access can still send plain email or phone customers", async () => {
    mockMember({ conversions: true })
    mocks.buildContactPermissionScope.mockReturnValue(null)

    const result = await callers.send()

    expect(result?.serverError).toBeUndefined()
    expect(mocks.sendOfflineEvents).toHaveBeenCalledTimes(1)
  })

  test("a named contact is checked against the member's own scope", async () => {
    mockMember({ conversions: true })
    await callers.send()
    const [, options] = mocks.sendOfflineEvents.mock.calls[0]
    await options.assertContactAccess("9")

    expect(mocks.contactIdFor).toHaveBeenCalledWith(
      expect.objectContaining({
        member: expect.objectContaining({ userId: "user-1" }),
      }),
      "id:9",
    )
  })

  test("a rule test refuses a contact outside the member's scope and posts nothing", async () => {
    mockMember({ conversions: true })
    mocks.contactIdFor.mockRejectedValueOnce(new Error("Contact not found"))
    mocks.testAdsConversionRule.mockImplementationOnce(
      async (_input, options) => {
        await options.assertContactAccess("9")
        return { contactId: "9" }
      },
    )

    const result = await callers.testRule()

    expect(result?.serverError).toBeDefined()
  })

  test("cancelling an import is cleanup and needs no contact scope", async () => {
    mockMember({ conversions: true, onlyAssignedContacts: true })
    mocks.buildContactPermissionScope.mockReturnValue(assignedOnly)

    const result = await callers.cancelImport()

    expect(result?.serverError).toBeUndefined()
    expect(mocks.requestCancel).toHaveBeenCalledTimes(1)
  })
})

describe("conversions actions: email and phone matching", () => {
  const withoutPermission = { conversions: true }
  const withPermission = { conversions: true, emailAndPhone: true }

  const forwarded = {
    "an offline send": async () => {
      await callers.send()
      return mocks.sendOfflineEvents.mock.calls[0]?.[1]?.canMatchByEmailOrPhone
    },
    "a rule test": async () => {
      await callers.testRule()
      return mocks.testAdsConversionRule.mock.calls[0]?.[1]
        ?.canMatchByEmailOrPhone
    },
    "an event test": async () => {
      await callers.testSend()
      return mocks.sendCapiTestEventFor.mock.calls[0]?.[0]
        ?.canMatchByEmailOrPhone
    },
    "an import start": async () => {
      await callers.startImport()
      return mocks.startConversionEventImportFor.mock.calls[0]?.[0]?.request
        ?.matchContactsByEmailOrPhone
    },
    "an import row test": async () => {
      await callers.testImportRow()
      return mocks.testConversionImportRowFor.mock.calls[0]?.[0]?.request
        ?.matchContactsByEmailOrPhone
    },
  }

  test.each(
    Object.entries(forwarded),
  )("%s cannot match by email or phone for a member without emailAndPhone", async (_name, run) => {
    mockMember(withoutPermission)

    expect(await run()).toBe(false)
  })

  test.each(
    Object.entries(forwarded),
  )("%s may match by email or phone for a member with emailAndPhone", async (_name, run) => {
    mockMember(withPermission)

    expect(await run()).toBe(true)
  })
})

describe("conversions actions: test send", () => {
  beforeEach(() => mockMember({ conversions: true }))

  test("a conversions member tests a contact inside their scope with a code for this send only", async () => {
    const result = await callers.testSend()

    expect(result?.serverError).toBeUndefined()
    expect(mocks.sendCapiTestEventFor).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "messenger",
        workspaceId: WORKSPACE_ID,
        integrationId: "5",
        testEventCode: "TEST123",
        contact: "id:9",
      }),
    )
  })

  test("a contact outside the member's scope is refused", async () => {
    mocks.contactIdFor.mockRejectedValueOnce(new Error("Contact not found"))
    mocks.sendCapiTestEventFor.mockImplementationOnce(async (input) => {
      await input.assertContactAccess("9")
      return { contactId: "9" }
    })

    const result = await callers.testSend()

    expect(result?.serverError).toBeDefined()
  })

  test("a test names the customer: without a contact nothing is sent", async () => {
    const result = await sendConversionTestEventAction(WORKSPACE_ID, "5", {
      channel: "messenger" as const,
      testEventCode: "TEST123",
    } as Parameters<typeof sendConversionTestEventAction>[2])

    expect(result?.validationErrors).toBeDefined()
    expect(mocks.sendCapiTestEventFor).not.toHaveBeenCalled()
  })

  test("a refusal with a code of its own comes back as that code, not as English text", async () => {
    const refusal = new Error("refused")
    mocks.sendCapiTestEventFor.mockRejectedValueOnce(refusal)
    mocks.refusalCodeOf.mockReturnValueOnce("contactNoConversation")

    const result = await callers.testSend()

    expect(mocks.refusalCodeOf).toHaveBeenCalledWith(refusal)
    expect(result?.data).toEqual({
      success: false,
      refusal: "contactNoConversation",
    })
    expect(result?.serverError).toBeUndefined()
  })

  test("any other failure is still thrown", async () => {
    mocks.sendCapiTestEventFor.mockRejectedValueOnce(new Error("meta down"))
    mocks.refusalCodeOf.mockReturnValueOnce(null)

    const result = await callers.testSend()

    expect(result?.serverError).toBeDefined()
    expect(result?.data).toBeUndefined()
  })

  test("a raw messaging id is not accepted on this path", async () => {
    const withMessagingId = {
      channel: "messenger" as const,
      testEventCode: "TEST123",
      messagingId: "123456",
    }

    const result = await sendConversionTestEventAction(
      WORKSPACE_ID,
      "5",
      withMessagingId as unknown as Parameters<
        typeof sendConversionTestEventAction
      >[2],
    )

    expect(result?.validationErrors).toBeDefined()
    expect(mocks.sendCapiTestEventFor).not.toHaveBeenCalled()
  })
})

describe("conversions actions: retrying a Google Ads conversion", () => {
  const retryGoogle = () =>
    retryConversionEventAction(WORKSPACE_ID, { id: "ga_5" })

  test("a member with only the conversions permission is told only a super admin can", async () => {
    mockMember({ conversions: true })

    const result = await retryGoogle()

    expect(result?.data).toEqual({ success: false, refusal: "superAdminOnly" })
    expect(mocks.retryConversionEvent).not.toHaveBeenCalled()
  })

  test("a support session is refused even with its synthetic super admin", async () => {
    mocks.resolveWorkspaceAccess.mockResolvedValue({
      workspace: { id: WORKSPACE_ID, ownerId: "owner-1" },
      member: { userId: "user-1", permissions: { superAdmin: true } },
      isSupportSession: true,
    })

    const result = await retryGoogle()

    expect(result?.data).toEqual({ success: false, refusal: "superAdminOnly" })
    expect(mocks.retryConversionEvent).not.toHaveBeenCalled()
  })

  test("a super admin retries it through the same function the public route calls", async () => {
    mockMember({ superAdmin: true })

    await retryGoogle()

    expect(mocks.retryConversionEvent).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: "ga_5",
    })
  })
})

describe("conversions actions: the same operation as the public route", () => {
  beforeEach(() => mockMember({ conversions: true }))

  test("an offline send spends the same per-workspace rate limit the public route does", async () => {
    await callers.send()

    expect(mocks.assertSendNotRateLimited).toHaveBeenCalledWith(WORKSPACE_ID)
  })

  test("a rate-limited send reaches no service", async () => {
    mocks.assertSendNotRateLimited.mockRejectedValueOnce(new Error("limited"))

    const result = await callers.send()

    expect(result?.serverError).toBeDefined()
    expect(mocks.sendOfflineEvents).not.toHaveBeenCalled()
  })

  test("a retry reaches retryConversionEvent with the workspace and the event id", async () => {
    await callers.retry()

    expect(mocks.retryConversionEvent).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: "mc_1",
    })
  })
  test("a retry or resend the server refuses comes back as its stable reason, not its English message", async () => {
    mocks.retryConversionEvent.mockRejectedValueOnce(
      eventActionRefusedError("tooOld"),
    )
    mocks.resendMetaCapiEvent.mockRejectedValueOnce(
      eventActionRefusedError("stillSending"),
    )

    const retried = await callers.retry()
    const resent = await callers.resend()

    expect(retried?.data).toEqual({ success: false, refusal: "tooOld" })
    expect(resent?.data).toEqual({ success: false, refusal: "stillSending" })
  })

  test("a retry that worked says so with the event now waiting", async () => {
    const result = await callers.retry()

    expect(result?.data).toEqual({ success: true, id: "mc_1" })
  })

  test("a failure that is not a declared refusal is still thrown", async () => {
    mocks.retryConversionEvent.mockRejectedValueOnce(new Error("boom"))

    const result = await callers.retry()

    expect(result?.data).toBeUndefined()
    expect(result?.serverError).toBeDefined()
  })
})
