import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  getJob: vi.fn(),
  insertIgnoreDuplicate: vi.fn(),
  findBySourceKey: vi.fn(),
  findWorkspaceEvent: vi.fn(),
  findInbox: vi.fn(),
  findContactInbox: vi.fn(),
  messengerFind: vi.fn(),
  instagramFind: vi.fn(),
  whatsappFind: vi.fn(),
  deliver: vi.fn(),
  findContact: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: {
    insertIgnoreDuplicate: mocks.insertIgnoreDuplicate,
    findBySourceKey: mocks.findBySourceKey,
    findWorkspaceEvent: mocks.findWorkspaceEvent,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendMetaCapiEvent: "sendMetaCapiEvent" },
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
  integrationQueue: { getJob: mocks.getJob },
}))
vi.mock("../src/meta-conversions/delivery", () => ({
  deliverClaimedMetaCapiEvent: mocks.deliver,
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

const { sendManualEvent, getConversationSignalState, getManualEvent } =
  await import("../src/meta-conversions/manual-event")
const { mergeHashedUserData, hashCustomerIdentifiers } = await import(
  "../src/meta-conversions/hash-user-data"
)
const { enqueueEventInput } = await import("../src/meta-conversions/schema")
const { hashedCapiUserDataSchema } = await import(
  "@chatbotx.io/utils/meta-capi"
)
const { sha256Hex } = await import("@chatbotx.io/utils/crypto")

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
  mocks.findInbox.mockResolvedValue(inboxOf("messenger"))
  mocks.messengerFind.mockResolvedValue(connectedRow)
  mocks.instagramFind.mockResolvedValue(connectedRow)
  mocks.whatsappFind.mockResolvedValue(connectedRow)
  mocks.insertIgnoreDuplicate.mockImplementation(
    async (values: Record<string, unknown>) => storedEvent(values),
  )
  mocks.findBySourceKey.mockResolvedValue(null)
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
