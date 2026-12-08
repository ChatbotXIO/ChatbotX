import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  getJob: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  findBySourceKey: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  findArchivedEvent: vi.fn(),
  findInbox: vi.fn(),
  findContactInbox: vi.fn(),
  messengerFind: vi.fn(),
  instagramFind: vi.fn(),
  whatsappFind: vi.fn(),
  deliver: vi.fn(),
  findContact: vi.fn(),
  findOrderByNumber: vi.fn(),
  lockForCreate: vi.fn(),
  findLedgerKeys: vi.fn(),
  insertOrAlreadySent: vi.fn(),
  readDestinationState: vi.fn(),
  findBlockingHolders: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/client")>()),
  db: { transaction: (run: (tx: undefined) => unknown) => run(undefined) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: {
    lockForCreate: mocks.lockForCreate,
    readState: mocks.readDestinationState,
  },
  conversionOrderOccurrenceRepository: {
    findBlockingHolders: mocks.findBlockingHolders,
  },
  orderOccurrenceKeyOf: (key: {
    channel: string
    metaResourceId: string
    orderId: string
    eventType: string
  }) => `${key.channel}:${key.metaResourceId}:${key.orderId}:${key.eventType}`,
  conversionEventRepository: { findByOrigin: mocks.findArchivedEvent },
  metaCapiEventRepository: {
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
    insertManyIgnoreDuplicateOrAlreadySent: mocks.insertOrAlreadySent,
    findBySourceKey: mocks.findBySourceKey,
    // The one key of a manual send, answered by `findBySourceKey`.
    findBySourceKeys: async (input: {
      workspaceId: string
      channel: string
      sourceKeys: string[]
    }) => {
      const row = await mocks.findBySourceKey({
        workspaceId: input.workspaceId,
        channel: input.channel,
        sourceKey: input.sourceKeys[0],
      })
      return row ? [{ ...row, sourceKey: input.sourceKeys[0] }] : []
    },
    findWorkspaceEvent: mocks.findWorkspaceEvent,
  },
  conversionIdempotencyKeyRepository: { findMany: mocks.findLedgerKeys },
  orderRepository: { findByNumber: mocks.findOrderByNumber },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendMetaCapiEvent: "sendMetaCapiEvent" },
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
  integrationQueue: { getJob: mocks.getJob },
}))
vi.mock("../src/meta-conversions/delivery", () => ({
  deliverClaimedMetaCapiEvent: mocks.deliver,
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { get: vi.fn() },
}))
vi.mock("../src/contact/service", () => ({
  contactService: { findById: mocks.findContact },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { findByIdOrFail: mocks.findInbox },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { findByUncached: mocks.findContactInbox },
}))
vi.mock("../src/integration-messenger/service", () => ({
  messengerIntegrationService: {
    findByInboxIdForWorkspace: mocks.messengerFind,
  },
}))
vi.mock("../src/integration-instagram/service", () => ({
  instagramIntegrationService: {
    findByInboxIdForWorkspace: mocks.instagramFind,
  },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: { findByInboxIdForWorkspace: mocks.whatsappFind },
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (v: unknown) => v },
  encryptUtils: { decryptObject: vi.fn(), encryptObject: vi.fn() },
}))

const {
  customerSendBlocker,
  metaCapiManualErrors,
  sendManualEvent,
  getManualEvent,
} = await import("../src/meta-conversions/manual-event")
const { previewManualEvent, getConversationSignalState } = await import(
  "../src/meta-conversions/manual-event-preview"
)
const { mergeHashedUserData, hashCustomerIdentifiers } = await import(
  "../src/meta-conversions/hash-user-data"
)
const { enqueueEventInput } = await import("../src/meta-conversions/schema")
const { hashedCapiUserDataSchema } = await import(
  "@chatbotx.io/utils/meta-capi"
)
const { sha256Hex } = await import("@chatbotx.io/utils/crypto")

const REQUEST_HASH_V2 = /^v2:/
const SHA_A = "a".repeat(64)
const SHA_B = "b".repeat(64)

const workspaceVn = { id: "ws-1", targetCountry: "VN" }
const workspaceUs = { id: "ws-1", targetCountry: "US" }

const connectedRow = {
  id: "int-1",
  inboxId: "inbox-1",
  workspaceId: "ws-1",
  datasetId: "ds-1",
  hasCapiScope: true,
  capiAccessToken: null,
  capiDisconnectedAt: null,
  capiTestEventCode: null,
  type: "facebook",
  pageId: "page-1",
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "contact-1",
  referral: null,
}
const contactInboxWithClick = {
  ...contactInbox,
  referral: { ctwaClid: "click-1" },
}

const inboxOf = (channel: string) => ({
  id: "inbox-1",
  name: "Acme",
  channel,
})

const storedEvent = (over: Record<string, unknown> = {}) => ({
  id: "evt-1",
  workspaceId: "ws-1",
  attempt: 0,
  capiStatus: "pending",
  capiError: null,
  capiSentAt: null,
  eventName: "Purchase",
  contactInboxId: "ci-1",
  currency: "VND",
  value: "100000",
  userData: null,
  source: "manual",
  conversationId: "conv-1",
  createdAt: new Date("2026-11-29T00:00:00.000Z"),
  ...over,
})

const SENT_AT = new Date("2026-11-29T00:00:05.000Z")

const purchase = {
  workspace: workspaceVn,
  contactInbox,
  eventName: "Purchase",
  value: "100000",
}

const insertedValues = () => mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.enqueueIntegrationJob.mockResolvedValue(undefined)
  mocks.findArchivedEvent.mockResolvedValue(null)
  mocks.findInbox.mockResolvedValue(inboxOf("messenger"))
  mocks.messengerFind.mockResolvedValue(connectedRow)
  mocks.instagramFind.mockResolvedValue(connectedRow)
  mocks.whatsappFind.mockResolvedValue(connectedRow)
  mocks.insertIgnoreDuplicate.mockImplementation(
    async (values: Record<string, unknown>) => storedEvent(values),
  )
  mocks.lockForCreate.mockResolvedValue({
    isDisconnected: false,
    datasetId: null,
  })
  mocks.findBySourceKey.mockResolvedValue(null)
  mocks.findLedgerKeys.mockResolvedValue([])
  mocks.getJob.mockResolvedValue(null)
  mocks.deliver.mockResolvedValue(undefined)
  mocks.findContact.mockResolvedValue(null)
  // Delivery ends the claimed row as sent unless a test says otherwise.
  mocks.findWorkspaceEvent.mockImplementation(async () =>
    storedEvent({ capiStatus: "sent", capiSentAt: SENT_AT }),
  )
})

describe("sendManualEvent input by kind", () => {
  test("orderValue stores value and the workspace default currency (VN -> VND)", async () => {
    await sendManualEvent(purchase)

    expect(insertedValues()).toMatchObject({
      source: "manual",
      actionSource: "business_messaging",
      eventName: "Purchase",
      value: "100000",
      currency: "VND",
      contactInboxId: "ci-1",
    })
  })

  test("default currency follows a non-VN target country", async () => {
    await sendManualEvent({ ...purchase, workspace: workspaceUs })

    expect(insertedValues().currency).toBe("USD")
  })

  test("falls back to USD when the workspace has no target country", async () => {
    await sendManualEvent({
      ...purchase,
      workspace: { id: "ws-1", targetCountry: null },
    })

    expect(insertedValues().currency).toBe("USD")
  })

  test("accepts a safe number value and an explicit lowercase currency", async () => {
    await sendManualEvent({ ...purchase, value: 19.99, currency: "usd" })

    expect(insertedValues()).toMatchObject({ value: "19.99", currency: "USD" })
  })

  test.each([
    ["missing", undefined],
    ["zero", "0"],
    ["negative", "-5"],
    ["comma decimal", "12,50"],
    ["text", "abc"],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["unsafe number", 2 ** 60],
  ])("rejects a %s value", async (_label, value) => {
    await expect(sendManualEvent({ ...purchase, value })).rejects.toMatchObject(
      { code: "metaCapiValueInvalid", httpStatusCode: 422 },
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("stores a trimmed orderId for an order signal and none when absent or blank", async () => {
    await sendManualEvent({ ...purchase, orderId: "  ORD-1  " })
    expect(insertedValues().orderId).toBe("ORD-1")

    mocks.insertIgnoreDuplicate.mockClear()
    await sendManualEvent(purchase)
    expect(insertedValues().orderId).toBeNull()

    mocks.insertIgnoreDuplicate.mockClear()
    await sendManualEvent({ ...purchase, orderId: "   " })
    expect(insertedValues().orderId).toBeNull()
  })

  test("accepts a 200-character orderId and rejects 201", async () => {
    await expect(
      sendManualEvent({ ...purchase, orderId: "a".repeat(200) }),
    ).resolves.toMatchObject({ duplicate: false })
    mocks.insertIgnoreDuplicate.mockClear()

    await expect(
      sendManualEvent({ ...purchase, orderId: "a".repeat(201) }),
    ).rejects.toMatchObject({
      code: "metaCapiOrderIdInvalid",
      httpStatusCode: 422,
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("LeadSubmitted ignores an orderId", async () => {
    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      eventName: "LeadSubmitted",
      email: "a@b.co",
      orderId: "ORD-1",
    })

    expect(insertedValues().orderId).toBeNull()
  })

  test.each([
    "US",
    "DOLLAR",
    "ZZZ",
  ])("rejects currency %s", async (currency) => {
    await expect(
      sendManualEvent({ ...purchase, currency }),
    ).rejects.toMatchObject({ code: "metaCapiCurrencyInvalid" })
  })

  test("customerIdentifier hashes a VN local phone as E.164 and stores no plaintext", async () => {
    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      eventName: "LeadSubmitted",
      phone: "0382123123",
      email: "John_Smith@Gmail.com",
    })

    const stored = insertedValues()
    expect(stored.userData).toEqual({
      em: [await sha256Hex("john_smith@gmail.com")],
      ph: [await sha256Hex("84382123123")],
    })
    expect(stored.value).toBeNull()
    expect(JSON.stringify(stored)).not.toContain("0382123123")
    expect(JSON.stringify(stored)).not.toContain("Gmail")
  })

  test("customerIdentifier accepts a single identifier", async () => {
    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      eventName: "LeadSubmitted",
      email: "a@b.co",
    })

    expect(insertedValues().userData).toEqual({
      em: [await sha256Hex("a@b.co")],
    })
  })

  test.each([
    ["no identifier", {}, "metaCapiIdentifierRequired"],
    [
      "blank identifiers",
      { email: " ", phone: "" },
      "metaCapiIdentifierRequired",
    ],
    ["invalid email", { email: "not-an-email" }, "metaCapiEmailInvalid"],
    ["invalid phone", { phone: "12" }, "metaCapiPhoneInvalid"],
    [
      "valid email with invalid phone",
      { email: "a@b.co", phone: "12" },
      "metaCapiPhoneInvalid",
    ],
  ])("customerIdentifier rejects %s", async (_label, fields, code) => {
    await expect(
      sendManualEvent({
        workspace: workspaceVn,
        contactInbox,
        eventName: "LeadSubmitted",
        ...fields,
      }),
    ).rejects.toMatchObject({ code })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test.each([
    "InitiateCheckout",
    "CartAbandoned",
    "Lead",
    "Unknown",
  ])("refuses non-manual event %s", async (eventName) => {
    await expect(
      sendManualEvent({ ...purchase, eventName }),
    ).rejects.toMatchObject({ code: "metaCapiSignalNotManual" })
  })

  test("passes createdById and conversationId through, inserts the row claimed and returns the final status", async () => {
    const result = await sendManualEvent({
      ...purchase,
      createdById: "user-1",
      conversationId: "conv-1",
    })

    expect(insertedValues()).toMatchObject({
      createdById: "user-1",
      conversationId: "conv-1",
      capiStatus: "sending",
      claimToken: expect.any(String),
      claimedAt: expect.any(Date),
    })
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    expect(mocks.deliver).toHaveBeenCalledTimes(1)
    expect(mocks.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "immediate",
        lease: {
          id: "evt-1",
          workspaceId: "ws-1",
          claimToken: insertedValues().claimToken,
        },
      }),
    )
    expect(result).toEqual({
      id: "evt-1",
      eventName: "Purchase",
      status: "sent",
      orderId: null,
      failureReason: null,
      duplicate: false,
      createdAt: new Date("2026-11-29T00:00:00.000Z"),
      sentAt: SENT_AT,
    })
    expect(result).not.toHaveProperty("userData")
    expect(result).not.toHaveProperty("createdById")
  })

  test("a destination disconnected between the check and the insert is refused as not connected, and nothing is stored or sent", async () => {
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: true,
      datasetId: null,
    })

    await expect(sendManualEvent({ ...purchase })).rejects.toMatchObject({
      code: metaCapiManualErrors.notConnected.code,
    })

    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.deliver).not.toHaveBeenCalled()
  })

  test.each([
    ["failed", "capi:outcomeUnknown", "outcomeUnknown"],
    ["failed", "(#100) bad", "deliveryFailed"],
    ["skipped_no_scope", null, "notConnected"],
  ])("returns the delivery's final %s (%s) with reason %s", async (capiStatus, capiError, failureReason) => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      storedEvent({ capiStatus, capiError }),
    )

    await expect(sendManualEvent(purchase)).resolves.toMatchObject({
      status: capiStatus,
      failureReason,
      duplicate: false,
    })
  })

  test("a delivery that lost its lease still reports the row's stored state", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      storedEvent({ capiStatus: "failed", capiError: "capi:outcomeUnknown" }),
    )

    await expect(sendManualEvent(purchase)).resolves.toMatchObject({
      status: "failed",
      failureReason: "outcomeUnknown",
    })
  })

  test("a refusal delivers nothing and stores nothing", async () => {
    mocks.messengerFind.mockResolvedValue({ ...connectedRow, datasetId: null })

    await expect(sendManualEvent(purchase)).rejects.toMatchObject({
      code: "metaCapiNotConnected",
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.deliver).not.toHaveBeenCalled()
  })
})

describe("sendManualEvent refusals", () => {
  test("Instagram Business Login is unsupported", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("instagram"))
    mocks.instagramFind.mockResolvedValue({
      ...connectedRow,
      type: "instagram",
    })

    await expect(sendManualEvent(purchase)).rejects.toMatchObject({
      code: "metaCapiChannelUnsupported",
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("a channel without CAPI is unsupported", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("webchat"))

    await expect(sendManualEvent(purchase)).rejects.toMatchObject({
      code: "metaCapiChannelUnsupported",
    })
  })

  test.each([
    ["no dataset", { datasetId: null }, "metaCapiNotConnected"],
    [
      "disconnected",
      { capiDisconnectedAt: new Date() },
      "metaCapiNotConnected",
    ],
    [
      "permission lapsed",
      { hasCapiScope: false, capiAccessToken: null },
      "metaCapiReconnectRequired",
    ],
  ])("messenger %s is refused", async (_label, over, code) => {
    mocks.messengerFind.mockResolvedValue({ ...connectedRow, ...over })

    await expect(sendManualEvent(purchase)).rejects.toMatchObject({
      code,
      httpStatusCode: 409,
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("WhatsApp without a ctwa_clid is refused", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("whatsapp"))

    await expect(sendManualEvent(purchase)).rejects.toMatchObject({
      code: "metaCapiClickIdMissing",
    })
  })

  test("WhatsApp with a ctwa_clid is sent", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("whatsapp"))

    await sendManualEvent({ ...purchase, contactInbox: contactInboxWithClick })

    expect(insertedValues()).toMatchObject({ channel: "whatsapp" })
  })

  test("loads the integration once", async () => {
    await sendManualEvent(purchase)

    expect(mocks.messengerFind).toHaveBeenCalledTimes(1)
  })
})

describe("sendManualEvent idempotency", () => {
  const key = "key-1"
  const keySource = async () => `manual:${await sha256Hex(key)}`

  test("derives the source key from the hashed idempotency key", async () => {
    await sendManualEvent({ ...purchase, idempotencyKey: key })

    expect(insertedValues().sourceKey).toBe(await keySource())
    expect(insertedValues().sourceKey).not.toContain(key)
  })

  test("without a key every call is a new event, even on WhatsApp", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("whatsapp"))
    const wa = { ...purchase, contactInbox: contactInboxWithClick }

    await sendManualEvent(wa)
    await sendManualEvent(wa)

    const [a, b] = mocks.insertIgnoreDuplicate.mock.calls.map(
      ([values]) => values.sourceKey,
    )
    expect(a).not.toBe(b)
    expect(String(a).startsWith("manual:")).toBe(true)
  })

  test("the same key and payload returns the stored outcome and never sends again", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ capiStatus: "sent", capiSentAt: SENT_AT }),
    )

    const result = await sendManualEvent({ ...purchase, idempotencyKey: key })

    expect(result).toMatchObject({
      id: "evt-1",
      duplicate: true,
      status: "sent",
      sentAt: SENT_AT,
    })
    expect(mocks.deliver).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("a replay while the first request is still sending returns `sending` and never resends", async () => {
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ capiStatus: "sending" }),
    )

    const result = await sendManualEvent({ ...purchase, idempotencyKey: key })

    expect(result).toMatchObject({ status: "sending", duplicate: true })
    expect(mocks.deliver).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    expect(mocks.getJob).not.toHaveBeenCalled()
  })

  test("a replay of a failed send returns the failure and does not retry it", async () => {
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ capiStatus: "failed", capiError: "capi:outcomeUnknown" }),
    )

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({
      status: "failed",
      failureReason: "outcomeUnknown",
      duplicate: true,
    })
    expect(mocks.deliver).not.toHaveBeenCalled()
  })

  test("a numerically equal value counts as the same payload", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedEvent({ value: "100000.00" }))

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ duplicate: true })
  })

  test.each([
    ["value", { value: "5" }],
    ["event name", { eventName: "OrderShipped" }],
    ["currency", { currency: "USD" }],
  ])("the same key with another %s conflicts", async (_label, override) => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedEvent())

    await expect(
      sendManualEvent({ ...purchase, ...override, idempotencyKey: key }),
    ).rejects.toMatchObject({
      code: "metaCapiEventIdempotencyKeyConflict",
      httpStatusCode: 409,
    })
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("the same key with an equal value in another notation is a duplicate", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedEvent({ value: "19.90" }))

    await expect(
      sendManualEvent({ ...purchase, value: "19.9", idempotencyKey: key }),
    ).resolves.toMatchObject({ duplicate: true })
  })

  test("the same key with a value differing beyond float precision conflicts", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ value: "9007199254740990.10" }),
    )

    await expect(
      sendManualEvent({
        ...purchase,
        value: "9007199254740990.2",
        idempotencyKey: key,
      }),
    ).rejects.toMatchObject({
      code: "metaCapiEventIdempotencyKeyConflict",
      httpStatusCode: 409,
    })
  })

  test("the same key with another orderId conflicts and the same orderId is a duplicate", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedEvent({ orderId: "ORD-1" }))

    await expect(
      sendManualEvent({ ...purchase, orderId: "ORD-2", idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
    await expect(
      sendManualEvent({ ...purchase, orderId: " ORD-1 ", idempotencyKey: key }),
    ).resolves.toMatchObject({ duplicate: true, orderId: "ORD-1" })
  })

  test("the same key for another contact inbox conflicts", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ contactInboxId: "ci-other" }),
    )

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
  })

  test("the same key with other identifiers conflicts and the same identifiers do not", async () => {
    const lead = {
      workspace: workspaceVn,
      contactInbox,
      eventName: "LeadSubmitted",
      idempotencyKey: key,
    }
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({
        eventName: "LeadSubmitted",
        value: null,
        currency: null,
        userData: { em: [await sha256Hex("a@b.co")] },
      }),
    )

    await expect(
      sendManualEvent({ ...lead, email: "other@b.co" }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
    await expect(
      sendManualEvent({ ...lead, email: "A@B.co" }),
    ).resolves.toMatchObject({ duplicate: true })
  })

  test("a replay is answered from the stored event even after the channel was disconnected", async () => {
    mocks.findBySourceKey.mockResolvedValue(storedEvent())
    mocks.messengerFind.mockResolvedValue({
      ...connectedRow,
      capiDisconnectedAt: new Date(),
    })

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ id: "evt-1", duplicate: true })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("a different payload under a stored key conflicts rather than reporting the refusal", async () => {
    mocks.findBySourceKey.mockResolvedValue(storedEvent())
    mocks.messengerFind.mockResolvedValue({ ...connectedRow, datasetId: null })

    await expect(
      sendManualEvent({ ...purchase, value: "5", idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
  })

  test("a new key on a disconnected channel is still refused", async () => {
    mocks.messengerFind.mockResolvedValue({ ...connectedRow, datasetId: null })

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiNotConnected" })
  })

  test("a concurrent first request that loses the insert race returns the winner as a duplicate", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedEvent({ capiStatus: "sending" }))

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({
      id: "evt-1",
      duplicate: true,
      status: "sending",
    })
    expect(mocks.findBySourceKey).toHaveBeenCalledTimes(2)
    expect(mocks.deliver).not.toHaveBeenCalled()
  })

  test("losing the insert race with a different payload conflicts", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedEvent())

    await expect(
      sendManualEvent({ ...purchase, value: "5", idempotencyKey: key }),
    ).rejects.toMatchObject({ code: "metaCapiEventIdempotencyKeyConflict" })
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("a conflicting row that vanished before it could be read is a retryable conflict", async () => {
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(null)

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).rejects.toMatchObject({
      code: "metaCapiEventIdempotencyKeyConflict",
      httpStatusCode: 409,
    })
  })

  test("a delivery error that escapes (database down after Meta accepted) is logged and answered from the stored row, never rejected", async () => {
    mocks.deliver.mockRejectedValueOnce(new Error("db down"))
    mocks.findWorkspaceEvent.mockResolvedValue(
      storedEvent({ capiStatus: "sending" }),
    )

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ status: "sending", duplicate: false })
    expect(mocks.deliver).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()

    // A retry with the same key replays the row, never resends.
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ capiStatus: "sending" }),
    )
    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ status: "sending", duplicate: true })
    expect(mocks.deliver).toHaveBeenCalledTimes(1)
  })

  test("answers with the inserted sending snapshot when the status read fails after the send, and never resends", async () => {
    mocks.findWorkspaceEvent.mockRejectedValue(new Error("db down"))

    const result = await sendManualEvent({ ...purchase, idempotencyKey: key })

    expect(result).toMatchObject({
      id: "evt-1",
      status: "sending",
      failureReason: null,
      duplicate: false,
    })
    expect(mocks.deliver).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("answers with the inserted sending snapshot when the delivery threw and the stored row cannot be read either", async () => {
    mocks.deliver.mockRejectedValueOnce(new Error("db down"))
    mocks.findWorkspaceEvent.mockRejectedValue(new Error("still down"))

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({
      id: "evt-1",
      status: "sending",
      duplicate: false,
    })
    expect(mocks.deliver).toHaveBeenCalledTimes(1)
  })
})

describe("sendManualEvent idempotency keys that outlive the working row", () => {
  const key = "key-1"
  const keySource = async () => `manual:${await sha256Hex(key)}`

  /** The hash a first keyed send stored, read from what it inserted. */
  const firstSendHash = async (input: Record<string, unknown> = purchase) => {
    mocks.insertIgnoreDuplicate.mockClear()
    await sendManualEvent({ ...purchase, ...input, idempotencyKey: key })
    const hash = insertedValues().requestHash
    mocks.insertIgnoreDuplicate.mockClear()
    mocks.deliver.mockClear()
    return hash
  }

  const archivedSent = {
    originId: "evt-1",
    rawSource: "manual",
    status: "sent",
    statusReason: null,
    providerEventName: "Purchase",
    externalOrderId: null,
    errorCode: null,
    originCreatedAt: new Date("2026-11-29T00:00:00.000Z"),
    occurredAt: new Date("2026-11-29T00:00:00.000Z"),
    sentAt: SENT_AT,
  }

  test("a keyed send reserves its key in the ledger and stores the request hash; an unkeyed one does neither", async () => {
    await sendManualEvent({ ...purchase, idempotencyKey: key })
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceKey: await keySource(),
        requestHash: expect.stringMatching(REQUEST_HASH_V2),
      }),
      undefined,
      { reserveKey: true },
    )

    mocks.insertIgnoreDuplicate.mockClear()
    await sendManualEvent(purchase)
    expect(insertedValues().requestHash).toBeNull()
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      { reserveKey: false },
    )
  })

  test("a replay after the working row was pruned is answered from history and never sends again", async () => {
    const requestHash = await firstSendHash()
    mocks.findBySourceKey.mockResolvedValue(null)
    mocks.findLedgerKeys.mockResolvedValue([
      { sourceKey: await keySource(), originId: "evt-1", requestHash },
    ])
    mocks.findArchivedEvent.mockResolvedValue(archivedSent)

    const result = await sendManualEvent({ ...purchase, idempotencyKey: key })

    expect(result).toMatchObject({
      id: "evt-1",
      duplicate: true,
      status: "sent",
      sentAt: SENT_AT,
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.deliver).not.toHaveBeenCalled()
    expect(mocks.findArchivedEvent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      originStore: "metaCapi",
      originId: "evt-1",
    })
  })

  test("the same key with another payload after the prune is an idempotency conflict, not a new event", async () => {
    const requestHash = await firstSendHash()
    mocks.findLedgerKeys.mockResolvedValue([
      { sourceKey: await keySource(), originId: "evt-1", requestHash },
    ])
    mocks.findArchivedEvent.mockResolvedValue(archivedSent)

    await expect(
      sendManualEvent({ ...purchase, value: "5", idempotencyKey: key }),
    ).rejects.toMatchObject({
      code: metaCapiManualErrors.idempotencyKeyConflict.code,
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.deliver).not.toHaveBeenCalled()
  })

  test("a replay after the prune is answered even after the channel was disconnected", async () => {
    const requestHash = await firstSendHash()
    mocks.messengerFind.mockResolvedValue({
      ...connectedRow,
      capiDisconnectedAt: new Date(),
    })
    mocks.findLedgerKeys.mockResolvedValue([
      { sourceKey: await keySource(), originId: "evt-1", requestHash },
    ])
    mocks.findArchivedEvent.mockResolvedValue(archivedSent)

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ duplicate: true, status: "sent" })
  })

  test("the insert refused by the ledger (a prune between the read and the insert) is a replay, never a conflict or a send", async () => {
    const requestHash = await firstSendHash()
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(null)
    // Not held at the first read, held at the second: the ledger answers after the insert lost.
    mocks.findLedgerKeys
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { sourceKey: await keySource(), originId: "evt-1", requestHash },
      ])
    mocks.findArchivedEvent.mockResolvedValue(archivedSent)

    await expect(
      sendManualEvent({ ...purchase, idempotencyKey: key }),
    ).resolves.toMatchObject({ duplicate: true, status: "sent" })
    expect(mocks.deliver).not.toHaveBeenCalled()
  })
})

describe("sendManualEvent friendly fields", () => {
  test.each([
    ["purchase", "Purchase"],
    ["lead", "LeadSubmitted"],
    ["orderShipped", "OrderShipped"],
    ["orderReturned", "OrderReturned"],
  ] as const)("event %s is sent as the Meta name %s, exactly like eventName", async (event, eventName) => {
    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event,
      value: "5",
      email: "ana@example.com",
    })

    expect(insertedValues()).toMatchObject({ eventName })
  })

  test("exactly one of eventName and event is required", async () => {
    for (const input of [
      { eventName: "Purchase", event: "purchase" as const },
      {},
    ]) {
      await expect(
        sendManualEvent({
          workspace: workspaceVn,
          contactInbox,
          value: "5",
          ...input,
        }),
      ).rejects.toMatchObject({ code: "eventSelectionInvalid" })
    }
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("orderNumber fills value, currency and the order id from the order", async () => {
    mocks.findOrderByNumber.mockResolvedValue({
      id: "901",
      number: 1042,
      total: 250.5,
      currency: "VND",
      items: [{ productId: "p1", name: "A", quantity: 2, unitPrice: 100 }],
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 1042,
    })

    expect(mocks.findOrderByNumber).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      number: 1042,
    })
    expect(insertedValues()).toMatchObject({
      value: "250.5",
      currency: "VND",
      orderId: "1042",
      // The ChatbotX order itself, apart from the id Meta receives.
      storeOrderId: "901",
      contents: [{ id: "p1", quantity: 2, itemPrice: 100 }],
      contentIds: ["p1"],
    })
  })

  describe("oncePerOrder", () => {
    const orderPurchase = {
      workspace: workspaceVn,
      contactInbox,
      event: "purchase" as const,
      orderNumber: 1042,
    }

    beforeEach(() => {
      mocks.findOrderByNumber.mockResolvedValue({
        id: "901",
        number: 1042,
        total: 250.5,
        currency: "VND",
        items: [],
      })
      mocks.lockForCreate.mockResolvedValue({
        isDisconnected: false,
        datasetId: null,
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
    })

    test("takes the order ledger in the insert's transaction, keyed by the destination's Meta resource and the internal event", async () => {
      mocks.insertOrAlreadySent.mockImplementation(
        async (values: Record<string, unknown>[]) => ({
          inserted: [storedEvent(values[0] ?? {})],
          alreadySent: new Map(),
        }),
      )

      await sendManualEvent(orderPurchase)

      expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
      const [values, , options] = mocks.insertOrAlreadySent.mock.calls[0] ?? []
      expect(values[0]).toMatchObject({ storeOrderId: "901" })
      expect([...options.orderOccurrences.values()]).toEqual([
        { metaResourceId: "page-1", eventType: "purchase", source: "manual" },
      ])
    })

    test("an order event already sent to the destination is refused with who sent it, and nothing is delivered", async () => {
      mocks.insertOrAlreadySent.mockResolvedValue({
        inserted: [],
        alreadySent: new Map([
          [
            "any",
            { source: "autoSend", originStore: "adsConversion", originId: "7" },
          ],
        ]),
      })
      mocks.insertOrAlreadySent.mockImplementation(
        async (values: { sourceKey: string }[]) => ({
          inserted: [],
          alreadySent: new Map([
            [
              values[0]?.sourceKey,
              {
                source: "autoSend",
                originStore: "adsConversion",
                originId: "7",
              },
            ],
          ]),
        }),
      )

      await expect(sendManualEvent(orderPurchase)).rejects.toMatchObject({
        code: "orderEventAlreadySent",
        httpStatusCode: 409,
        data: { by: "autoSend", eventId: "ac_7" },
      })
      expect(mocks.deliver).not.toHaveBeenCalled()
    })

    test("perSource sends as it always did, with no ledger", async () => {
      mocks.lockForCreate.mockResolvedValue({
        isDisconnected: false,
        datasetId: null,
        metaResourceId: "page-1",
        orderEventDedup: "perSource",
      })

      await sendManualEvent(orderPurchase)

      expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
      expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledOnce()
    })

    test("a send that names no order takes no ledger", async () => {
      await sendManualEvent({ ...purchase })

      expect(mocks.insertOrAlreadySent).not.toHaveBeenCalled()
    })
  })

  test.each([
    ["no lines", []],
    [
      "more lines than an event carries",
      Array.from({ length: 51 }, (_, index) => ({
        productId: `p${index}`,
        name: "n",
        quantity: 1,
        unitPrice: 1,
      })),
    ],
  ])("an order with %s is sent with its value and no contents", async (_label, items) => {
    mocks.findOrderByNumber.mockResolvedValue({
      number: 7,
      total: 10,
      currency: "VND",
      items,
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 7,
    })

    expect(insertedValues()).toMatchObject({ value: "10" })
    expect(insertedValues().contents ?? null).toBeNull()
    expect(insertedValues().contentIds ?? null).toBeNull()
  })

  test("an order with a zero-quantity line is sent with its value and no contents", async () => {
    mocks.findOrderByNumber.mockResolvedValue({
      number: 7,
      total: 10,
      currency: "VND",
      items: [{ productId: "p1", name: "A", quantity: 0, unitPrice: 1 }],
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 7,
    })

    expect(insertedValues()).toMatchObject({ value: "10" })
    expect(insertedValues().contents ?? null).toBeNull()
  })

  test("an order line whose name is longer than the id limit is cut to it", async () => {
    mocks.findOrderByNumber.mockResolvedValue({
      number: 7,
      total: 10,
      currency: "VND",
      items: [
        { productId: null, name: "x".repeat(500), quantity: 1, unitPrice: 1 },
      ],
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 7,
    })

    expect(insertedValues().contents?.[0]?.id).toHaveLength(200)
  })

  test("orderNumber cannot be combined with value, currency or orderId, and an unknown order is refused", async () => {
    for (const extra of [
      { value: "5" },
      { currency: "USD" },
      { orderId: "X" },
    ]) {
      await expect(
        sendManualEvent({
          workspace: workspaceVn,
          contactInbox,
          event: "purchase",
          orderNumber: 1,
          ...extra,
        }),
      ).rejects.toMatchObject({ code: "orderFieldsConflict" })
    }
    mocks.findOrderByNumber.mockResolvedValue(null)
    await expect(
      sendManualEvent({
        workspace: workspaceVn,
        contactInbox,
        event: "purchase",
        orderNumber: 9,
      }),
    ).rejects.toMatchObject({ code: "orderNotFound" })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("the legacy call (eventName only) is unchanged: no order is read", async () => {
    await sendManualEvent(purchase)

    expect(mocks.findOrderByNumber).not.toHaveBeenCalled()
    expect(insertedValues()).toMatchObject({
      eventName: "Purchase",
      value: "100000",
    })
  })
})

describe("previewManualEvent (dryRun)", () => {
  test("reports a sendable event as ready and stores, queues and delivers nothing", async () => {
    const readiness = await previewManualEvent({
      ...purchase,
      event: undefined,
    })

    expect(readiness).toEqual({ ready: true, issues: [] })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
    expect(mocks.deliver).not.toHaveBeenCalled()
  })

  test("reports what would stop it: not connected, unsupported channel, missing WhatsApp click", async () => {
    mocks.messengerFind.mockResolvedValue({ ...connectedRow, datasetId: null })
    expect((await previewManualEvent(purchase)).issues).toEqual([
      { code: "destinationNotConnected", message: expect.any(String) },
    ])

    mocks.findInbox.mockResolvedValue(inboxOf("telegram"))
    expect((await previewManualEvent(purchase)).issues[0]?.code).toBe(
      "channelUnsupported",
    )

    mocks.findInbox.mockResolvedValue(inboxOf("whatsapp"))
    expect((await previewManualEvent(purchase)).issues[0]?.code).toBe(
      "metaCapiClickIdMissing",
    )
    expect(
      (
        await previewManualEvent({
          ...purchase,
          contactInbox: contactInboxWithClick,
        })
      ).ready,
    ).toBe(true)
  })

  describe("an order's event the ledger holds", () => {
    const order = {
      id: "901",
      number: 1042,
      total: 250.5,
      currency: "VND",
      items: [],
    }
    const preview = () =>
      previewManualEvent({
        ...purchase,
        eventName: undefined,
        event: "purchase",
        orderNumber: 1042,
        value: undefined,
        currency: undefined,
      })

    beforeEach(() => {
      mocks.findOrderByNumber.mockResolvedValue(order)
      mocks.readDestinationState.mockResolvedValue({
        isDisconnected: false,
        datasetId: "ds",
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
      mocks.findBlockingHolders.mockResolvedValue(new Map())
    })

    test("reports orderEventAlreadySent naming the holder, as the send would refuse", async () => {
      mocks.findBlockingHolders.mockResolvedValue(
        new Map([
          [
            "messenger:page-1:901:purchase",
            { source: "autoSend", originStore: "adsConversion", originId: "7" },
          ],
        ]),
      )

      const readiness = await preview()

      expect(readiness.ready).toBe(false)
      expect(readiness.issues).toEqual([
        {
          code: "orderEventAlreadySent",
          message: expect.stringContaining("autoSend as ac_7"),
        },
      ])
    })

    test("a holder the next send would take over is not an issue", async () => {
      expect(await preview()).toEqual({ ready: true, issues: [] })
    })

    test("perSource reads no ledger", async () => {
      mocks.readDestinationState.mockResolvedValue({
        isDisconnected: false,
        datasetId: "ds",
        metaResourceId: "page-1",
        orderEventDedup: "perSource",
      })

      expect((await preview()).ready).toBe(true)
      expect(mocks.findBlockingHolders).not.toHaveBeenCalled()
    })
  })

  test("invalid input fails exactly as the send would", async () => {
    await expect(
      previewManualEvent({ ...purchase, value: "abc" }),
    ).rejects.toMatchObject({
      code: "metaCapiValueInvalid",
    })
  })
})

describe("getConversationSignalState", () => {
  test("reports a connected messenger inbox with one integration read", async () => {
    mocks.messengerFind.mockResolvedValue({
      ...connectedRow,
      capiTestEventCode: "TEST1",
    })

    await expect(
      getConversationSignalState({
        workspace: workspaceVn,
        contactInbox,
        includeCustomerIdentifier: true,
      }),
    ).resolves.toEqual({
      support: "supported",
      connection: "connected",
      testMode: true,
      defaultCurrency: "VND",
      inbox: { id: "inbox-1", channel: "messenger" },
      integrationId: "int-1",
      customerIdentifier: null,
    })
    expect(mocks.messengerFind).toHaveBeenCalledTimes(1)
    expect(mocks.findContact).toHaveBeenCalledTimes(1)
    expect(mocks.findContact).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("reports Instagram Business Login as unsupportedLogin", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("instagram"))
    mocks.instagramFind.mockResolvedValue({
      ...connectedRow,
      type: "instagram",
      datasetId: null,
    })

    await expect(
      getConversationSignalState({
        workspace: workspaceUs,
        contactInbox,
        includeCustomerIdentifier: true,
      }),
    ).resolves.toMatchObject({
      support: "unsupportedLogin",
      connection: "notConnected",
      defaultCurrency: "USD",
    })
  })

  test.each([
    [
      "the phone when the contact has both",
      { phoneNumber: "+84382123123", email: "a@b.co" },
      "+84382123123",
    ],
    [
      "the email when there is no phone",
      { phoneNumber: null, email: "a@b.co" },
      "a@b.co",
    ],
    [
      "null when the contact has neither",
      { phoneNumber: null, email: null },
      null,
    ],
  ])("prefills %s", async (_name, contact, expected) => {
    mocks.findContact.mockResolvedValue(contact)

    await expect(
      getConversationSignalState({
        workspace: workspaceVn,
        contactInbox,
        includeCustomerIdentifier: true,
      }),
    ).resolves.toMatchObject({ customerIdentifier: expected })
  })

  test("without the email and phone permission it returns null and reads no contact", async () => {
    mocks.findContact.mockResolvedValue({
      phoneNumber: "+84382123123",
      email: "a@b.co",
    })

    await expect(
      getConversationSignalState({
        workspace: workspaceVn,
        contactInbox,
        includeCustomerIdentifier: false,
      }),
    ).resolves.toMatchObject({ customerIdentifier: null })
    expect(mocks.findContact).not.toHaveBeenCalled()
  })

  test("reports a reconnect state", async () => {
    mocks.messengerFind.mockResolvedValue({
      ...connectedRow,
      hasCapiScope: false,
    })

    await expect(
      getConversationSignalState({
        workspace: workspaceVn,
        contactInbox,
        includeCustomerIdentifier: true,
      }),
    ).resolves.toMatchObject({ connection: "reconnect" })
  })

  test("a channel without CAPI reads no integration", async () => {
    mocks.findInbox.mockResolvedValue(inboxOf("telegram"))

    await expect(
      getConversationSignalState({
        workspace: workspaceVn,
        contactInbox,
        includeCustomerIdentifier: true,
      }),
    ).resolves.toMatchObject({
      support: "unsupportedChannel",
      connection: "notConnected",
      testMode: false,
      integrationId: null,
      customerIdentifier: null,
    })
    expect(mocks.messengerFind).not.toHaveBeenCalled()
    expect(mocks.findContact).not.toHaveBeenCalled()
  })
})

describe("getManualEvent", () => {
  test("projects a manual event with its contact and conversation", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(
      storedEvent({
        capiStatus: "sent",
        capiSentAt: new Date("2026-11-29T00:01:00.000Z"),
        userData: { em: [SHA_A] },
      }),
    )
    mocks.findContactInbox.mockResolvedValue({ contactId: "contact-9" })

    const result = await getManualEvent({ workspaceId: "ws-1", id: "evt-1" })

    expect(result).toEqual({
      event: {
        id: "evt-1",
        eventName: "Purchase",
        status: "sent",
        orderId: null,
        failureReason: null,
        createdAt: new Date("2026-11-29T00:00:00.000Z"),
        sentAt: new Date("2026-11-29T00:01:00.000Z"),
      },
      contactId: "contact-9",
    })
  })

  test("hides flow and trigger events and unknown ids", async () => {
    mocks.findWorkspaceEvent.mockResolvedValueOnce(
      storedEvent({ source: "flowStep" }),
    )
    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "evt-1" }),
    ).resolves.toBeNull()

    mocks.findWorkspaceEvent.mockResolvedValueOnce(null)
    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "nope" }),
    ).resolves.toBeNull()
  })
})

describe("getManualEvent after the working row is pruned", () => {
  const archivedEvent = (over: Record<string, unknown> = {}) => ({
    originId: "evt-1",
    workspaceId: "ws-1",
    rawSource: "manual",
    providerEventName: "Purchase",
    status: "sent",
    statusReason: null,
    errorCode: null,
    externalOrderId: null,
    contactId: "contact-9",
    occurredAt: new Date("2026-11-29T00:00:00.000Z"),
    sentAt: new Date("2026-11-29T00:01:00.000Z"),
    ...over,
  })

  test("answers a manual event from history with the same fields the working row gives", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)
    mocks.findArchivedEvent.mockResolvedValue(archivedEvent())

    const result = await getManualEvent({ workspaceId: "ws-1", id: "evt-1" })

    expect(mocks.findArchivedEvent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      originStore: "metaCapi",
      originId: "evt-1",
    })
    expect(result).toEqual({
      event: {
        id: "evt-1",
        eventName: "Purchase",
        status: "sent",
        orderId: null,
        failureReason: null,
        createdAt: new Date("2026-11-29T00:00:00.000Z"),
        sentAt: new Date("2026-11-29T00:01:00.000Z"),
      },
      contactId: "contact-9",
    })
  })

  test("restores the raw status of a skipped event and derives its failure reason", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)
    mocks.findArchivedEvent.mockResolvedValue(
      archivedEvent({ status: "skipped", statusReason: "skipped_no_identity" }),
    )

    const result = await getManualEvent({ workspaceId: "ws-1", id: "evt-1" })

    expect(result?.event).toMatchObject({
      status: "skipped_no_identity",
      failureReason: "noClickId",
    })
  })

  test("keeps the reserved sweep error as its failure reason", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)
    mocks.findArchivedEvent.mockResolvedValue(
      archivedEvent({
        status: "failed",
        errorCode: "capi:outcomeUnknown",
        sentAt: null,
      }),
    )

    const result = await getManualEvent({ workspaceId: "ws-1", id: "evt-1" })

    expect(result?.event).toMatchObject({
      status: "failed",
      failureReason: "outcomeUnknown",
    })
  })

  test("still hides flow, trigger and test events, and never reads history when the working row exists", async () => {
    mocks.findWorkspaceEvent.mockResolvedValueOnce(null)
    mocks.findArchivedEvent.mockResolvedValueOnce(
      archivedEvent({ rawSource: "flowStep" }),
    )
    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "evt-1" }),
    ).resolves.toBeNull()

    mocks.findWorkspaceEvent.mockResolvedValueOnce(null)
    mocks.findArchivedEvent.mockResolvedValueOnce(
      archivedEvent({ rawSource: "manualTest" }),
    )
    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "evt-1" }),
    ).resolves.toBeNull()

    mocks.findWorkspaceEvent.mockResolvedValueOnce(
      storedEvent({ source: "flowStep" }),
    )
    mocks.findArchivedEvent.mockClear()
    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "evt-1" }),
    ).resolves.toBeNull()
    expect(mocks.findArchivedEvent).not.toHaveBeenCalled()
  })

  test("does not answer a history row that is still queued", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)
    mocks.findArchivedEvent.mockResolvedValue(
      archivedEvent({ status: "queued" }),
    )

    await expect(
      getManualEvent({ workspaceId: "ws-1", id: "evt-1" }),
    ).resolves.toBeNull()
  })
})

describe("hashedCapiUserDataSchema", () => {
  test("accepts lowercase sha256 for em and ph", () => {
    expect(
      hashedCapiUserDataSchema.safeParse({ em: [SHA_A], ph: [SHA_B] }).success,
    ).toBe(true)
  })

  test.each([
    ["plaintext email", { em: ["a@b.co"] }],
    ["plaintext phone", { ph: ["+84382123123"] }],
    ["uppercase hex", { em: ["A".repeat(64)] }],
    ["wrong length", { em: ["a".repeat(63)] }],
    [
      "more than five",
      { em: ["1", "2", "3", "4", "5", "6"].map((c) => c.repeat(64)) },
    ],
    ["duplicates", { em: [SHA_A, SHA_A] }],
    ["empty list", { em: [] }],
    ["other keys", { fn: [SHA_A] }],
  ])("rejects %s", (_label, value) => {
    expect(hashedCapiUserDataSchema.safeParse(value).success).toBe(false)
  })

  test("enqueueEventInput validates userData and still accepts flow input", () => {
    const base = {
      workspaceId: "ws-1",
      channel: "messenger",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      sourceKey: "flow:s:ci:1",
      source: "flowStep",
    }
    expect(enqueueEventInput.safeParse(base).success).toBe(true)
    expect(
      enqueueEventInput.safeParse({ ...base, userData: { em: ["plain@x.co"] } })
        .success,
    ).toBe(false)
  })
})

describe("hash helpers", () => {
  test("hashCustomerIdentifiers omits identifiers that do not normalize", async () => {
    await expect(
      hashCustomerIdentifiers({ email: "nope", phone: "12" }),
    ).resolves.toEqual({})
  })

  test("mergeHashedUserData unions per field without duplicates, stored first", () => {
    expect(
      mergeHashedUserData(
        { em: [SHA_A], ph: [SHA_B] },
        { em: [SHA_A, SHA_B], external_id: [SHA_A] },
      ),
    ).toEqual({ em: [SHA_A, SHA_B], ph: [SHA_B], external_id: [SHA_A] })
  })

  test("mergeHashedUserData keeps the cap and tolerates no stored data", () => {
    const many = ["1", "2", "3", "4", "5", "6"].map((c) => c.repeat(64))
    expect(
      mergeHashedUserData({ em: many.slice(0, 4) }, { em: many }).em,
    ).toEqual(many.slice(0, 5))
    expect(mergeHashedUserData(null, { em: [SHA_A] })).toEqual({ em: [SHA_A] })
  })
})

describe("metaCapiManualErrors", () => {
  test("pins the code and status of every declared error, which the public API declares by the same names", async () => {
    const { metaCapiManualErrors } = await import(
      "../src/meta-conversions/manual-event"
    )

    expect(
      Object.values(metaCapiManualErrors).map(({ code, status }) => ({
        code,
        status,
      })),
    ).toEqual([
      { code: "metaCapiSignalNotManual", status: 422 },
      { code: "metaCapiChannelUnsupported", status: 422 },
      { code: "metaCapiNotConnected", status: 409 },
      { code: "metaCapiReconnectRequired", status: 409 },
      { code: "metaCapiClickIdMissing", status: 409 },
      { code: "metaCapiValueInvalid", status: 422 },
      { code: "metaCapiCurrencyInvalid", status: 422 },
      { code: "metaCapiOrderIdInvalid", status: 422 },
      { code: "metaCapiIdentifierRequired", status: 422 },
      { code: "metaCapiEmailInvalid", status: 422 },
      { code: "metaCapiPhoneInvalid", status: 422 },
      { code: "metaCapiEventIdempotencyKeyConflict", status: 409 },
    ])
  })
})

describe("when the event happened", () => {
  const NOW = new Date("2026-12-05T12:00:00.000Z")
  const DAY = 24 * 60 * 60 * 1000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("a time the member picked inside the chat window is stored as the event's time", async () => {
    const occurredAt = new Date(NOW.getTime() - 3 * DAY)

    await sendManualEvent({ ...purchase, occurredAt })

    expect(insertedValues().occurredAt).toEqual(occurredAt)
  })

  test("without a time the event is dated now", async () => {
    await sendManualEvent(purchase)

    expect(insertedValues().occurredAt).toEqual(NOW)
  })

  test.each([
    ["in the future", NOW.getTime() + DAY, "eventInFuture"],
    [
      "older than the 7 day chat window",
      NOW.getTime() - 8 * DAY,
      "eventTooOld",
    ],
  ])("a time %s is refused before anything is stored", async (_label, time, code) => {
    await expect(
      sendManualEvent({ ...purchase, occurredAt: new Date(time) }),
    ).rejects.toMatchObject({ code })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("an order event with no time of its own is dated by when the order reached that status", async () => {
    const paidAt = new Date(NOW.getTime() - 2 * DAY)
    mocks.findOrderByNumber.mockResolvedValue({
      id: "901",
      number: 1042,
      total: 250.5,
      currency: "VND",
      items: [],
      createdAt: new Date(NOW.getTime() - 3 * DAY),
      paymentMethod: "online",
      paidAt,
      history: [],
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 1042,
    })

    expect(insertedValues().occurredAt).toEqual(paidAt)
  })

  test("a time the member picked wins over the order's", async () => {
    const picked = new Date(NOW.getTime() - 1 * DAY)
    mocks.findOrderByNumber.mockResolvedValue({
      id: "901",
      number: 1042,
      total: 250.5,
      currency: "VND",
      items: [],
      createdAt: new Date(NOW.getTime() - 3 * DAY),
      paymentMethod: "online",
      paidAt: new Date(NOW.getTime() - 2 * DAY),
      history: [],
    })

    await sendManualEvent({
      workspace: workspaceVn,
      contactInbox,
      event: "purchase",
      orderNumber: 1042,
      occurredAt: picked,
    })

    expect(insertedValues().occurredAt).toEqual(picked)
  })

  test("an order whose own time is too old for a chat event is refused as too old, not sent with today's date", async () => {
    mocks.findOrderByNumber.mockResolvedValue({
      id: "901",
      number: 1042,
      total: 250.5,
      currency: "VND",
      items: [],
      createdAt: new Date(NOW.getTime() - 20 * DAY),
      paymentMethod: "online",
      paidAt: new Date(NOW.getTime() - 15 * DAY),
      history: [],
    })

    await expect(
      sendManualEvent({
        workspace: workspaceVn,
        contactInbox,
        event: "purchase",
        orderNumber: 1042,
      }),
    ).rejects.toMatchObject({ code: "eventTooOld" })
  })

  test("a time that is too old is an issue of the dry run, not an exception", async () => {
    const result = await previewManualEvent({
      ...purchase,
      occurredAt: new Date(NOW.getTime() - 8 * DAY),
    })

    expect(result.ready).toBe(false)
    expect(result.issues.map((issue) => issue.code)).toEqual(["eventTooOld"])
  })

  test("a replay is answered before the time is judged, and a different explicit time is a different request", async () => {
    const occurredAt = new Date(NOW.getTime() - 3 * DAY)
    mocks.findBySourceKey.mockResolvedValue(
      storedEvent({ occurredAt, currency: "VND", value: "100000" }),
    )
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)

    await expect(
      sendManualEvent({
        ...purchase,
        occurredAt,
        idempotencyKey: "k-1",
      }),
    ).resolves.toMatchObject({ duplicate: true })
    await expect(
      sendManualEvent({
        ...purchase,
        occurredAt: new Date(occurredAt.getTime() + 60_000),
        idempotencyKey: "k-1",
      }),
    ).rejects.toMatchObject({
      code: metaCapiManualErrors.idempotencyKeyConflict.code,
    })
  })
})

describe("what blocks a customer whatever the event", () => {
  test("a WhatsApp customer who did not come from an ad cannot be reported; Messenger and Instagram need no click", () => {
    expect(customerSendBlocker("whatsapp", { referral: null })).toBe(
      "noClickId",
    )
    expect(
      customerSendBlocker("whatsapp", {
        referral: { ctwaClid: "click-1" } as never,
      }),
    ).toBeNull()
    expect(customerSendBlocker("messenger", { referral: null })).toBeNull()
    expect(customerSendBlocker("instagram", { referral: null })).toBeNull()
  })
})
