// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  description: string
  tags: string[]
  successStatus?: number
  spec?: unknown
}

type ParseResult = { success: boolean; data?: Record<string, unknown> }

type HandlerArgs = {
  context: Record<string, unknown>
  input: Record<string, unknown>
}

type Handler = (args: HandlerArgs) => Promise<unknown>

type CapturedProcedure = {
  route: RouteConfig
  input?: { safeParse: (value: unknown) => ParseResult }
  output?: { safeParse: (value: unknown) => ParseResult }
  errors?: Record<string, { status: number; message: string }>
  handler?: Handler
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn((schema: CapturedProcedure["input"]) => {
        record.input = schema
        return chain
      }),
      output: vi.fn((schema: CapturedProcedure["output"]) => {
        record.output = schema
        return chain
      }),
      errors: vi.fn((errors: CapturedProcedure["errors"]) => {
        record.errors = errors
        return chain
      }),
      handler: vi.fn((fn: Handler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const contactIdFor = vi.fn()
const resolveSenderForCaller = vi.fn()
vi.mock("@/lib/public-api/member-scope", () => ({
  contactIdFor,
  resolveSenderForCaller,
}))

const findByContactWithInboxes = vi.fn()
const resolveContactInboxForConversation = vi.fn()
const resolveContactInboxForSend = vi.fn()
const sendManualEvent = vi.fn()
const sendManualTestEvent = vi.fn()
const previewManualEvent = vi.fn()
const getManualEvent = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findByContactWithInboxes,
    resolveContactInboxForConversation,
    resolveContactInboxForSend,
  },
  sendManualEvent,
  sendManualTestEvent,
  previewManualEvent,
  getManualEvent,
  metaCapiSupportStates: [
    "supported",
    "unsupportedChannel",
    "unsupportedLogin",
  ],
  metaCapiFailureReasons: [
    "notConnected",
    "noClickId",
    "outcomeUnknown",
    "expired",
    "deliveryFailed",
  ],
}))

await import("@/features/meta-conversions/api/public")
const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

// Mirrors `metaCapiManualErrors` in packages/business (the codes the business
// layer throws); `packages/business/__tests__` pins the same table there.
const manualErrors = [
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
] as const
const { possibleErrorsOnSendingMetaCapiEvent } = await import(
  "@/lib/orpc/orpc-error-helper"
)

const find = (path: string) => {
  const procedure = capturedProcedures.find((p) => p.route.path === path)
  if (!procedure) {
    throw new Error(`procedure ${path} not captured`)
  }
  return procedure
}

const create = () => find("/v1/contacts/{identifier}/meta-capi-events")
const get = () => find("/v1/meta-capi-events/{id}")

const HEADER_KEY_PATTERN = /^header:[0-9a-f]{64}$/

const createdAt = new Date("2026-11-29T08:00:00.000Z")
const stored = {
  id: "77",
  eventName: "Purchase",
  status: "sent",
  failureReason: null,
  orderId: null,
  createdAt,
  sentAt: createdAt,
}

const validBody = {
  identifier: "id:5",
  eventName: "Purchase",
  value: "19.99",
}

beforeEach(() => {
  vi.clearAllMocks()
  contactIdFor.mockResolvedValue("5")
  resolveSenderForCaller.mockReturnValue(undefined)
  findByContactWithInboxes.mockResolvedValue({ id: "900", contactId: "5" })
  resolveContactInboxForConversation.mockResolvedValue({
    id: "31",
    inboxId: "3",
    contactId: "5",
    referral: null,
  })
  sendManualEvent.mockResolvedValue({ ...stored, duplicate: false })
})

describe("route registration", () => {
  test("both operations are under the ads scope and not in the MCP default set", () => {
    const visibility = (procedure: CapturedProcedure) =>
      typeof procedure.route.spec === "function"
        ? (
            procedure.route.spec as (op: object) => {
              "x-mcp"?: { visibility?: string }
            }
          )({})["x-mcp"]?.visibility
        : undefined

    expect(scopeArgAtImport).toBe("ads")
    expect(create().route).toMatchObject({ method: "POST", successStatus: 201 })
    expect(get().route.method).toBe("GET")
    expect(visibility(create())).not.toBe("default")
    expect(visibility(get())).not.toBe("default")
  })

  test("declares exactly the manual-event codes the business layer throws, with the same statuses", () => {
    const declared = possibleErrorsOnSendingMetaCapiEvent as Record<
      string,
      { status: number; message: string }
    >
    for (const { code, status } of manualErrors) {
      expect(declared[code]?.status).toBe(status)
    }
    expect(create().errors).toBe(possibleErrorsOnSendingMetaCapiEvent)
  })
})

describe("create input", () => {
  const parse = (body: Record<string, unknown>) =>
    create().input?.safeParse(body)

  test("accepts the value as a string or as a number", () => {
    expect(parse(validBody)?.success).toBe(true)
    expect(parse({ ...validBody, value: 19.99 })?.success).toBe(true)
  })

  test("passes the orderId through untouched so the business layer decides (blank or over-long is its 422, not an input 400)", () => {
    expect(parse({ ...validBody, orderId: "ORD-1" })?.data).toMatchObject({
      orderId: "ORD-1",
    })
    expect(parse(validBody)?.data).not.toHaveProperty("orderId")
    expect(parse({ ...validBody, orderId: "  " })?.success).toBe(true)
    expect(parse({ ...validBody, orderId: "x".repeat(201) })?.success).toBe(
      true,
    )
  })

  test("rejects an event that cannot be sent by hand", () => {
    expect(parse({ ...validBody, eventName: "AddToCart" })?.success).toBe(false)
  })

  test("trims the idempotency key and rejects an empty or over-long one", () => {
    expect(
      parse({ ...validBody, idempotencyKey: "  k1  " })?.data,
    ).toMatchObject({ idempotencyKey: "k1" })
    expect(parse({ ...validBody, idempotencyKey: "   " })?.success).toBe(false)
    expect(parse({ ...validBody, idempotencyKey: "" })?.success).toBe(false)
    expect(
      parse({ ...validBody, idempotencyKey: "x".repeat(256) })?.success,
    ).toBe(false)
    expect(
      parse({ ...validBody, idempotencyKey: "x".repeat(255) })?.success,
    ).toBe(true)
  })

  test("needs a prefixed contact identifier", () => {
    expect(parse({ eventName: "Purchase" })?.success).toBe(false)
  })
})

describe("POST /v1/contacts/{identifier}/meta-capi-events", () => {
  test("resolves the contact with its member scope, then the inbox the way contacts.sendMessage does", async () => {
    await create().handler?.({
      context: {
        headers: new Headers(),
        workspace: { id: "ws-1", targetCountry: "VN" },
      },
      input: { ...validBody, inboxId: "3" },
    })

    expect(contactIdFor).toHaveBeenCalledWith(
      expect.objectContaining({ workspace: expect.anything() }),
      "id:5",
    )
    expect(findByContactWithInboxes).toHaveBeenCalledWith({
      contactId: "5",
      workspaceId: "ws-1",
      includeReviews: true,
    })
    expect(resolveContactInboxForConversation).toHaveBeenCalledWith({
      conversation: { id: "900", contactId: "5" },
      workspaceId: "ws-1",
      inboxId: "3",
    })
  })

  test("never uses the resolver that opens an email thread, and a contact without a conversation is a 404", async () => {
    await create().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: validBody,
    })
    expect(resolveContactInboxForSend).not.toHaveBeenCalled()

    findByContactWithInboxes.mockResolvedValue(undefined)
    await expect(
      create().handler?.({
        context: { headers: new Headers(), workspace: { id: "ws-1" } },
        input: validBody,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("without an inboxId the inbox defaults through the same resolver", async () => {
    await create().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: validBody,
    })

    expect(resolveContactInboxForConversation).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: undefined }),
    )
  })

  test("passes the resolved conversation and inbox to the business call; a workspace token has no author", async () => {
    const workspace = { id: "ws-1", targetCountry: "VN" }
    await create().handler?.({
      context: { headers: new Headers(), workspace },
      input: {
        ...validBody,
        currency: "usd",
        orderId: "ORD-1",
        idempotencyKey: "k1",
      },
    })

    expect(sendManualEvent).toHaveBeenCalledWith({
      workspace,
      contactInbox: expect.objectContaining({ id: "31" }),
      eventName: "Purchase",
      value: "19.99",
      currency: "usd",
      orderId: "ORD-1",
      email: undefined,
      phone: undefined,
      idempotencyKey: "k1",
      createdById: undefined,
      conversationId: "900",
    })
  })

  test("the time the caller names reaches the business call as a Date", async () => {
    await create().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: { ...validBody, occurredAt: new Date("2026-11-28T10:00:00.000Z") },
    })

    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        occurredAt: new Date("2026-11-28T10:00:00.000Z"),
      }),
    )
  })

  test("the time is read from an ISO string, and an unreadable one is an input error", () => {
    expect(
      create().input?.safeParse({
        ...validBody,
        occurredAt: "2026-11-28T10:00:00.000Z",
      })?.data?.occurredAt,
    ).toEqual(new Date("2026-11-28T10:00:00.000Z"))
    expect(
      create().input?.safeParse({ ...validBody, occurredAt: "yesterday" })
        ?.success,
    ).toBe(false)
  })

  describe("testEventCode", () => {
    const testBody = { ...validBody, testEventCode: "TEST12345" }
    const send = (input: Record<string, unknown>) =>
      create().handler?.({
        context: { headers: new Headers(), workspace: { id: "ws-1" } },
        input,
      })

    test("sends this same event to Test Events only: nothing is stored, no key applies", async () => {
      const result = await send({ ...testBody, idempotencyKey: "k-1" })

      expect(sendManualTestEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          eventName: "Purchase",
          value: "19.99",
          testEventCode: "TEST12345",
          contactInbox: expect.objectContaining({ id: "31" }),
        }),
      )
      expect(sendManualEvent).not.toHaveBeenCalled()
      expect(result).toEqual({
        dryRun: true,
        ready: true,
        issues: [],
        testSent: true,
      })
    })

    test("a dry run wins: it checks and sends nothing, test code or not", async () => {
      previewManualEvent.mockResolvedValue({ ready: true, issues: [] })

      await send({ ...testBody, dryRun: true })

      expect(sendManualTestEvent).not.toHaveBeenCalled()
      expect(sendManualEvent).not.toHaveBeenCalled()
    })

    test("a code Events Manager would not show is an input error", () => {
      expect(
        create().input?.safeParse({
          ...validBody,
          testEventCode: "not a code!",
        })?.success,
      ).toBe(false)
    })

    test("the answer is the check shape with testSent, which the response schema accepts", () => {
      const answer = { dryRun: true, ready: true, issues: [], testSent: true }

      expect(create().output?.safeParse(answer)?.data).toEqual(answer)
    })
  })

  describe("Idempotency-Key header", () => {
    const send = (
      context: Record<string, unknown>,
      input: Record<string, unknown> = validBody,
    ) =>
      create().handler?.({
        context: { workspace: { id: "ws-1" }, ...context },
        input,
      })
    const sentKey = (call = 0) =>
      sendManualEvent.mock.calls[call]?.[0]?.idempotencyKey as
        | string
        | undefined

    test("a header alone becomes a durable event key; a replay reaches the same source key", async () => {
      const headers = new Headers({ "Idempotency-Key": "retry-1" })
      await send({ headers, apiCredentialId: "api-token:7" })
      await send({ headers, apiCredentialId: "api-token:7" })

      expect(sentKey(0)).toMatch(HEADER_KEY_PATTERN)
      expect(sentKey(1)).toBe(sentKey(0))
    })

    test("the body key wins over the header", async () => {
      await send(
        {
          headers: new Headers({ "Idempotency-Key": "retry-1" }),
          apiCredentialId: "api-token:7",
        },
        { ...validBody, idempotencyKey: "body-key" },
      )

      expect(sentKey()).toBe("body-key")
    })

    test("two tokens sending the same header value do not share an event key", async () => {
      const headers = new Headers({ "Idempotency-Key": "retry-1" })
      await send({ headers, apiCredentialId: "api-token:7" })
      await send({ headers, apiCredentialId: "api-token:8" })

      expect(sentKey(0)).not.toBe(sentKey(1))
    })

    test("a header value is trimmed, and a blank one or a missing credential adds no key", async () => {
      await send({
        headers: new Headers({ "Idempotency-Key": " retry-1 " }),
        apiCredentialId: "api-token:7",
      })
      await send({
        headers: new Headers({ "Idempotency-Key": "retry-1" }),
        apiCredentialId: "api-token:7",
      })
      await send({
        headers: new Headers({ "Idempotency-Key": "   " }),
        apiCredentialId: "api-token:7",
      })
      await send({
        headers: new Headers({ "Idempotency-Key": "retry-1" }),
      })

      expect(sentKey(0)).toBe(sentKey(1))
      expect(sentKey(2)).toBeUndefined()
      expect(sentKey(3)).toBeUndefined()
    })

    test("without a header or body key every call sends a new event", async () => {
      await send({ headers: new Headers(), apiCredentialId: "api-token:7" })

      expect(sentKey()).toBeUndefined()
    })
  })

  test("a member caller is recorded as the author", async () => {
    resolveSenderForCaller.mockReturnValue({ id: "user-9" })

    await create().handler?.({
      context: {
        headers: new Headers(),
        workspace: { id: "ws-1" },
        member: { permissions: {} },
      },
      input: validBody,
    })

    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({ createdById: "user-9" }),
    )
  })

  test("forwards a numeric value untouched, and the lead identifiers", async () => {
    await create().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: {
        identifier: "id:5",
        eventName: "LeadSubmitted",
        value: 12.5,
        email: "a@b.co",
        phone: "0901234567",
      },
    })

    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        value: 12.5,
        email: "a@b.co",
        phone: "0901234567",
      }),
    )
  })

  test("an out-of-scope contact stops before any inbox lookup or send", async () => {
    contactIdFor.mockRejectedValue(
      Object.assign(new Error("Contact not found"), { code: "notFound" }),
    )

    await expect(
      create().handler?.({
        context: {
          headers: new Headers(),
          workspace: { id: "ws-1" },
          member: { permissions: {} },
        },
        input: validBody,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(resolveContactInboxForSend).not.toHaveBeenCalled()
    expect(sendManualEvent).not.toHaveBeenCalled()
  })

  test.each(
    manualErrors,
  )("the business error $code surfaces unchanged so it maps to its declared $status", async ({
    code,
    status,
  }) => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    sendManualEvent.mockRejectedValue(
      new ChatbotXException("refused", code, status),
    )

    await expect(
      create().handler?.({
        context: { headers: new Headers(), workspace: { id: "ws-1" } },
        input: validBody,
      }),
    ).rejects.toMatchObject({ code, httpStatusCode: status })
    expect(
      (possibleErrorsOnSendingMetaCapiEvent as Record<string, unknown>)[code],
    ).toBeDefined()
  })

  test("the response shape carries no user data, raw error or author", () => {
    const output = create().output
    const parsed = output?.safeParse({
      ...stored,
      dryRun: false,
      duplicate: false,
      userData: { em: ["x"] },
      capiError: "Graph said no",
      createdById: "user-9",
    })

    expect(parsed?.success).toBe(true)
    expect(Object.keys(parsed?.data ?? {}).sort()).toEqual([
      "createdAt",
      "dryRun",
      "duplicate",
      "eventName",
      "failureReason",
      "id",
      "orderId",
      "sentAt",
      "status",
    ])
  })

  test("create returns the final delivery outcome of the synchronous send", async () => {
    sendManualEvent.mockResolvedValue({
      ...stored,
      status: "failed",
      failureReason: "outcomeUnknown",
      sentAt: null,
      duplicate: false,
    })

    const result = await create().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: validBody,
    })

    expect(result).toMatchObject({
      status: "failed",
      failureReason: "outcomeUnknown",
      sentAt: null,
    })
  })
})

describe("GET /v1/meta-capi-events/{id}", () => {
  const found = {
    event: { ...stored, sentAt: null },
    contactId: "5",
    conversationId: "900",
  }

  test("returns the status of a manual event of the token's workspace", async () => {
    getManualEvent.mockResolvedValue(found)

    const result = await get().handler?.({
      context: { headers: new Headers(), workspace: { id: "ws-1" } },
      input: { id: "77" },
    })

    expect(getManualEvent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "77",
    })
    expect(result).toEqual(found.event)
    expect(contactIdFor).not.toHaveBeenCalled()
  })

  test("a member is checked against the event's contact", async () => {
    getManualEvent.mockResolvedValue(found)

    await get().handler?.({
      context: {
        headers: new Headers(),
        workspace: { id: "ws-1" },
        member: { permissions: {} },
      },
      input: { id: "77" },
    })

    expect(contactIdFor).toHaveBeenCalledWith(
      expect.objectContaining({ member: expect.anything() }),
      "id:5",
    )
  })

  test("a member outside the contact scope gets the contact's 404", async () => {
    getManualEvent.mockResolvedValue(found)
    contactIdFor.mockRejectedValue(
      Object.assign(new Error("Contact not found"), { code: "notFound" }),
    )

    await expect(
      get().handler?.({
        context: {
          headers: new Headers(),
          workspace: { id: "ws-1" },
          member: { permissions: {} },
        },
        input: { id: "77" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("a member cannot read an event whose contact is gone", async () => {
    getManualEvent.mockResolvedValue({ ...found, contactId: null })

    await expect(
      get().handler?.({
        context: {
          headers: new Headers(),
          workspace: { id: "ws-1" },
          member: { permissions: {} },
        },
        input: { id: "77" },
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("the response shape carries sentAt and nothing sensitive", () => {
    const parsed = get().output?.safeParse({
      ...found.event,
      userData: { em: ["x"] },
      capiError: "Graph said no",
      createdById: "user-9",
    })

    expect(parsed?.success).toBe(true)
    expect(Object.keys(parsed?.data ?? {}).sort()).toEqual([
      "createdAt",
      "eventName",
      "failureReason",
      "id",
      "orderId",
      "sentAt",
      "status",
    ])
  })
})

describe("legacy contract of the contact send", () => {
  const response = {
    id: "77",
    eventName: "Purchase",
    status: "sent",
    failureReason: null,
    orderId: "o-1",
    duplicate: false,
    createdAt: new Date("2026-11-29T08:00:00.000Z"),
    sentAt: new Date("2026-11-29T08:00:01.000Z"),
  }

  test.each([
    "Purchase",
    "LeadSubmitted",
    "OrderCreated",
    "OrderShipped",
    "OrderDelivered",
    "OrderCanceled",
    "OrderReturned",
  ])("the legacy event name %s is still accepted on its own", (eventName) => {
    expect(
      create().input?.safeParse({ identifier: "id:5", eventName })?.success,
    ).toBe(true)
  })

  test("every legacy request field is still read and an unknown event name is still refused", () => {
    const parsed = create().input?.safeParse({
      ...validBody,
      inboxId: "4",
      currency: "USD",
      orderId: "o-1",
      email: "a@b.co",
      phone: "+84900000000",
      idempotencyKey: "k",
    })
    expect(Object.keys(parsed?.data ?? {}).sort()).toEqual(
      [
        "currency",
        "email",
        "eventName",
        "identifier",
        "idempotencyKey",
        "inboxId",
        "orderId",
        "phone",
        "value",
      ].sort(),
    )
    expect(
      create().input?.safeParse({ ...validBody, eventName: "purchase" })
        ?.success,
    ).toBe(false)
  })

  test("the sent outcome keeps every legacy response field and gains only the dryRun discriminator", () => {
    const parsed = create().output?.safeParse({ ...response, dryRun: false })
    expect(parsed?.success).toBe(true)
    expect(Object.keys(parsed?.data ?? {}).sort()).toEqual(
      [...Object.keys(response), "dryRun"].sort(),
    )
  })

  test("the two answers cannot be confused: the discriminator picks the shape", () => {
    expect(create().output?.safeParse(response)?.success).toBe(false)
    expect(
      create().output?.safeParse({ dryRun: false, ready: true, issues: [] })
        ?.success,
    ).toBe(false)
  })

  test("a dry run answers with the check, not an event", () => {
    const checked = { dryRun: true, ready: true, issues: [] }
    expect(create().output?.safeParse(checked)?.data).toEqual(checked)
  })
})
