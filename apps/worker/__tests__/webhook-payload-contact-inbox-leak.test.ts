import { triggerEventTypes } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Webhook payload regression (§5.8, finding 5): contactInboxId reaches the
// webhook queue's shared eventData bag (same metadata BaseEventEmitter feeds
// both trigger and webhook queues), but the outbound webhook payload must
// NEVER surface it — it is an internal attribution detail, not a documented
// public field. Every builder in webhook-payload.builder.ts EXCEPT
// dateTimeBasedTrigger's selectively projects named fields, so seeding
// eventData with contactInboxId and asserting it never appears in the built
// payload is a true regression guard for those 16 event types.
//
// dateTimeBasedTrigger is a DOCUMENTED EXCEPTION, not covered by the same
// guarantee: its builder is `(basePayload, data) => ({ ...basePayload,
// ...data })` — a full spread — so IF eventData ever carried a
// contactInboxId it WOULD leak into the payload. This is safe today only
// because the sole real producer (datetime-webhook-evaluator.ts's
// enqueueWebhookEvaluation) builds eventData as `{ sourceId }` literal and
// never threads a contactInboxId (schema-precludes-attribution — Conversation
// has no inbox column). The two tests below document both halves of that
// contract: the real-world shape never leaks, and the spread would leak IF
// misused, which is the reason no producer is ever allowed to seed it.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  contactFindById: vi.fn(),
  listWithDefinitions: vi.fn(),
  findNameByIdForWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactCustomFieldService: { listWithDefinitions: mocks.listWithDefinitions },
  contactService: { findById: mocks.contactFindById },
  tagService: {
    findNameByIdForWorkspace: (...args: unknown[]) =>
      mocks.findNameByIdForWorkspace(...args),
  },
}))

const { buildWebhookPayload } = await import(
  "../src/webhook/services/webhook-payload.builder"
)

const LEAK_SENTINEL = "ci-should-never-leak"
const timestamp = new Date("2026-08-27T00:00:00.000Z")

// Minimal, per-event-type eventData that satisfies each builder's real field
// reads, WITH a contactInboxId injected — exactly what the shared metadata
// bag looks like once a producer threads one (§3.1/§3.5/§3.6).
const EVENT_DATA_BY_TYPE: Record<string, Record<string, unknown>> = {
  [triggerEventTypes.enum.tagApplied]: { tagId: "tag-1" },
  [triggerEventTypes.enum.tagRemoved]: { tagId: "tag-1" },
  [triggerEventTypes.enum.customFieldValueChanged]: {
    customFieldName: "Plan",
    oldValue: "free",
    newValue: "pro",
  },
  [triggerEventTypes.enum.contactInfoUpdated]: {
    infoType: "email",
    oldValue: "old@example.com",
    newValue: "new@example.com",
  },
  [triggerEventTypes.enum.conversationTransferredToHuman]: {
    conversationId: "conv-1",
    transferredBy: "user-1",
  },
  [triggerEventTypes.enum.conversationTransferredToBot]: {
    conversationId: "conv-1",
    transferredBy: "user-1",
  },
  [triggerEventTypes.enum.newContact]: {
    name: "Ada",
    phone: "+15551234567",
    email: "ada@example.com",
  },
  [triggerEventTypes.enum.contactUnsubscribedFormBroadcast]: {},
  [triggerEventTypes.enum.archived]: {
    conversationId: "conv-1",
    archivedBy: "user-1",
  },
  [triggerEventTypes.enum.followUp]: {
    conversationId: "conv-1",
    markedBy: "user-1",
  },
  [triggerEventTypes.enum.conversationAssigned]: {
    conversationId: "conv-1",
    assignedTo: "user-1",
    assignedBy: "user-2",
  },
  [triggerEventTypes.enum.conversationUnassigned]: {
    conversationId: "conv-1",
    unassignedBy: "user-1",
  },
  [triggerEventTypes.enum.subscribedToSequence]: {
    sequenceId: "seq-1",
    sequenceName: "Welcome",
  },
  [triggerEventTypes.enum.unsubscribedFromSequence]: {
    sequenceId: "seq-1",
    sequenceName: "Welcome",
  },
  [triggerEventTypes.enum.contactReferredANewContact]: {
    refName: "summer",
    reflinkId: "reflink-1",
  },
  [triggerEventTypes.enum.contactReferredExistingContact]: {
    refName: "summer",
    reflinkId: "reflink-1",
  },
  [triggerEventTypes.enum.contactBlockedBot]: { channel: "telegram" },
  [triggerEventTypes.enum.contactUnblockedBot]: { channel: "telegram" },
  [triggerEventTypes.enum.channelOrderCreated]: {
    channel: "messenger",
    inboxId: "inbox-1",
    conversationId: "conv-1",
    messageId: "msg-1",
    title: "sp1 description",
    amountText: "$124.00",
  },
  [triggerEventTypes.enum.newOrder]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderAccepted]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderShipped]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderConcluded]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderCancelled]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderPaid]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.orderRefunded]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.productOrdered]: {
    orderId: "o-1",
    orderNumber: 7,
    status: "pending",
    source: "webshop",
    total: 30,
    currency: "USD",
    discountCode: null,
    channel: "webchat",
    conversationId: "conv-1",
    products: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: ["cat-1"],
        quantity: 3,
        lineTotal: 30,
      },
    ],
  },
  [triggerEventTypes.enum.productAddedToCart]: {
    channel: "webshop",
    product: {
      productId: "p-1",
      variantId: null,
      name: "Shirt",
      categoryIds: [],
    },
    quantity: 1,
    change: 1,
  },
  [triggerEventTypes.enum.productRemovedFromCart]: {
    channel: "webshop",
    product: {
      productId: "p-1",
      variantId: null,
      name: "Shirt",
      categoryIds: [],
    },
    quantity: 1,
    change: 1,
  },
  [triggerEventTypes.enum.categoryAddedToCart]: {
    channel: "webshop",
    product: {
      productId: "p-1",
      variantId: null,
      name: "Shirt",
      categoryIds: [],
    },
    quantity: 1,
    change: 1,
  },
  [triggerEventTypes.enum.cartAbandoned]: {
    channel: "webchat",
    conversationId: "conv-1",
    itemCount: 2,
    total: 20,
    currency: "USD",
    items: [
      {
        productId: "p-1",
        variantId: null,
        name: "Shirt",
        categoryIds: [],
        quantity: 2,
      },
    ],
  },
}

// Every MatchableEventType EXCEPT dateTimeBasedTrigger (documented exception
// above) with a selectively-projecting builder.
const SELECTIVELY_PROJECTED_EVENT_TYPES = Object.keys(EVENT_DATA_BY_TYPE)

describe("buildWebhookPayload — contactInboxId never leaks (selectively-projecting builders)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findNameByIdForWorkspace.mockResolvedValue("VIP")
    mocks.contactFindById.mockResolvedValue({
      id: "contact-1",
      fullName: "Ada Lovelace",
      firstName: "Ada",
      lastName: "Lovelace",
      phoneNumber: "+15551234567",
      email: "ada@example.com",
    })
    mocks.listWithDefinitions.mockResolvedValue([])
  })

  test.each(
    SELECTIVELY_PROJECTED_EVENT_TYPES,
  )("%s: contactInboxId seeded in eventData never appears in the built payload", async (eventType) => {
    const payload = await buildWebhookPayload({
      eventType: eventType as never,
      contactId: "contact-1",
      workspaceId: "workspace-1",
      timestamp,
      eventData: {
        ...EVENT_DATA_BY_TYPE[eventType],
        contactInboxId: LEAK_SENTINEL,
      },
    } as never)

    expect(payload).not.toHaveProperty("contactInboxId")
    expect(JSON.stringify(payload)).not.toContain(LEAK_SENTINEL)
  })
})

describe("buildWebhookPayload — channel_order_created", () => {
  const build = (eventData: Record<string, unknown>) =>
    buildWebhookPayload({
      eventType: triggerEventTypes.enum.channelOrderCreated,
      contactId: "contact-1",
      workspaceId: "workspace-1",
      timestamp,
      eventData,
    } as never)
  const metadata = {
    channel: "messenger",
    inboxId: "inbox-1",
    conversationId: "conv-1",
    messageId: "msg-1",
    amountText: "₫111",
  }

  test("carries the channel, page, conversation, message, title and amount", async () => {
    const payload = await build({ ...metadata, title: "sp1 description" })

    expect(payload).toMatchObject({
      event: "channel_order_created",
      contact_id: "contact-1",
      channel: "messenger",
      inbox_id: "inbox-1",
      conversation_id: "conv-1",
      message_id: "msg-1",
      title: "sp1 description",
      amount_text: "₫111",
    })
  })

  test("reports a missing title as null, like the other optional values", async () => {
    const payload = await build(metadata)

    expect(payload).toHaveProperty("title", null)
  })
})

describe("buildWebhookPayload — dateTimeBasedTrigger (documented spread exception)", () => {
  test("real-world eventData shape (sourceId only) never contains contactInboxId — matches datetime-webhook-evaluator.ts's literal", async () => {
    const payload = await buildWebhookPayload({
      eventType: triggerEventTypes.enum.dateTimeBasedTrigger,
      contactId: "contact-1",
      workspaceId: "workspace-1",
      timestamp,
      eventData: { sourceId: "custom-field-1" },
    } as never)

    expect(payload).not.toHaveProperty("contactInboxId")
  })

  test("documents that the ...data spread WOULD leak an artificially-seeded contactInboxId — this is exactly why no producer is ever allowed to thread one for this event type", async () => {
    const payload = await buildWebhookPayload({
      eventType: triggerEventTypes.enum.dateTimeBasedTrigger,
      contactId: "contact-1",
      workspaceId: "workspace-1",
      timestamp,
      eventData: { sourceId: "custom-field-1", contactInboxId: LEAK_SENTINEL },
    } as never)

    expect(payload).toHaveProperty("contactInboxId", LEAK_SENTINEL)
  })
})
