import { createHmac } from "node:crypto"
import { triggerEventTypes } from "@chatbotx.io/database/partials"
import type { MatchableEventType } from "@chatbotx.io/events"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { WebhookWithConditions } from "../src/webhook/types"

const {
  checkSsrfSafety,
  loadForDelivery,
  pinnedPost,
  contactFindById,
  listCustomFields,
  findNameByIdForWorkspace,
} = vi.hoisted(() => ({
  checkSsrfSafety: vi.fn(),
  loadForDelivery: vi.fn(),
  pinnedPost: vi.fn(),
  contactFindById: vi.fn(),
  listCustomFields: vi.fn(),
  findNameByIdForWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business/net/ssrf-guard", () => ({ checkSsrfSafety }))
vi.mock("@chatbotx.io/business/net/pinned-fetch", async (original) => ({
  ...(await original<object>()),
  pinnedPost,
}))
vi.mock("@chatbotx.io/business/webhook/signing-secret", async (original) => ({
  ...(await original<object>()),
  webhookSigningSecretService: { loadForDelivery },
}))
vi.mock("@chatbotx.io/business", () => ({
  contactCustomFieldService: { listWithDefinitions: listCustomFields },
  contactService: { findById: contactFindById },
  tagService: { findNameByIdForWorkspace },
}))

const loggerWarn = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: loggerWarn,
  },
}))

const { WebhookExecutor } = await import(
  "../src/webhook/services/webhook-executor.service"
)
const { buildWebhookPayload } = await import(
  "../src/webhook/services/webhook-payload.builder"
)

const timestamp = new Date("2026-07-11T10:00:00.000Z")
const webhook = {
  id: "webhook-1",
  workspaceId: "workspace-1",
  url: "https://example.com/webhook",
} as WebhookWithConditions

// Tag ids are globally unique, so an id-only lookup resolves a row from any
// workspace. This mock mimics the real repository's SQL semantics — a lookup
// scoped to a `workspaceId` that doesn't own the row resolves to nothing —
// instead of hiding the difference.
const tagRows = [
  { id: "tag-1", workspaceId: "workspace-1", name: "VIP" },
  {
    id: "tag-foreign",
    workspaceId: "workspace-2",
    name: "Other workspace tag",
  },
]

type PayloadCase = {
  eventType: MatchableEventType
  metadata: Record<string, unknown>
  expectedPayload: Record<string, unknown>
}

const basePayload = (event: string) => ({
  event,
  contact_id: "contact-1",
  timestamp: timestamp.toISOString(),
})

const payloadCases = [
  {
    eventType: triggerEventTypes.enum.tagApplied,
    metadata: { tagId: "tag-1" },
    expectedPayload: { ...basePayload("tag_applied"), tag: "VIP" },
  },
  {
    eventType: triggerEventTypes.enum.tagRemoved,
    metadata: { tagId: "tag-1" },
    expectedPayload: { ...basePayload("tag_removed"), tag: "VIP" },
  },
  {
    eventType: triggerEventTypes.enum.customFieldValueChanged,
    metadata: {
      customFieldName: "Plan",
      oldValue: "Free",
      newValue: "Pro",
    },
    expectedPayload: {
      ...basePayload("custom_field_changed"),
      custom_field: {
        name: "Plan",
        old_value: "Free",
        new_value: "Pro",
      },
    },
  },
  {
    eventType: triggerEventTypes.enum.conversationTransferredToHuman,
    metadata: { conversationId: "conversation-1", transferredBy: "bot" },
    expectedPayload: {
      ...basePayload("conversation_transferred_to_human"),
      conversation_id: "conversation-1",
      transferred_by: "bot",
    },
  },
  {
    eventType: triggerEventTypes.enum.conversationTransferredToBot,
    metadata: { conversationId: "conversation-1" },
    expectedPayload: {
      ...basePayload("conversation_transferred_to_bot"),
      conversation_id: "conversation-1",
      transferred_by: "system",
    },
  },
  {
    // The contact row is committed before `emitContactCreated` fires, so the
    // stored record — not the event metadata — is the source of truth here.
    // `customFields` is never populated by any emitter; only the database read
    // can fill `custom_fields`.
    eventType: triggerEventTypes.enum.newContact,
    metadata: {
      name: "Ada",
      phone: "+15550000000",
      email: "stale@example.com",
    },
    expectedPayload: {
      ...basePayload("new_contact"),
      name: "Ada Lovelace",
      first_name: "Ada",
      last_name: "Lovelace",
      phone: "+15551234567",
      email: "ada@example.com",
      custom_fields: { plan: "Pro" },
    },
  },
  {
    eventType: triggerEventTypes.enum.contactUnsubscribedFormBroadcast,
    metadata: {},
    expectedPayload: basePayload("contact_unsubscribed"),
  },
  {
    eventType: triggerEventTypes.enum.contactBlockedBot,
    metadata: { channel: "telegram" },
    expectedPayload: {
      ...basePayload("contact_blocked_bot"),
      channel: "telegram",
    },
  },
  {
    eventType: triggerEventTypes.enum.contactUnblockedBot,
    metadata: { channel: "telegram" },
    expectedPayload: {
      ...basePayload("contact_unblocked_bot"),
      channel: "telegram",
    },
  },
  {
    eventType: triggerEventTypes.enum.archived,
    metadata: { conversationId: "conversation-1" },
    expectedPayload: {
      ...basePayload("conversation_archived"),
      conversation_id: "conversation-1",
      archived_by: "system",
    },
  },
  {
    eventType: triggerEventTypes.enum.followUp,
    metadata: { conversationId: "conversation-1", markedBy: "agent-1" },
    expectedPayload: {
      ...basePayload("marked_as_follow_up"),
      conversation_id: "conversation-1",
      marked_by: "agent-1",
    },
  },
  {
    eventType: triggerEventTypes.enum.conversationAssigned,
    metadata: {
      conversationId: "conversation-1",
      assignedTo: "agent-2",
      assignedBy: "agent-1",
    },
    expectedPayload: {
      ...basePayload("conversation_assigned"),
      conversation_id: "conversation-1",
      assigned_to: "agent-2",
      assigned_by: "agent-1",
    },
  },
  {
    eventType: triggerEventTypes.enum.conversationUnassigned,
    metadata: { conversationId: "conversation-1" },
    expectedPayload: {
      ...basePayload("conversation_unassigned"),
      conversation_id: "conversation-1",
      unassigned_by: "system",
    },
  },
  {
    eventType: triggerEventTypes.enum.subscribedToSequence,
    metadata: { sequenceId: "sequence-1", sequenceName: "Welcome" },
    expectedPayload: {
      ...basePayload("subscribed_to_sequence"),
      sequence_id: "sequence-1",
      sequence_name: "Welcome",
    },
  },
  {
    eventType: triggerEventTypes.enum.unsubscribedFromSequence,
    metadata: { sequenceId: "sequence-1", sequenceName: "Welcome" },
    expectedPayload: {
      ...basePayload("unsubscribed_from_sequence"),
      sequence_id: "sequence-1",
      sequence_name: "Welcome",
    },
  },
  {
    eventType: triggerEventTypes.enum.contactReferredANewContact,
    metadata: { refName: "Summer", reflinkId: "reflink-1" },
    expectedPayload: {
      ...basePayload("contact_referred_a_new_contact"),
      ref_name: "Summer",
      reflink_id: "reflink-1",
    },
  },
  {
    eventType: triggerEventTypes.enum.contactReferredExistingContact,
    metadata: { refName: "Summer", reflinkId: "reflink-1" },
    expectedPayload: {
      ...basePayload("contact_referred_existing_contact"),
      ref_name: "Summer",
      reflink_id: "reflink-1",
    },
  },
  {
    eventType: triggerEventTypes.enum.dateTimeBasedTrigger,
    metadata: { sourceId: "custom-field-1" },
    expectedPayload: {
      ...basePayload("datetime_based_trigger"),
      sourceId: "custom-field-1",
    },
  },
  {
    eventType: triggerEventTypes.enum.shoppingCartSent,
    metadata: {
      channel: "whatsapp",
      conversationId: "conversation-1",
      messageId: "message-1",
      catalogId: "catalog-1",
      note: "after 5pm",
      contactInboxId: "contact-inbox-internal",
      products: [
        {
          catalogReference: {
            source: "metaCatalog",
            catalogId: "catalog-1",
            retailerId: "sku-1",
          },
          product: {
            productId: "product-1",
            name: "Shoe",
            imageUrl: null,
            price: 10,
            currency: "USD",
          },
          quantity: 2,
          itemPrice: 10,
          currency: "USD",
        },
        {
          catalogReference: {
            source: "metaCatalog",
            catalogId: "catalog-1",
            retailerId: "sku-unknown",
          },
          product: null,
          quantity: 1,
          itemPrice: 3,
          currency: "USD",
        },
      ],
    },
    expectedPayload: {
      ...basePayload("shopping_cart_sent"),
      channel: "whatsapp",
      conversation_id: "conversation-1",
      message_id: "message-1",
      catalog_id: "catalog-1",
      note: "after 5pm",
      products: [
        {
          product_id: "product-1",
          retailer_id: "sku-1",
          name: "Shoe",
          quantity: 2,
          item_price: 10,
          currency: "USD",
        },
        {
          product_id: null,
          retailer_id: "sku-unknown",
          name: null,
          quantity: 1,
          item_price: 3,
          currency: "USD",
        },
      ],
    },
  },
  {
    eventType: triggerEventTypes.enum.userAskedAboutProduct,
    metadata: {
      channel: "whatsapp",
      conversationId: "conversation-1",
      messageId: "message-1",
      catalogId: "catalog-1",
      contactInboxId: "contact-inbox-internal",
      product: {
        catalogReference: {
          source: "metaCatalog",
          catalogId: "catalog-1",
          retailerId: "sku-unknown",
        },
        product: null,
      },
    },
    expectedPayload: {
      ...basePayload("user_asked_about_product"),
      channel: "whatsapp",
      conversation_id: "conversation-1",
      message_id: "message-1",
      catalog_id: "catalog-1",
      product: { product_id: null, retailer_id: "sku-unknown", name: null },
    },
  },
] satisfies PayloadCase[]

const SECRET = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`

const sentRequest = () =>
  pinnedPost.mock.calls[0][0] as {
    addresses: string[]
    body: string
    headers: Record<string, string>
    url: string
  }

describe("WebhookExecutor payloads", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    checkSsrfSafety.mockResolvedValue({
      unsafe: false,
      resolvedIps: ["93.184.216.34"],
    })
    loadForDelivery.mockResolvedValue({ secrets: [SECRET] })
    pinnedPost.mockResolvedValue({
      status: 200,
      retryAfterSeconds: null,
      location: null,
    })
    findNameByIdForWorkspace.mockResolvedValue("VIP")
    contactFindById.mockResolvedValue({
      id: "contact-1",
      fullName: "Ada Lovelace",
      firstName: "Ada",
      lastName: "Lovelace",
      phoneNumber: "+15551234567",
      email: "ada@example.com",
    })
    listCustomFields.mockResolvedValue([{ name: "plan", value: "Pro" }])
  })

  test.each(payloadCases)("sends the current payload for $eventType", async ({
    eventType,
    metadata,
    expectedPayload,
  }) => {
    const executor = new WebhookExecutor()

    const payload = await buildWebhookPayload({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      eventType,
      eventData: metadata,
      timestamp,
    })
    await executor.execute({ webhook, payload })

    expect(JSON.parse(sentRequest().body)).toEqual(expectedPayload)
  })

  // The tag id arrives as event metadata, so it must never be trusted to belong
  // to the workspace the webhook is registered under. An id-only lookup would
  // put another tenant's tag name in this workspace's outbound payload.
  test("does not leak a tag that belongs to another workspace", async () => {
    findNameByIdForWorkspace.mockImplementation(
      (query: { workspaceId: string; id: string }) => {
        const row = tagRows.find(
          (candidate) =>
            candidate.id === query.id &&
            candidate.workspaceId === query.workspaceId,
        )
        return Promise.resolve(row?.name ?? null)
      },
    )

    const payload = await buildWebhookPayload({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      eventType: triggerEventTypes.enum.tagApplied,
      eventData: { tagId: "tag-foreign" },
      timestamp,
    })

    // Asserted on the raw payload, so `timestamp` is still a Date here — the
    // other cases assert the serialized request body instead.
    expect(payload).toEqual({
      event: "tag_applied",
      contact_id: "contact-1",
      timestamp,
      tag: "",
    })
  })

  // A contact deleted between the event and the delivery attempt must still
  // produce a well-formed payload: the subscriber's parser would break on
  // missing keys, so every field falls back to the metadata or to null.
  test("falls back to event metadata when the contact no longer exists", async () => {
    contactFindById.mockResolvedValue(undefined)
    const executor = new WebhookExecutor()

    const payload = await buildWebhookPayload({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      eventType: triggerEventTypes.enum.newContact,
      eventData: { name: "Ada", phone: "+15550000000" },
      timestamp,
    })
    await executor.execute({ webhook, payload })

    expect(JSON.parse(sentRequest().body)).toEqual({
      ...basePayload("new_contact"),
      name: "Ada",
      first_name: null,
      last_name: null,
      phone: "+15550000000",
      email: null,
      custom_fields: {},
    })
    expect(listCustomFields).not.toHaveBeenCalled()
  })
})

describe("WebhookExecutor transport", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    checkSsrfSafety.mockResolvedValue({
      unsafe: false,
      resolvedIps: ["93.184.216.34"],
    })
    loadForDelivery.mockResolvedValue({ secrets: [SECRET] })
    pinnedPost.mockResolvedValue({
      status: 200,
      retryAfterSeconds: null,
      location: null,
    })
  })

  const payload = { event: "new_contact" }

  test("signs the body it sends and uses the neutral User-Agent", async () => {
    await new WebhookExecutor().execute({ webhook, payload })

    const request = sentRequest()
    const { headers } = request
    expect(headers["user-agent"]).toBe("Webhook/1.0")
    const signed = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${request.body}`
    const expected = createHmac(
      "sha256",
      Buffer.from(SECRET.slice(6), "base64"),
    )
      .update(signed)
      .digest("base64")
    expect(headers["webhook-signature"]).toBe(`v1,${expected}`)
  })

  test("connects to the validated address, not a second lookup", async () => {
    await new WebhookExecutor().execute({ webhook, payload })

    expect(sentRequest().addresses).toEqual(["93.184.216.34"])
  })

  test("a non-2xx answer is the end: no retry", async () => {
    pinnedPost.mockResolvedValue({
      status: 500,
      retryAfterSeconds: null,
      location: null,
    })

    await new WebhookExecutor().execute({ webhook, payload })

    expect(pinnedPost).toHaveBeenCalledTimes(1)
  })

  test("loads the signing secret once per execute, not per retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    pinnedPost
      .mockRejectedValueOnce(
        Object.assign(new Error("fetch failed"), {
          cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
        }),
      )
      .mockResolvedValueOnce({
        status: 200,
        retryAfterSeconds: null,
        location: null,
      })

    const done = new WebhookExecutor().execute({ webhook, payload })
    await vi.waitFor(() => expect(pinnedPost).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(2000)
    await done
    vi.useRealTimers()

    expect(pinnedPost).toHaveBeenCalledTimes(2)
    expect(loadForDelivery).toHaveBeenCalledTimes(1)
  })

  test("a disabled webhook is not delivered", async () => {
    loadForDelivery.mockResolvedValue({
      secrets: [SECRET],
      disabledAt: new Date(),
    })

    await new WebhookExecutor().execute({ webhook, payload })

    expect(pinnedPost).not.toHaveBeenCalled()
  })

  test("a redirect is not followed and only the target origin is logged", async () => {
    pinnedPost.mockResolvedValue({
      status: 301,
      retryAfterSeconds: null,
      location: "https://user:pw@elsewhere.test/hook?token=secret",
    })

    await new WebhookExecutor().execute({ webhook, payload })

    expect(pinnedPost).toHaveBeenCalledTimes(1)
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ redirectOrigin: "https://elsewhere.test" }),
      expect.any(String),
    )
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain("secret")
  })

  test("a private address is never contacted", async () => {
    checkSsrfSafety.mockResolvedValue({ unsafe: true })

    await new WebhookExecutor().execute({ webhook, payload })

    expect(pinnedPost).not.toHaveBeenCalled()
  })

  test("a refused connection is retried with the same webhook-id", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    pinnedPost
      .mockRejectedValueOnce(
        Object.assign(new Error("fetch failed"), {
          cause: { code: "ECONNREFUSED" },
        }),
      )
      .mockResolvedValueOnce({
        status: 200,
        retryAfterSeconds: null,
        location: null,
      })

    const done = new WebhookExecutor().execute({ webhook, payload })
    await vi.waitFor(() => expect(pinnedPost).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(2000)
    await done
    vi.useRealTimers()

    expect(pinnedPost).toHaveBeenCalledTimes(2)
    const ids = pinnedPost.mock.calls.map(
      ([request]) => request.headers["webhook-id"],
    )
    expect(ids[0]).toBe(ids[1])
  })
})
