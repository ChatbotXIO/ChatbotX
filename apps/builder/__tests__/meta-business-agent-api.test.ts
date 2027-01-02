// @vitest-environment node

import { call } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  META_BUSINESS_AGENT_ERROR_CODES,
  metaBusinessAgentBusinessInfoResetException,
  metaBusinessAgentBusyException,
  metaBusinessAgentContentRejectedException,
  metaBusinessAgentNoAccessException,
  metaBusinessAgentNotSetUpException,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentPaymentRequiredException,
  metaBusinessAgentReviewRequiredException,
  metaBusinessAgentRoutingSetupRequiredException,
  metaBusinessAgentStoreEmptyException,
  metaBusinessAgentTermsRequiredException,
  metaBusinessAgentUnavailableException,
} from "../../../packages/business/src/meta-business-agent/errors"
import { metaBusinessAgentAPIs } from "../src/features/meta-business-agent/api/private"
import { metaBusinessAgentPublicRouter } from "../src/features/meta-business-agent/api/public"
import {
  possibleErrorsOnMetaBusinessAgentBudget,
  possibleErrorsOnMetaBusinessAgentConnectors,
  possibleErrorsOnMetaBusinessAgentFiles,
  possibleErrorsOnMetaBusinessAgentRollout,
  possibleErrorsOnMetaBusinessAgentStoreConnection,
  possibleErrorsOnMetaBusinessAgentTestNumbers,
} from "../src/lib/orpc/orpc-error-helper"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  resolveWorkspaceAccess,
  service,
  counters,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  resolveWorkspaceAccess: vi.fn(),
  counters: new Map<string, number>(),
  service: {
    getOverview: vi.fn(),
    setup: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    sendTestMessage: vi.fn(),
    getBusinessInfo: vi.fn(),
    updateBusinessInfo: vi.fn(),
    listFaqs: vi.fn(),
    createFaq: vi.fn(),
    updateFaq: vi.fn(),
    deleteFaq: vi.fn(),
    listInstructions: vi.fn(),
    createInstruction: vi.fn(),
    updateInstruction: vi.fn(),
    deleteInstruction: vi.fn(),
    getStoreConnection: vi.fn(),
    connectStore: vi.fn(),
    disconnectStore: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  userService: { findById: vi.fn(async () => ({ id: "user-1" })) },
  isBillingEnabled: async () => true,
  metaBusinessAgentService: service,
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  workspaceMemberService: { findMembership: vi.fn() },
  isWorkspaceScheduledForDeletion,
  resolveWorkspaceAccess,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  resolveTenantSettings: vi.fn(),
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  withAuditContext: (_actor: unknown, fn: () => unknown) => fn(),
}))
vi.mock("@chatbotx.io/redis", () => ({
  bloomFilter: {},
  distributedStore: {
    incrWithWindow: vi.fn((key: string) => {
      const next = (counters.get(key) ?? 0) + 1
      counters.set(key, next)
      return Promise.resolve(next)
    }),
  },
}))
vi.mock("../src/features/meta-business-agent/lib/gateway", () => ({
  createMetaBusinessAgentGateway: () => ({}),
}))
vi.mock("@/lib/auth/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn().mockResolvedValue({
        session: {},
        user: { id: "user-1", email: "member@example.test" },
      }),
    },
  },
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: () => true,
  resolveRequestTenantId: async () => "root-tenant",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("server-only", () => ({}))

const TOKEN = "cbx_ws_fixture"
const INBOX_ID = "1001"
const FOREIGN_INBOX_ID = "2002"

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const publicContext = () => ({
  headers: new Headers({ Authorization: `Bearer ${TOKEN}` }),
  resHeaders: new Headers(),
})
const privateContext = () => ({
  headers: new Headers(),
  resHeaders: new Headers(),
})

const OVERVIEW = {
  status: "off",
  unavailableReason: null,
  checklist: null,
  checkedAt: new Date("2026-11-30T00:00:00Z"),
}
const BUSINESS_INFO = {
  description: "Cafe",
  openingHours: null,
  address: null,
  email: null,
  paymentMethods: null,
  deliveryAndShipping: null,
  returnPolicy: null,
  howToOrder: null,
}
const FAQ = { id: "f1", question: "Open?", answer: "Yes" }
const INSTRUCTION = {
  id: "i1",
  name: "refunds",
  whenToUse: "Refund asked",
  instructions: "Be kind",
  reviewStatus: "active",
}
const STORE = {
  status: "connected",
  connectedAt: null,
  tokenPrefix: "cbx_agt_ab",
  errorCode: null,
}
const TEST_REPLY = {
  messageId: "c1_1",
  productVariantIds: [],
  uiComponents: [],
  simulated: true,
  repliedAt: null,
  reply: "Hi",
  conversationId: "c1",
  quickReplies: [],
  handoverReason: null,
  noReplyReason: null,
}

const REF = { workspaceId: "1", inboxId: INBOX_ID }

type Procedure = Parameters<typeof call>[0]
type Case = {
  name: string
  input: Record<string, unknown>
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  serviceMethod: keyof typeof service
  result: unknown
}

const CASES: Case[] = [
  {
    name: "get",
    input: {},
    method: "GET",
    serviceMethod: "getOverview",
    result: OVERVIEW,
  },
  {
    name: "setup",
    input: {},
    method: "POST",
    serviceMethod: "setup",
    result: OVERVIEW,
  },
  {
    name: "getBusinessInfo",
    input: {},
    method: "GET",
    serviceMethod: "getBusinessInfo",
    result: BUSINESS_INFO,
  },
  {
    name: "updateBusinessInfo",
    input: { description: "Cafe" },
    method: "PATCH",
    serviceMethod: "updateBusinessInfo",
    result: BUSINESS_INFO,
  },
  {
    name: "listFaqs",
    input: {},
    method: "GET",
    serviceMethod: "listFaqs",
    result: [FAQ],
  },
  {
    name: "createFaq",
    input: { question: "Open?", answer: "Yes" },
    method: "POST",
    serviceMethod: "createFaq",
    result: FAQ,
  },
  {
    name: "updateFaq",
    input: { faqId: "f1", answer: "Yes" },
    method: "PATCH",
    serviceMethod: "updateFaq",
    result: FAQ,
  },
  {
    name: "deleteFaq",
    input: { faqId: "f1" },
    method: "DELETE",
    serviceMethod: "deleteFaq",
    result: undefined,
  },
  {
    name: "listInstructions",
    input: {},
    method: "GET",
    serviceMethod: "listInstructions",
    result: [INSTRUCTION],
  },
  {
    name: "createInstruction",
    input: {
      name: "refunds",
      whenToUse: "Refund asked",
      instructions: "Be kind",
    },
    method: "POST",
    serviceMethod: "createInstruction",
    result: INSTRUCTION,
  },
  {
    name: "updateInstruction",
    input: { instructionId: "i1", name: "refunds" },
    method: "PATCH",
    serviceMethod: "updateInstruction",
    result: INSTRUCTION,
  },
  {
    name: "deleteInstruction",
    input: { instructionId: "i1" },
    method: "DELETE",
    serviceMethod: "deleteInstruction",
    result: undefined,
  },
  {
    name: "getStoreConnection",
    input: {},
    method: "GET",
    serviceMethod: "getStoreConnection",
    result: STORE,
  },
  {
    name: "connectStore",
    input: {},
    method: "PUT",
    serviceMethod: "connectStore",
    result: STORE,
  },
  {
    name: "disconnectStore",
    input: {},
    method: "DELETE",
    serviceMethod: "disconnectStore",
    result: undefined,
  },
  {
    name: "sendTestMessage",
    input: { message: "Hello" },
    method: "POST",
    serviceMethod: "sendTestMessage",
    result: TEST_REPLY,
  },
  {
    name: "enable",
    input: {},
    method: "PUT",
    serviceMethod: "enable",
    result: OVERVIEW,
  },
  {
    name: "disable",
    input: {},
    method: "DELETE",
    serviceMethod: "disable",
    result: OVERVIEW,
  },
]
const WRITES = CASES.filter((entry) => entry.method !== "GET")
const READS = CASES.filter((entry) => entry.method === "GET")
// DELETEs stay open on a trial-expired workspace (invariant 14).
const STILL_ALLOWED_WHEN_EXPIRED = new Set([
  "disable",
  "disconnectStore",
  "deleteFaq",
  "deleteInstruction",
])

const publicProcedure = (name: string) =>
  (metaBusinessAgentPublicRouter as unknown as Record<string, Procedure>)[name]
const privateProcedure = (name: string) =>
  (metaBusinessAgentAPIs as unknown as Record<string, Procedure>)[name]

const invokePublic = (
  name: string,
  input: Record<string, unknown> = {},
  context = publicContext(),
) => call(publicProcedure(name), { inboxId: INBOX_ID, ...input }, { context })
const invokePrivate = (
  name: string,
  input: Record<string, unknown> = {},
  context = privateContext(),
) =>
  call(
    privateProcedure(name),
    { workspaceId: "1", inboxId: INBOX_ID, ...input },
    { context },
  )

const arrange = (entry: Case) => {
  service[entry.serviceMethod].mockResolvedValue(entry.result)
}

/** Turns that got past the budget, i.e. would have reached Meta. */
const budgetSpent = { count: 0 }

/** Like the real service: the budget is spent once the inbox is known. */
const arrangeTestMessageSpendingBudget = () => {
  service.sendTestMessage.mockImplementation(
    async (_request: unknown, spendBudget: () => Promise<void>) => {
      await spendBudget()
      budgetSpent.count += 1
      return TEST_REPLY
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  counters.clear()
  budgetSpent.count = 0
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
  resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: "1", ownerId: "owner-1", tenantId: "root-tenant" },
    member: { permissions: { superAdmin: true } },
    isSupportSession: false,
  })
  for (const entry of CASES) {
    arrange(entry)
  }
  arrangeTestMessageSpendingBudget()
})

describe("public router: token scope", () => {
  test.each(
    CASES,
  )("$name denies a token without the integrations scope", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["channels"]))

    await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'integrations' scope",
    })
    expect(service[entry.serviceMethod]).not.toHaveBeenCalled()
  })

  test("allows an integrations-scoped and an unrestricted token", async () => {
    await expect(invokePublic("get")).resolves.toMatchObject({ status: "off" })

    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    await expect(invokePublic("get")).resolves.toMatchObject({ status: "off" })
  })

  test.each(WRITES)("$name rejects a read-only token", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )

    await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(service[entry.serviceMethod]).not.toHaveBeenCalled()
  })

  test.each(READS)("$name works with a read-only token", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )

    await expect(invokePublic(entry.name, entry.input)).resolves.toBeDefined()
  })
})

describe("public router: workspace scoping", () => {
  test.each(
    CASES,
  )("$name always acts on the token's workspace, never a client one", async (entry) => {
    await invokePublic(entry.name, { ...entry.input, workspaceId: "999" })

    const [request] = service[entry.serviceMethod].mock.calls[0]
    expect(request).toMatchObject({ workspaceId: "1", inboxId: INBOX_ID })
  })

  test("an inbox of another workspace is a 404, for reads of status and every write", async () => {
    const { notFoundException } = await import(
      "../../../packages/business/src/errors"
    )
    for (const entry of CASES) {
      service[entry.serviceMethod].mockRejectedValue(
        notFoundException("Inbox not found"),
      )
      await expect(
        invokePublic(entry.name, { ...entry.input, inboxId: FOREIGN_INBOX_ID }),
      ).rejects.toMatchObject({ code: "notFound", status: 404 })
    }
  })

  test("an unsupported channel is notSupported on get and a 404 on writes", async () => {
    const { notFoundException } = await import(
      "../../../packages/business/src/errors"
    )
    service.getOverview.mockResolvedValue({
      ...OVERVIEW,
      status: "notSupported",
    })
    service.setup.mockRejectedValue(notFoundException("Inbox not found"))

    await expect(invokePublic("get")).resolves.toMatchObject({
      status: "notSupported",
    })
    await expect(invokePublic("setup")).rejects.toMatchObject({ status: 404 })
  })
})

describe("public router: trial-expired workspace", () => {
  beforeEach(() => {
    getAccessState.mockResolvedValue({ blocked: true, reason: "trial" })
  })

  test.each(WRITES)("$name follows the invariant 14 gate", async (entry) => {
    const result = invokePublic(entry.name, entry.input)

    if (STILL_ALLOWED_WHEN_EXPIRED.has(entry.name)) {
      // Turning off returns the new status; a delete or disconnect returns nothing.
      if (entry.result === undefined) {
        await expect(result).resolves.toBeUndefined()
      } else {
        await expect(result).resolves.toMatchObject({
          status: OVERVIEW.status,
        })
      }
      expect(service[entry.serviceMethod]).toHaveBeenCalledTimes(1)
      return
    }
    await expect(result).rejects.toMatchObject({ code: "trialExpired" })
    expect(service[entry.serviceMethod]).not.toHaveBeenCalled()
  })

  test("the session API applies the same gate", async () => {
    await expect(invokePrivate("disable")).resolves.toMatchObject({
      status: "off",
    })
    await expect(invokePrivate("disconnectStore")).resolves.toBeUndefined()
    await expect(invokePrivate("enable")).rejects.toMatchObject({
      code: "trialExpired",
    })
    await expect(invokePrivate("setup")).rejects.toMatchObject({
      code: "trialExpired",
    })
  })
})

describe("private router: members and super admins", () => {
  const asMember = () =>
    resolveWorkspaceAccess.mockResolvedValue({
      workspace: { id: "1", ownerId: "owner-1", tenantId: "root-tenant" },
      member: { permissions: { superAdmin: false, flows: true } },
      isSupportSession: false,
    })

  test.each(
    WRITES,
  )("$name refuses a member who is not a super admin", async (entry) => {
    asMember()

    await expect(invokePrivate(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(service[entry.serviceMethod]).not.toHaveBeenCalled()
  })

  test.each(READS)("$name lets any member read", async (entry) => {
    asMember()

    await expect(invokePrivate(entry.name, entry.input)).resolves.toBeDefined()
    expect(service[entry.serviceMethod]).toHaveBeenCalledTimes(1)
  })

  test.each(WRITES)("$name lets a super admin write", async (entry) => {
    await invokePrivate(entry.name, entry.input)

    expect(service[entry.serviceMethod]).toHaveBeenCalledTimes(1)
  })

  test("a caller without access to the workspace is refused", async () => {
    resolveWorkspaceAccess.mockResolvedValue(null)

    await expect(invokePrivate("get")).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    })
  })
})

describe("public and private routers answer the same", () => {
  test.each(
    CASES,
  )("$name returns the same value and calls the same service method", async (entry) => {
    const publicResult = await invokePublic(entry.name, entry.input)
    const callsOf = () =>
      service[entry.serviceMethod].mock.calls.map((args: unknown[]) =>
        args.map((arg) => (typeof arg === "function" ? "callback" : arg)),
      )
    const publicCalls = callsOf()
    service[entry.serviceMethod].mockClear()
    const privateResult = await invokePrivate(entry.name, entry.input)

    expect(privateResult).toEqual(publicResult)
    expect(callsOf()).toEqual(publicCalls)
  })

  test("the lists are wrapped the same way", async () => {
    await expect(invokePublic("listFaqs")).resolves.toEqual({ faqs: [FAQ] })
    await expect(invokePublic("listInstructions")).resolves.toEqual({
      instructions: [INSTRUCTION],
    })
  })

  test("a business info patch must change a field", async () => {
    await expect(invokePublic("updateBusinessInfo", {})).rejects.toMatchObject({
      code: "invalidRequestData",
    })
    await expect(invokePrivate("updateBusinessInfo", {})).rejects.toMatchObject(
      { code: "invalidRequestData" },
    )
    expect(service.updateBusinessInfo).not.toHaveBeenCalled()
  })

  test("a business info patch passes only the fields sent, and null clears", async () => {
    await invokePublic("updateBusinessInfo", { address: null })

    expect(service.updateBusinessInfo).toHaveBeenCalledWith(
      expect.objectContaining(REF),
      { address: null },
    )
  })
})

describe("error mapping", () => {
  const THROWN = [
    [
      "metaBusinessAgentTermsRequired",
      409,
      metaBusinessAgentTermsRequiredException(),
    ],
    ["metaBusinessAgentNoAccess", 409, metaBusinessAgentNoAccessException()],
    ["metaBusinessAgentNotSetUp", 409, metaBusinessAgentNotSetUpException()],
    [
      "metaBusinessAgentPaymentRequired",
      409,
      metaBusinessAgentPaymentRequiredException(),
    ],
    [
      "metaBusinessAgentRoutingSetupRequired",
      409,
      metaBusinessAgentRoutingSetupRequiredException(),
    ],
    [
      "metaBusinessAgentReviewRequired",
      409,
      metaBusinessAgentReviewRequiredException(),
    ],
    [
      "metaBusinessAgentContentRejected",
      422,
      metaBusinessAgentContentRejectedException("too long"),
    ],
    [
      "metaBusinessAgentUnavailable",
      502,
      metaBusinessAgentUnavailableException(),
    ],
    [
      "metaBusinessAgentOutcomeUnknown",
      409,
      metaBusinessAgentOutcomeUnknownException(),
    ],
    [
      "metaBusinessAgentBusinessInfoReset",
      409,
      metaBusinessAgentBusinessInfoResetException(),
    ],
    [
      "metaBusinessAgentStoreEmpty",
      409,
      metaBusinessAgentStoreEmptyException(),
    ],
  ] as const

  test.each(THROWN)("%s answers %i", async (code, status, error) => {
    service.enable.mockRejectedValue(error)

    await expect(invokePublic("enable")).rejects.toMatchObject({ code, status })
  })

  test("a busy lock answers 409 with Retry-After 2", async () => {
    service.updateBusinessInfo.mockRejectedValue(
      metaBusinessAgentBusyException(),
    )
    const context = publicContext()

    await expect(
      invokePublic("updateBusinessInfo", { description: "x" }, context),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBusy", status: 409 })
    expect(context.resHeaders.get("Retry-After")).toBe("2")
  })

  test("Meta rate limiting the number answers 429 with Retry-After from Meta", async () => {
    const { ChatbotXException } = await import(
      "../../../packages/business/src/errors"
    )
    const error = new ChatbotXException(
      "slow down",
      "metaBusinessAgentRateLimited",
      429,
    )
    error.data = { retryAfterSeconds: 17 }
    service.getOverview.mockRejectedValue(error)
    const context = publicContext()

    await expect(invokePublic("get", {}, context)).rejects.toMatchObject({
      code: "metaBusinessAgentRateLimited",
      status: 429,
    })
    expect(context.resHeaders.get("Retry-After")).toBe("17")
  })

  test("the session API sets Retry-After too", async () => {
    service.disable.mockRejectedValue(metaBusinessAgentBusyException())
    const context = privateContext()

    await expect(invokePrivate("disable", {}, context)).rejects.toMatchObject({
      status: 409,
    })
    expect(context.resHeaders.get("Retry-After")).toBe("2")
  })

  test("an error without a wait time sets no Retry-After", async () => {
    service.enable.mockRejectedValue(metaBusinessAgentNotSetUpException())
    const context = publicContext()

    await expect(invokePublic("enable", {}, context)).rejects.toBeDefined()
    expect(context.resHeaders.has("Retry-After")).toBe(false)
  })

  test("every named business code is declared with the status it is thrown with", () => {
    const declared: Record<string, { status: number }> = {
      ...possibleErrorsOnMetaBusinessAgentRollout,
      ...possibleErrorsOnMetaBusinessAgentStoreConnection,
      ...possibleErrorsOnMetaBusinessAgentTestNumbers,
      ...possibleErrorsOnMetaBusinessAgentConnectors,
      ...possibleErrorsOnMetaBusinessAgentFiles,
      ...possibleErrorsOnMetaBusinessAgentBudget,
    }
    const thrown = new Map<string, number>([
      ...THROWN.map(([code, status]) => [code, status] as [string, number]),
      ["metaBusinessAgentBusy", 409],
      ["metaBusinessAgentRateLimited", 429],
      ["conflict", 409],
      ["metaBusinessAgentTestNumbersFull", 409],
      ["metaBusinessAgentConnectorManaged", 409],
      ["metaBusinessAgentNameTaken", 409],
      ["metaBusinessAgentFileTooLarge", 413],
      ["metaBusinessAgentFileTypeUnsupported", 422],
      ["metaBusinessAgentUploadNotFound", 404],
      ["metaBusinessAgentTooManyUploads", 429],
      ["metaBusinessAgentFileChanged", 409],
      ["metaBusinessAgentBudgetChanged", 409],
      ["metaBusinessAgentBudgetInvalid", 422],
      ["metaBusinessAgentUnexpectedResponse", 502],
    ])

    for (const code of Object.values(META_BUSINESS_AGENT_ERROR_CODES)) {
      expect(declared[code]?.status, code).toBe(thrown.get(code))
    }
  })
})

describe("test message budget", () => {
  const TEST_MESSAGE_LIMIT = 60

  test("60 messages an hour per inbox, then 429 with Retry-After, before the turn reaches Meta", async () => {
    for (let sent = 0; sent < TEST_MESSAGE_LIMIT; sent += 1) {
      await invokePublic("sendTestMessage", { message: "Hello" })
    }
    expect(budgetSpent.count).toBe(TEST_MESSAGE_LIMIT)
    const context = publicContext()

    await expect(
      invokePublic("sendTestMessage", { message: "One more" }, context),
    ).rejects.toMatchObject({ code: "tooManyRequests", status: 429 })

    expect(budgetSpent.count).toBe(TEST_MESSAGE_LIMIT)
    const retryAfter = Number(context.resHeaders.get("Retry-After"))
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(3600)
  })

  test("another inbox has its own budget, and the session API shares it", async () => {
    for (let sent = 0; sent < TEST_MESSAGE_LIMIT; sent += 1) {
      await invokePrivate("sendTestMessage", { message: "Hello" })
    }

    await expect(
      invokePublic("sendTestMessage", { message: "x" }),
    ).rejects.toMatchObject({ status: 429 })
    await expect(
      invokePublic("sendTestMessage", { message: "x", inboxId: "3003" }),
    ).resolves.toMatchObject({ reply: "Hi" })
  })

  test.each([
    ["public", invokePublic],
    ["private", invokePrivate],
  ])("an inbox the service cannot find is a 404 on the %s API and never reaches the limiter", async (_name, invoke) => {
    const { notFoundException } = await import(
      "../../../packages/business/src/errors"
    )
    service.sendTestMessage.mockRejectedValue(
      notFoundException("Inbox not found"),
    )

    await expect(
      invoke("sendTestMessage", { message: "Hello", inboxId: "999" }),
    ).rejects.toMatchObject({ status: 404 })

    expect(
      [...counters.keys()].filter((key) =>
        key.includes("meta-business-agent-test"),
      ),
    ).toEqual([])
  })

  test.each([
    ["public", invokePublic],
    ["private", invokePrivate],
  ])("a non-canonical inbox id is a validation error on the %s API", async (_name, invoke) => {
    for (const inboxId of ["0123", "00", "1".repeat(19)]) {
      await expect(invoke("get", { inboxId })).rejects.toMatchObject({
        code: "invalidRequestData",
      })
    }
    expect(service.getOverview).not.toHaveBeenCalled()
  })

  test("the chat id and message reach the service", async () => {
    await invokePublic("sendTestMessage", {
      message: "Hello",
      conversationId: "c9",
    })

    expect(service.sendTestMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ...REF,
        message: "Hello",
        conversationId: "c9",
      }),
      expect.any(Function),
    )
  })
})

describe("input hardening", () => {
  const ID_CASES: [string, Record<string, unknown>][] = [
    ["updateFaq", { faqId: "..", answer: "x" }],
    ["deleteFaq", { faqId: ".." }],
    ["updateInstruction", { instructionId: "..", name: "x" }],
    ["deleteInstruction", { instructionId: ".." }],
  ]
  const BAD_IDS = ["..", ".", "a/b", "a%2Fb", "a b", "x".repeat(129)]

  test.each(
    ID_CASES,
  )("%s refuses an id that is not path-safe", async (name, input) => {
    const idField = Object.keys(input).find((key) => key.endsWith("Id")) ?? ""
    for (const bad of BAD_IDS) {
      await expect(
        invokePublic(name, { ...input, [idField]: bad }),
      ).rejects.toMatchObject({ code: "invalidRequestData" })
      await expect(
        invokePrivate(name, { ...input, [idField]: bad }),
      ).rejects.toMatchObject({ code: "invalidRequestData" })
    }
    expect(service.deleteFaq).not.toHaveBeenCalled()
    expect(service.deleteInstruction).not.toHaveBeenCalled()
    expect(service.updateFaq).not.toHaveBeenCalled()
    expect(service.updateInstruction).not.toHaveBeenCalled()
  })

  test("numeric and dashed ids pass", async () => {
    await invokePublic("deleteFaq", { faqId: "1234567890123456" })
    await invokePublic("deleteInstruction", { instructionId: "a-b_c" })

    expect(service.deleteFaq).toHaveBeenCalledWith(
      expect.anything(),
      "1234567890123456",
    )
  })

  test.each([
    "updateFaq",
    "updateInstruction",
  ])("%s with nothing to change is refused", async (name) => {
    const ids = name === "updateFaq" ? { faqId: "1" } : { instructionId: "1" }

    await expect(invokePublic(name, ids)).rejects.toMatchObject({
      code: "invalidRequestData",
    })
    await expect(invokePrivate(name, ids)).rejects.toMatchObject({
      code: "invalidRequestData",
    })
    expect(service.updateFaq).not.toHaveBeenCalled()
    expect(service.updateInstruction).not.toHaveBeenCalled()
  })

  test.each([
    "a".repeat(257),
    "a b",
    "a/b",
    "",
  ])("a test chat id %j is refused", async (conversationId) => {
    await expect(
      invokePublic("sendTestMessage", { message: "Hi", conversationId }),
    ).rejects.toMatchObject({ code: "invalidRequestData" })
    expect(service.sendTestMessage).not.toHaveBeenCalled()
  })

  test("a plain chat id passes", async () => {
    await invokePublic("sendTestMessage", {
      message: "Hi",
      conversationId: "conv_1.2:3-4",
    })

    expect(service.sendTestMessage).toHaveBeenCalledTimes(1)
  })
})
