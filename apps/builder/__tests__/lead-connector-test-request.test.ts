// @vitest-environment node

/**
 * The CRM test request through both of its entry points: the builder's server
 * action and `POST /v1/leadconnector/test-request`. Only the CRM call and the
 * database reads are replaced.
 */

import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

const mocks = vi.hoisted(() => ({
  runCrmCall: vi.fn(),
  getAll: vi.fn(),
  logProviderError: vi.fn(),
  memberPermissions: {} as Record<string, boolean>,
  scopes: null as string[] | null,
  /** The idempotency store, in memory. */
  stored: new Map<string, unknown>(),
  log: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/logger", async (importOriginal) => {
  const captured = { ...mocks.log, child: () => captured }
  return {
    ...(await importOriginal<typeof import("@chatbotx.io/logger")>()),
    logger: captured,
    getChildLogger: () => captured,
  }
})
vi.mock("@chatbotx.io/integration-leadconnector", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-leadconnector")
  >()),
  runCrmCall: mocks.runCrmCall,
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  casStore: {
    setIfAbsent: (key: string, value: unknown) => {
      if (mocks.stored.has(key)) {
        return Promise.resolve(false)
      }
      mocks.stored.set(key, value)
      return Promise.resolve(true)
    },
    getJson: (key: string) => Promise.resolve(mocks.stored.get(key) ?? null),
    compareAndSwap: (key: string, _expected: unknown, value: unknown) => {
      mocks.stored.set(key, value)
      return Promise.resolve(true)
    },
    compareAndDelete: (key: string) =>
      Promise.resolve(mocks.stored.delete(key)),
  },
}))
vi.mock("@chatbotx.io/database/client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/client")>()
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return {
    ...actual,
    db: proxy,
    findOrFail: async () => ({ id: "5" }),
    isDatabaseError: () => false,
  }
})
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business")>()),
  isWorkspaceScheduledForDeletion: () => false,
  logProviderError: mocks.logProviderError,
  resolveWorkspaceAccess: async ({ workspaceId }: { workspaceId: string }) => ({
    workspace: { id: workspaceId, ownerId: "9", tenantId: "1" },
    member: { userId: "5", permissions: mocks.memberPermissions },
    isSupportSession: false,
  }),
}))
vi.mock("@chatbotx.io/business/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business/audit")>()),
  getAuditActor: () => undefined,
  withAuditContext: (_actor: unknown, run: () => unknown) => run(),
}))
vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: async () => ({ workspaceMembers: [] }),
}))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: async () => "5" }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "127.0.0.1",
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: async () => undefined,
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: () => true,
  resolveRequestTenantId: async () => "1",
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  DENIAL_MESSAGES: { trialExpired: "expired", macLimitReached: "limit" },
  checkWorkspaceOwnerAccess: async () => null,
  workspaceAccessDenialException: vi.fn(),
  assertWorkspaceOwnerAccessForMethod: async () => undefined,
  isReadOnlyTokenAllowedMethod: (method: string) => method === "GET",
}))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))
vi.mock("@/lib/log", () => ({ logger: mocks.log }))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl")
  const en = (await import("../messages/en.json")).default
  return {
    getTranslations: async (namespace?: string) =>
      createTranslator({
        locale: "en",
        messages: en,
        namespace: namespace as never,
      }),
  }
})

const business = await import("@chatbotx.io/business")
const { notFoundException } = await import("@chatbotx.io/business/errors")
const { contactVariableService } = await import("@chatbotx.io/variables")
const { call } = await import("@orpc/server")
const { testLeadConnectorRequestAction } = await import(
  "@/features/integration-lead-connector/actions/test-request.action"
)
const { leadConnectorPublicRouter } = await import(
  "@/features/integration-lead-connector/api/public"
)

const CONTACT_ID = "100"
const OTHER_WORKSPACE_CONTACT_ID = "200"
const UNASSIGNED_CONTACT_ID = "300"
const SUPER_ADMIN = { superAdmin: true }
const CONTACTS_MEMBER = { flows: true, contacts: true, emailAndPhone: true }
/** The workspace's contact custom fields; the odd names mimic other variables. */
const CUSTOM_FIELDS = ["Plan", "coupon:5", "pipelines.sales.value"]
const NO_FLOW_SCOPE = ["integrations", "contacts"]
const FLOW_SCOPE = ["integrations", "contacts", "automation"]

let writes: MockInstance[]
let resolveId: MockInstance
let findContact: MockInstance
let findInbox: MockInstance
let findConversation: MockInstance
let getFreshAuth: MockInstance

const upsert = (fields: Record<string, string>) => ({
  action: "upsertContact" as const,
  fields,
})
const literal = upsert({ email: "typed@example.com", firstName: "Typed" })
const withVariables = upsert({ email: "{{email}}" })

type Input = Record<string, unknown>
type ActionResult =
  | { serverError?: string; data?: unknown; validationErrors?: unknown }
  | undefined

const runAction = (input: Input) =>
  (
    testLeadConnectorRequestAction as unknown as (
      workspaceId: string,
      input: Input,
    ) => Promise<ActionResult>
  )("1", input)

const runPublic = (input: Input) =>
  call(leadConnectorPublicRouter.testRequest, input as never, {
    context: {
      headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
    },
  })

const sentCall = () => mocks.runCrmCall.mock.calls[0]?.[1]

const expectNothingSent = () => {
  expect(mocks.runCrmCall).not.toHaveBeenCalled()
  expect(getFreshAuth).not.toHaveBeenCalled()
}

const expectNothingWritten = () => {
  expect(mocks.logProviderError).not.toHaveBeenCalled()
  for (const write of writes) {
    expect(write).not.toHaveBeenCalled()
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  mocks.memberPermissions = SUPER_ADMIN
  mocks.scopes = null
  mocks.stored.clear()
  vi.spyOn(business.customFieldService, "findManyByKeys").mockImplementation(
    ({ workspaceId, keys }) =>
      Promise.resolve(
        new Map(
          keys
            .filter((key) => workspaceId === "1" && CUSTOM_FIELDS.includes(key))
            .map((key) => [key, { id: "1", name: key } as never]),
        ),
      ),
  )
  mocks.runCrmCall.mockResolvedValue({
    ok: true,
    statusCode: 201,
    durationMs: 12,
    body: { contact: { id: "crm-1" } },
  })
  mocks.getAll.mockImplementation(async (source: { contactId: string }) => ({
    contact: {
      id: source.contactId,
      workspaceId: "1",
      email: "jane@example.com",
      firstName: "Jane",
    },
    contactInbox: null,
    conversation: null,
    customFieldsMap: new Map(),
    botFieldsMap: new Map(),
    workspace: null,
  }))

  vi.spyOn(contactVariableService, "getAll").mockImplementation(mocks.getAll)
  vi.spyOn(
    business.workspaceApiTokenService,
    "findWorkspaceByTokenHash",
  ).mockImplementation(
    async () =>
      ({
        workspace: { id: "1", ownerId: "9" },
        apiToken: { id: "t1", permission: "full", scopes: mocks.scopes },
      }) as never,
  )
  resolveId = vi
    .spyOn(business.contactService, "resolveIdByIdentifier")
    .mockImplementation(({ workspaceId, identifier }) => {
      const id = identifier.replace("id:", "")
      return workspaceId !== "1" || id === OTHER_WORKSPACE_CONTACT_ID
        ? Promise.reject(notFoundException("Contact not found"))
        : Promise.resolve(id)
    })
  findContact = vi
    .spyOn(business.contactService, "findByIdOrFail")
    .mockImplementation(({ id, accessScope }) =>
      accessScope?.restrictToAssignedUserId && id === UNASSIGNED_CONTACT_ID
        ? Promise.reject(notFoundException("Contact not found"))
        : Promise.resolve({ id } as never),
    )
  vi.spyOn(business.conversationMemberScope, "resolve").mockResolvedValue({
    chatScope: "all",
  } as never)
  findInbox = vi
    .spyOn(business.contactInboxService, "findRecentByContactId")
    .mockResolvedValue({ id: "ci-1" } as never)
  findConversation = vi
    .spyOn(business.conversationService, "findByContactWithInboxes")
    .mockResolvedValue({ id: "cv-1" } as never)
  getFreshAuth = vi
    .spyOn(business.integrationLeadConnectorService, "getFreshAuth")
    .mockResolvedValue({ tokens: { accessToken: "secret-token" } } as never)
  vi.spyOn(
    business.integrationLeadConnectorService,
    "findByWorkspace",
  ).mockResolvedValue({ id: "1", connectionStatus: "connected" } as never)

  writes = [
    vi.spyOn(business.contactCustomFieldService, "setValues"),
    vi.spyOn(business.leadConnectorActionService, "saveMapping"),
  ].map((spy) => spy.mockResolvedValue(undefined as never))
})

describe("who may run a test", () => {
  test("a member without flows is refused by the action", async () => {
    mocks.memberPermissions = { contacts: true, emailAndPhone: true }

    const result = await runAction({ request: literal })

    expect(result?.serverError).toBeTruthy()
    expect(result?.data).toBeUndefined()
    expectNothingSent()
  })

  test("a token without the integrations scope is refused", async () => {
    mocks.scopes = ["contacts", "flows"]

    await expect(runPublic({ request: literal })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'integrations' scope",
    })
    expectNothingSent()
  })

  test("a contact id also needs the contacts scope", async () => {
    mocks.scopes = ["integrations"]

    await expect(
      runPublic({ request: literal, contactId: CONTACT_ID }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'contacts' scope",
    })
    expect(resolveId).not.toHaveBeenCalled()
    expectNothingSent()
  })

  test("without a contact id the integrations scope is enough", async () => {
    mocks.scopes = ["integrations"]

    await expect(runPublic({ request: literal })).resolves.toMatchObject({
      status: "success",
    })
  })

  test("a contact of another workspace is not found, on both routes", async () => {
    const input = {
      request: literal,
      contactId: OTHER_WORKSPACE_CONTACT_ID,
    }

    await expect(runPublic(input)).rejects.toMatchObject({
      code: "notFound",
      status: 404,
    })
    expect((await runAction(input))?.serverError).toBe("Contact not found.")
    expectNothingSent()
  })

  test("a contact outside the member's reach is not found", async () => {
    mocks.memberPermissions = {
      flows: true,
      onlyAssignedContacts: true,
      emailAndPhone: true,
    }

    const result = await runAction({
      request: withVariables,
      contactId: UNASSIGNED_CONTACT_ID,
    })

    expect(result?.serverError).toBe("Contact not found.")
    expect(findContact).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        accessScope: expect.objectContaining({ restrictToAssignedUserId: "5" }),
      }),
    )
    expect(mocks.getAll).not.toHaveBeenCalled()
    expectNothingSent()
  })

  test("a member without contacts access cannot pick a contact", async () => {
    mocks.memberPermissions = { flows: true, emailAndPhone: true }

    const result = await runAction({ request: literal, contactId: CONTACT_ID })

    expect(result?.serverError).toBe("Contact not found.")
    expectNothingSent()
  })

  test("a member who cannot see email and phone cannot pass any contact id", async () => {
    mocks.memberPermissions = { flows: true, contacts: true }

    const result = await runAction({ request: literal, contactId: CONTACT_ID })

    expect(result?.serverError).toBe(
      "You can't test with a contact because you can't see contacts' email and phone.",
    )
    expect(resolveId).not.toHaveBeenCalled()
    expectNothingSent()
  })

  test("that member can still test typed values", async () => {
    mocks.memberPermissions = { flows: true }

    const result = await runAction({ request: literal })

    expect(result?.data).toMatchObject({ status: "success" })
  })
})

describe("variables", () => {
  test.each<[string, Record<string, unknown>]>([
    ["a text field", upsert({ email: "a@b.co", city: "in {{city}}" })],
    [
      "a custom field",
      upsert({
        email: "a@b.co",
        customFields: '[{"key":"k","fieldValue":{{ first_name }}}]',
      }),
    ],
  ])("in %s without a contact id are refused", async (_name, request) => {
    await expect(runPublic({ request })).rejects.toMatchObject({
      code: "leadConnectorContactRequired",
      status: 422,
      message: expect.stringContaining("contactId"),
    })
    expect((await runAction({ request }))?.serverError).toBe(
      "Choose a contact to test with: the fields contain variables.",
    )
    expect(mocks.getAll).not.toHaveBeenCalled()
    expect(findInbox).not.toHaveBeenCalled()
    expectNothingSent()
  })

  test("without variables the text is sent as typed and no contact is loaded", async () => {
    await runPublic({ request: upsert({ email: "a@b.co", city: "{not one}" }) })

    expect(sentCall()).toMatchObject({
      contact: { email: "a@b.co", city: "{not one}" },
    })
    expect(mocks.getAll).not.toHaveBeenCalled()
    expect(findInbox).not.toHaveBeenCalled()
    expect(findConversation).not.toHaveBeenCalled()
  })

  test("are filled from the chosen contact, inbox and conversation", async () => {
    await runPublic({
      request: upsert({ email: "{{email}}", city: "{{unknown}}" }),
      contactId: CONTACT_ID,
    })

    expect(sentCall()).toEqual({
      action: "upsertContact",
      contact: { email: "jane@example.com" },
    })
    expect(findInbox).toHaveBeenCalledWith({
      workspaceId: "1",
      contactId: CONTACT_ID,
    })
    expect(findConversation).toHaveBeenCalledWith({
      workspaceId: "1",
      contactId: CONTACT_ID,
      includeReviews: false,
    })
    expect(mocks.getAll).toHaveBeenCalledWith({
      contactId: CONTACT_ID,
      contactInbox: { id: "ci-1" },
      conversation: { id: "cv-1" },
    })
  })

  test("work for a contact with no inbox or conversation", async () => {
    findInbox.mockResolvedValue(undefined)
    findConversation.mockResolvedValue(undefined)

    await runPublic({ request: withVariables, contactId: CONTACT_ID })

    expect(mocks.getAll).toHaveBeenCalledWith({
      contactId: CONTACT_ID,
      contactInbox: null,
      conversation: null,
    })
  })

  test.each([
    "api_key",
    "page_api_key",
  ])("{{%s}} is never sent by a test", async (name) => {
    await expect(
      runPublic({
        request: upsert({ email: "a@b.co", firstName: `{{ ${name} }}` }),
        contactId: CONTACT_ID,
      }),
    ).rejects.toMatchObject({
      code: "leadConnectorSecretVariable",
      status: 422,
    })
    expect(mocks.getAll).not.toHaveBeenCalled()
    expectNothingSent()
  })
})

describe("results", () => {
  test("the action and the operation send the same call and answer the same", async () => {
    const input = { request: withVariables, contactId: CONTACT_ID }

    const fromPublic = await runPublic(input)
    const fromAction = await runAction(input)

    expect(fromAction?.data).toEqual(fromPublic)
    expect(mocks.runCrmCall.mock.calls[0]).toEqual(
      mocks.runCrmCall.mock.calls[1],
    )
    expect(fromPublic).toEqual({
      status: "success",
      statusCode: 201,
      durationMs: 12,
      body: { contact: { id: "crm-1" } },
      nothingFound: false,
    })
    expectNothingWritten()
  })

  test("the CRM's error is data, not our error, and nothing is written", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: false,
      statusCode: 422,
      durationMs: 8,
      body: { error: { message: "bad phone" } },
      errorMessage: "bad phone",
    })

    await expect(runPublic({ request: literal })).resolves.toEqual({
      status: "failed",
      statusCode: 422,
      durationMs: 8,
      body: { error: { message: "bad phone" } },
      errorMessage: "bad phone",
      nothingFound: false,
    })
    expectNothingWritten()
  })

  test("not being connected is data", async () => {
    getFreshAuth.mockRejectedValue(notFoundException("Integration not found"))

    await expect(runPublic({ request: literal })).resolves.toMatchObject({
      status: "failed",
      statusCode: null,
      errorMessage: "The CRM is not connected",
      errorDetails: { code: "notConnected" },
    })
  })

  test("a value that fails before the call is data", async () => {
    await expect(
      runPublic({
        request: {
          action: "searchContacts",
          fields: { query: "{{first_name}}x", limit: "{{email}}" },
        },
        contactId: CONTACT_ID,
      }),
    ).resolves.toMatchObject({
      status: "failed",
      statusCode: null,
      errorMessage: expect.stringContaining("Limit"),
      errorDetails: { code: "limitInvalid", fields: ["limit"], max: 100 },
    })
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("a search that finds nothing says so, without the removed keys", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: true,
      statusCode: 200,
      durationMs: 5,
      body: { contacts: [], traceId: "x" },
    })

    await expect(
      runPublic({
        request: { action: "searchContacts", fields: { query: "jane" } },
        keysToRemove: "traceId",
      }),
    ).resolves.toEqual({
      status: "nothingFound",
      statusCode: 200,
      durationMs: 5,
      body: { contacts: [] },
      nothingFound: true,
    })
  })

  test("tags that could not be added are told apart from a plain failure", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: false,
      statusCode: 500,
      durationMs: 9,
      body: { contact: { id: "crm-1" } },
      errorMessage: "boom",
      partial: "tagsNotAdded",
    })

    await expect(runPublic({ request: literal })).resolves.toMatchObject({
      status: "failed",
      partial: "tagsNotAdded",
    })
  })

  test("keys to remove is refused for a write action", async () => {
    await expect(
      runPublic({ request: literal, keysToRemove: "id" }),
    ).rejects.toMatchObject({ code: "invalidRequestData", status: 422 })
    expect(
      (await runAction({ request: literal, keysToRemove: "id" }))
        ?.validationErrors,
    ).toBeTruthy()
    expectNothingSent()
  })

  test("no value, body or token reaches the server logs", async () => {
    mocks.runCrmCall.mockRejectedValue(new Error("typed@example.com leaked"))

    await runPublic({ request: literal })
    await runAction({ request: literal })

    const logged = JSON.stringify(
      Object.values(mocks.log).flatMap((spy) => spy.mock.calls),
    )
    expect(mocks.log.error).toHaveBeenCalled()
    expect(logged).not.toContain("typed@example.com")
    expect(logged).not.toContain("secret-token")
  })
})

describe("which variables a caller may use", () => {
  const groups: [string, string][] = [
    ["a bot field", "bot_field:7"],
    ["chat history", "chat_history"],
    ["chat history details", "chat_history_details_large"],
    ["the last input", "last_input"],
    ["a call transcript", "last_call_transcript"],
    ["a call recording", "last_call_recorded"],
    ["a signed customer token", "user_hash"],
    ["a shop token", "shop_token"],
    ["a booking link", "booking_link"],
    ["a coupon", "coupon:9"],
    ["a custom field named like a coupon", "coupon:5"],
    ["a custom field named like a pipeline value", "pipelines.sales.value"],
    ["a post variable", "post_text"],
    ["a short link code", "minigame_code:3"],
    ["an appointment token", "appointment_token:3"],
    ["an unknown name", "something_new"],
  ]
  const profile: [string, string][] = [
    ["a profile field", "first_name"],
    ["the email", "email"],
    ["the tags", "user_tags"],
    ["a custom field", "Plan"],
    ["a raw custom field", "raw:Plan"],
  ]
  const using = (name: string) => ({
    request: upsert({ email: "a@b.co", city: `{{ ${name} }}` }),
    contactId: CONTACT_ID,
  })

  beforeEach(() => {
    vi.spyOn(contactVariableService, "replaceAll").mockResolvedValue("filled")
  })

  test.each([
    ...profile,
    ...groups,
  ])("a token with the flow scope may use %s", async (_group, name) => {
    mocks.scopes = FLOW_SCOPE

    await expect(runPublic(using(name))).resolves.toMatchObject({
      status: "success",
    })
    expect(sentCall()).toMatchObject({ contact: { city: "filled" } })
  })

  test.each(
    profile,
  )("a token without the flow scope may use %s", async (_group, name) => {
    mocks.scopes = NO_FLOW_SCOPE

    await expect(runPublic(using(name))).resolves.toMatchObject({
      status: "success",
    })
    expect(sentCall()).toMatchObject({ contact: { city: "filled" } })
  })

  test.each(
    groups,
  )("a token without the flow scope may not use %s", async (_group, name) => {
    mocks.scopes = NO_FLOW_SCOPE

    await expect(runPublic(using(name))).rejects.toMatchObject({
      code: "leadConnectorVariableNotAllowed",
      status: 403,
      message: expect.stringContaining("automation"),
    })
    expect(mocks.getAll).not.toHaveBeenCalled()
    expectNothingSent()
  })

  test("a variable inside custom-field JSON follows the same rule", async () => {
    mocks.scopes = NO_FLOW_SCOPE

    await expect(
      runPublic({
        request: upsert({
          email: "a@b.co",
          customFields: '[{"key":"k","fieldValue":"{{bot_field:7}}"}]',
        }),
        contactId: CONTACT_ID,
      }),
    ).rejects.toMatchObject({ code: "leadConnectorVariableNotAllowed" })
    expectNothingSent()
  })

  test("one refused variable among allowed ones refuses the request", async () => {
    mocks.scopes = NO_FLOW_SCOPE

    await expect(
      runPublic({
        request: upsert({ email: "{{email}}", city: "{{chat_history}}" }),
        contactId: CONTACT_ID,
      }),
    ).rejects.toMatchObject({ code: "leadConnectorVariableNotAllowed" })
    expectNothingSent()
  })

  test("a builder member who holds flows may use what a flow can", async () => {
    mocks.memberPermissions = CONTACTS_MEMBER

    const result = await runAction(using("chat_history"))

    expect(result?.data).toMatchObject({ status: "success" })
  })

  test.each([
    "api_key",
    "page_api_key",
  ])("no scope lets a test send {{%s}}", async (name) => {
    mocks.scopes = FLOW_SCOPE

    await expect(runPublic(using(name))).rejects.toMatchObject({
      code: "leadConnectorSecretVariable",
    })
    expectNothingSent()
  })
})

describe("a retried request with an Idempotency-Key", () => {
  const send = async () => {
    const resHeaders = new Headers()
    const result = await call(
      leadConnectorPublicRouter.testRequest,
      { request: literal } as never,
      {
        path: ["leadConnector", "testRequest"],
        context: {
          headers: new Headers({
            Authorization: "Bearer cbx_ws_fixture",
            "Idempotency-Key": "retry-1",
          }),
          resHeaders,
        },
      },
    )
    return { result, replayed: resHeaders.get("Idempotent-Replayed") }
  }

  test("is not sent again, and the CRM's reply is never stored", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: false,
      statusCode: 400,
      durationMs: 7,
      body: { contact: { email: "crm-person@example.com" } },
      errorMessage: "duplicate of crm-person@example.com",
    })

    const first = await send()
    const second = await send()

    expect(first.result).toMatchObject({
      body: { contact: { email: "crm-person@example.com" } },
      errorMessage: "duplicate of crm-person@example.com",
    })
    expect(mocks.runCrmCall).toHaveBeenCalledTimes(1)
    const stored = JSON.stringify([...mocks.stored.values()])
    expect(stored).not.toContain("crm-person@example.com")
    expect(stored).not.toContain("errorMessage")
    expect(stored).not.toContain('\\"body\\"')
    expect(second.replayed).toBe("true")
    expect(second.result).toEqual({
      status: "failed",
      statusCode: 400,
      durationMs: 7,
      nothingFound: false,
      responseOmitted: true,
    })
  })

  test("keeps the code of our own message, which holds no value", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: false,
      statusCode: 201,
      durationMs: 7,
      body: undefined,
      errorMessage: "our own text",
      errorDetails: { code: "unreadableWrite" },
    })

    await send()
    const { result, replayed } = await send()

    expect(replayed).toBe("true")
    expect(result).toEqual({
      status: "failed",
      statusCode: 201,
      durationMs: 7,
      errorDetails: { code: "unreadableWrite" },
      nothingFound: false,
      responseOmitted: true,
    })
  })

  test("a reply too large to store still cannot be sent twice", async () => {
    mocks.runCrmCall.mockResolvedValue({
      ok: true,
      statusCode: 201,
      durationMs: 7,
      body: { blob: "x".repeat(300 * 1024) },
    })

    await send()
    await send()

    expect(mocks.runCrmCall).toHaveBeenCalledTimes(1)
  })
})
