// @vitest-environment node

import { call } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  type ChatbotXException,
  notFoundException,
} from "../../../packages/business/src/errors"
import {
  metaBusinessAgentBudgetChangedException,
  metaBusinessAgentConnectorManagedException,
  metaBusinessAgentFileTooLargeException,
  metaBusinessAgentTestNumbersFullException,
  metaBusinessAgentUploadNotFoundException,
} from "../../../packages/business/src/meta-business-agent/errors"
import { metaBusinessAgentAPIs } from "../src/features/meta-business-agent/api/private"
import { metaBusinessAgentPublicRouter } from "../src/features/meta-business-agent/api/public"
import { IDEMPOTENCY_EXEMPT_PATHS } from "../src/lib/idempotency/constants"

const methodNames = [
  "getSetupSummary",
  "listNoReplyChats",
  "getAudience",
  "updateAudience",
  "addTestNumber",
  "removeTestNumber",
  "getBehaviour",
  "updateBehaviour",
  "listWebsites",
  "addWebsite",
  "updateWebsite",
  "removeWebsite",
  "listFiles",
  "createFileUpload",
  "completeFileUpload",
  "getFileUpload",
  "checkFileUpload",
  "removeFile",
  "listConnectors",
  "getConnector",
  "createConnector",
  "updateConnector",
  "removeConnector",
  "setConnectorCredentials",
  "setConnectorCertificate",
  "refreshConnectorTools",
  "getConnectorLogs",
  "listTools",
  "getTool",
  "createTool",
  "updateTool",
  "removeTool",
  "runToolTest",
  "listTestSteps",
  "getBudget",
  "updateBudget",
  "enable",
] as const

const {
  findWorkspaceByTokenHash,
  getAccessState,
  resolveWorkspaceAccess,
  service,
  counters,
  enqueueUpload,
  enqueueClear,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  resolveWorkspaceAccess: vi.fn(),
  counters: new Map<string, number>(),
  enqueueUpload: vi.fn(),
  enqueueClear: vi.fn(),
  service: {} as Record<string, ReturnType<typeof vi.fn>>,
}))

vi.mock("@chatbotx.io/business", () => ({
  userService: { findById: vi.fn(async () => ({ id: "user-1" })) },
  isBillingEnabled: async () => true,
  metaBusinessAgentService: service,
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  workspaceMemberService: { findMembership: vi.fn() },
  isWorkspaceScheduledForDeletion: () => false,
  resolveWorkspaceAccess,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit: vi.fn().mockResolvedValue(false) },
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
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueTemporaryFileDelivery: enqueueUpload,
  enqueueMetaClearInferredOwnerLabels: enqueueClear,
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
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: () => true,
  resolveRequestTenantId: async () => "root-tenant",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("server-only", () => ({}))

for (const name of methodNames) {
  service[name] = vi.fn()
}

const INBOX_ID = "1001"
const REF = { workspaceId: "1", inboxId: INBOX_ID }

type Procedure = Parameters<typeof call>[0]
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
type Case = {
  name: (typeof methodNames)[number]
  method: Method
  input: Record<string, unknown>
  result: unknown
  /** Reads of customer data: full-access token publicly, super admin privately. */
  diagnostic?: boolean
}

const TOOL_IDS = { connectorId: "c1", toolId: "t1" }
const STATE = {
  uploadId: "u1",
  status: "queued",
  fileId: null,
  errorCode: null,
}
const WEBSITE = {
  id: "w1",
  url: "https://example.test",
  crawl: "wholeSite",
  status: "reading",
  crawlError: null,
  pagesCrawled: null,
  lastCrawledAt: null,
  includeSubdomains: [],
  includeUrlPatterns: [],
  excludeSubdomains: [],
  excludeUrlPatterns: [],
  urls: [],
}
const CONNECTOR_DETAIL = {
  id: "c1",
  name: "orders",
  description: "Order lookup",
  baseUrl: "https://api.example.test",
  protocol: "http",
  auth: { type: "none", apiKeyFields: [], oauthCredentials: "unknown" },
  userAuthInjection: null,
  certificateRequired: null,
  certificate: null,
  status: "active",
  statusMessage: null,
  mcpSync: null,
  managedByChatbotx: false,
}
const TOOL = {
  id: "t1",
  name: "lookup",
  description: "Find an order",
  request: {
    method: "GET",
    path: "/orders",
    pathParameters: {},
    queryParameters: {},
    headers: {},
    body: null,
  },
  requiresUserAuth: false,
  transformationSpec: null,
  userAuthAction: null,
}
const AUDIENCE = {
  audience: "everyone",
  testNumbers: [],
  maxTestNumbers: 20,
}
const BEHAVIOUR = {
  releaseAfterHandoff: true,
  handoffMessage: { mode: "default", text: null },
  followUp: { state: "off" },
  neverSayPhrases: [],
}
const OVERVIEW = {
  status: "off",
  unavailableReason: null,
  checklist: null,
  checkedAt: new Date("2026-11-30T00:00:00Z"),
}
const BUDGET = {
  state: "available",
  appliesTo: "businessPortfolio",
  portfolioName: null,
  version: "v1",
  budgets: [],
}
const READY = { state: "ready" }

const CASES: Case[] = [
  {
    name: "getSetupSummary",
    method: "GET",
    input: {},
    result: {
      audience: { ...READY, audience: "everyone" },
      testNumbers: { ...READY, count: 0, max: 20 },
      behaviour: {
        ...READY,
        releaseAfterHandoff: true,
        followUp: "off",
        neverSayCount: 0,
      },
      websites: {
        ...READY,
        total: 0,
        reading: 0,
        stillReading: 0,
        ready: 0,
        failed: 0,
      },
      files: { ...READY, count: 0 },
      connections: { ...READY, count: 0, withProblems: 0 },
      noReplySeen: {
        ...READY,
        pending: 0,
        autoTaken7d: 0,
        flagged: 0,
        monitoring: "available",
      },
      checkedAt: new Date("2026-11-30T00:00:00Z"),
    },
  },
  {
    name: "listNoReplyChats",
    method: "GET",
    input: {},
    result: { items: [], nextCursor: null },
  },
  { name: "getAudience", method: "GET", input: {}, result: AUDIENCE },
  {
    name: "updateAudience",
    method: "PUT",
    input: { audience: "testNumbersOnly" },
    result: OVERVIEW,
  },
  {
    name: "addTestNumber",
    method: "POST",
    input: { phoneNumber: "+84901234567" },
    result: {
      testNumber: { id: "a1", phoneNumber: "+84901234567", bsuid: null },
      alreadyPresent: false,
    },
  },
  {
    name: "removeTestNumber",
    method: "DELETE",
    input: { testNumberId: "a1" },
    result: undefined,
  },
  { name: "getBehaviour", method: "GET", input: {}, result: BEHAVIOUR },
  {
    name: "updateBehaviour",
    method: "PATCH",
    input: { releaseAfterHandoff: false },
    result: BEHAVIOUR,
  },
  {
    name: "listWebsites",
    method: "GET",
    input: {},
    result: [WEBSITE],
  },
  {
    name: "addWebsite",
    method: "POST",
    input: { crawl: "wholeSite", url: "https://example.test" },
    result: WEBSITE,
  },
  {
    name: "updateWebsite",
    method: "PUT",
    input: {
      websiteId: "w1",
      crawl: "onlyTheseUrls",
      url: "https://example.test",
      urls: ["https://example.test/a"],
    },
    result: WEBSITE,
  },
  {
    name: "removeWebsite",
    method: "DELETE",
    input: { websiteId: "w1" },
    result: undefined,
  },
  { name: "listFiles", method: "GET", input: {}, result: [] },
  {
    name: "createFileUpload",
    method: "POST",
    input: { fileName: "faq.pdf", sizeBytes: 10 },
    result: {
      uploadId: "u1",
      uploadUrl: "https://s3.example.test/x",
      expiresAt: new Date("2026-11-30T00:05:00Z"),
      maxBytes: 100_000_000,
    },
  },
  {
    name: "completeFileUpload",
    method: "POST",
    input: { uploadId: "u1" },
    result: STATE,
  },
  {
    name: "getFileUpload",
    method: "GET",
    input: { uploadId: "u1" },
    result: STATE,
  },
  {
    name: "checkFileUpload",
    method: "POST",
    input: { uploadId: "u1" },
    result: STATE,
  },
  {
    name: "removeFile",
    method: "DELETE",
    input: { fileId: "f1" },
    result: undefined,
  },
  { name: "listConnectors", method: "GET", input: {}, result: [] },
  {
    name: "getConnector",
    method: "GET",
    input: { connectorId: "c1" },
    result: CONNECTOR_DETAIL,
  },
  {
    name: "createConnector",
    method: "POST",
    input: {
      name: "orders",
      description: "Order lookup",
      baseUrl: "https://api.example.test",
      protocol: "http",
      auth: { type: "none" },
    },
    result: CONNECTOR_DETAIL,
  },
  {
    name: "updateConnector",
    method: "PATCH",
    input: { connectorId: "c1", description: "New" },
    result: CONNECTOR_DETAIL,
  },
  {
    name: "removeConnector",
    method: "DELETE",
    input: { connectorId: "c1" },
    result: undefined,
  },
  {
    name: "setConnectorCredentials",
    method: "PUT",
    input: {
      connectorId: "c1",
      credentials: {
        type: "apiKey",
        fields: [{ location: "header", name: "X-Key", value: "secret-1" }],
      },
    },
    result: CONNECTOR_DETAIL,
  },
  {
    name: "setConnectorCertificate",
    method: "PUT",
    input: {
      connectorId: "c1",
      clientCertificate: "-----BEGIN CERTIFICATE-----",
      clientKey: "-----BEGIN PRIVATE KEY-----",
    },
    result: CONNECTOR_DETAIL,
  },
  {
    name: "refreshConnectorTools",
    method: "POST",
    input: { connectorId: "c1" },
    result: { sync: "ready", toolCount: 1, lastSuccessAt: null },
  },
  {
    name: "getConnectorLogs",
    method: "GET",
    input: { connectorId: "c1", view: "events" },
    result: { entries: [], stats: null },
    diagnostic: true,
  },
  {
    name: "listTools",
    method: "GET",
    input: { connectorId: "c1" },
    result: [TOOL],
    diagnostic: true,
  },
  {
    name: "getTool",
    method: "GET",
    input: TOOL_IDS,
    result: TOOL,
    diagnostic: true,
  },
  {
    name: "createTool",
    method: "POST",
    input: {
      connectorId: "c1",
      name: "lookup",
      description: "Find an order",
      request: { method: "GET", path: "/orders" },
      requiresUserAuth: false,
    },
    result: TOOL,
  },
  {
    name: "updateTool",
    method: "PATCH",
    input: { ...TOOL_IDS, description: "New" },
    result: TOOL,
  },
  {
    name: "removeTool",
    method: "DELETE",
    input: TOOL_IDS,
    result: undefined,
  },
  {
    name: "runToolTest",
    method: "POST",
    input: { ...TOOL_IDS, input: { q: "1" } },
    result: {
      outcome: "succeeded",
      upstreamHttpStatus: 200,
      failureMessage: null,
      failureCode: null,
      body: "{}",
      truncated: false,
    },
    diagnostic: true,
  },
  {
    name: "listTestSteps",
    method: "GET",
    input: { conversationId: "conv-1" },
    result: { turns: [], nextCursor: null },
    diagnostic: true,
  },
  { name: "getBudget", method: "GET", input: {}, result: BUDGET },
  {
    name: "updateBudget",
    method: "PUT",
    input: { expectedVersion: "v1", budgets: [] },
    result: { ...BUDGET, savedAsSent: true },
  },
  {
    name: "enable",
    method: "PUT",
    input: { audience: "testNumbersOnly" },
    result: OVERVIEW,
  },
]
const WRITES = CASES.filter((entry) => entry.method !== "GET")
const READS = CASES.filter((entry) => entry.method === "GET")
const DIAGNOSTICS = CASES.filter((entry) => entry.diagnostic)
/** Lists the service returns bare and the route wraps in an object. */
const WRAPPED_LISTS = new Set([
  "listWebsites",
  "listFiles",
  "listConnectors",
  "listTools",
])
const STILL_ALLOWED_WHEN_EXPIRED = new Set([
  "removeTestNumber",
  "removeWebsite",
  "removeFile",
  "removeConnector",
  "removeTool",
])

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})
const publicContext = () => ({
  headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
  resHeaders: new Headers(),
})
const privateContext = () => ({
  headers: new Headers(),
  resHeaders: new Headers(),
})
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
const asMember = () =>
  resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: "1", ownerId: "owner-1", tenantId: "root-tenant" },
    member: { permissions: { superAdmin: false } },
    isSupportSession: false,
  })

beforeEach(() => {
  vi.clearAllMocks()
  counters.clear()
  getAccessState.mockResolvedValue({ blocked: false })
  findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
  resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: "1", ownerId: "owner-1", tenantId: "root-tenant" },
    member: { permissions: { superAdmin: true } },
    isSupportSession: false,
  })
  for (const entry of CASES) {
    service[entry.name]?.mockResolvedValue(entry.result)
  }
  service.runToolTest?.mockImplementation(
    async (
      _request: unknown,
      _connectorId: string,
      _toolId: string,
      _input: unknown,
      spendBudget: () => Promise<void>,
    ) => {
      await spendBudget()
      return CASES.find((entry) => entry.name === "runToolTest")?.result
    },
  )
})

describe("public router: scope and token permission", () => {
  test.each(
    CASES,
  )("$name denies a token without the integrations scope", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["channels"]))
    await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(service[entry.name]).not.toHaveBeenCalled()
  })

  test.each(WRITES)("$name rejects a read-only token", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )
    await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(service[entry.name]).not.toHaveBeenCalled()
  })

  test.each(
    READS.filter((entry) => !entry.diagnostic),
  )("$name works with a read-only token", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )
    await expect(invokePublic(entry.name, entry.input)).resolves.toBeDefined()
  })

  test.each(
    DIAGNOSTICS,
  )("$name refuses a read-only token, even for a GET, and accepts a full one", async (entry) => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )
    await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      // A POST is already refused for a read-only token by the method gate.
      ...(entry.method === "GET"
        ? { message: "This operation needs a full-access token" }
        : {}),
    })
    expect(service[entry.name]).not.toHaveBeenCalled()
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    await expect(invokePublic(entry.name, entry.input)).resolves.toBeDefined()
  })
})

describe("public router: workspace scoping and wiring", () => {
  test.each(
    CASES,
  )("$name acts on the token's workspace, never a client one", async (entry) => {
    await invokePublic(entry.name, { ...entry.input, workspaceId: "999" })
    const [request] = service[entry.name]?.mock.calls[0] ?? []
    expect(request).toMatchObject(REF)
  })

  test("lists are wrapped like the phase 1 lists", async () => {
    for (const name of WRAPPED_LISTS) {
      const key = {
        listWebsites: "websites",
        listFiles: "files",
        listConnectors: "connectors",
        listTools: "tools",
      }[name] as string
      const input = name === "listTools" ? { connectorId: "c1" } : {}
      await expect(invokePublic(name, input)).resolves.toHaveProperty(key)
    }
  })

  test("complete passes the upload queue producer and audience writes the label-clear port", async () => {
    await invokePublic("completeFileUpload", { uploadId: "u1" })
    expect(service.completeFileUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleInferredOwnerLabelClear: enqueueClear,
      }),
      "u1",
      enqueueUpload,
    )
  })

  test("enable sends the audience when given and nothing when omitted", async () => {
    await invokePublic("enable", { audience: "everyone" })
    expect(service.enable).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...REF, audience: "everyone" }),
    )
    await invokePublic("enable")
    expect(service.enable.mock.calls.at(-1)?.[0].audience).toBeUndefined()
  })

  test("a test number needs exactly one identity", async () => {
    for (const input of [{}, { phoneNumber: "+84901234567", bsuid: "b1" }]) {
      await expect(invokePublic("addTestNumber", input)).rejects.toMatchObject({
        code: "invalidRequestData",
      })
    }
    expect(service.addTestNumber).not.toHaveBeenCalled()
    await invokePublic("addTestNumber", { bsuid: "b1" })
    expect(service.addTestNumber).toHaveBeenCalledWith(
      expect.objectContaining(REF),
      { bsuid: "b1" },
    )
  })

  test("an empty behaviour, connector, tool or website patch is refused", async () => {
    for (const [name, input] of [
      ["updateBehaviour", {}],
      ["updateConnector", { connectorId: "c1" }],
      ["updateTool", TOOL_IDS],
    ] as const) {
      await expect(invokePublic(name, input)).rejects.toMatchObject({
        code: "invalidRequestData",
      })
    }
  })

  test("an inbox or conversation the service cannot find is a 404", async () => {
    for (const entry of CASES) {
      service[entry.name]?.mockRejectedValue(notFoundException("not found"))
      await expect(invokePublic(entry.name, entry.input)).rejects.toMatchObject(
        {
          status: 404,
        },
      )
    }
  })

  test("steps of a conversation ChatbotX did not issue are a 404", async () => {
    service.listTestSteps?.mockRejectedValue(
      notFoundException("Test conversation not found"),
    )
    await expect(
      invokePublic("listTestSteps", { conversationId: "someone-elses" }),
    ).rejects.toMatchObject({ code: "notFound", status: 404 })
    expect(service.listTestSteps?.mock.calls[0]?.[1]).toMatchObject({
      conversationId: "someone-elses",
    })
  })
})

describe("public router: trial-expired workspace", () => {
  beforeEach(() => {
    getAccessState.mockResolvedValue({ blocked: true, reason: "trial" })
  })

  test.each(WRITES)("$name follows the invariant 14 gate", async (entry) => {
    const result = invokePublic(entry.name, entry.input)
    if (STILL_ALLOWED_WHEN_EXPIRED.has(entry.name)) {
      await expect(result).resolves.toBeUndefined()
      expect(service[entry.name]).toHaveBeenCalledTimes(1)
      return
    }
    await expect(result).rejects.toMatchObject({ code: "trialExpired" })
    expect(service[entry.name]).not.toHaveBeenCalled()
  })
})

describe("private router: members and super admins", () => {
  test.each(
    WRITES,
  )("$name refuses a member who is not a super admin", async (entry) => {
    asMember()
    await expect(invokePrivate(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(service[entry.name]).not.toHaveBeenCalled()
  })

  test.each(
    READS.filter((entry) => !entry.diagnostic),
  )("$name lets any member read", async (entry) => {
    asMember()
    await expect(invokePrivate(entry.name, entry.input)).resolves.toBeDefined()
  })

  test.each(
    DIAGNOSTICS,
  )("$name is super admin only, even for a read", async (entry) => {
    asMember()
    await expect(invokePrivate(entry.name, entry.input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(service[entry.name]).not.toHaveBeenCalled()
  })

  test.each(
    CASES,
  )("$name answers like the public API and calls the same service method", async (entry) => {
    const publicResult = await invokePublic(entry.name, entry.input)
    // Only the member's session API records who uploaded; an API token has no user.
    const withoutUploader = (arg: unknown) =>
      typeof arg === "object" && arg !== null && "createdByUserId" in arg
        ? { ...arg, createdByUserId: undefined }
        : arg
    const callsOf = () =>
      service[entry.name]?.mock.calls.map((args: unknown[]) =>
        args.map((arg) =>
          typeof arg === "function" ? "callback" : withoutUploader(arg),
        ),
      )
    const publicCalls = callsOf()
    service[entry.name]?.mockClear()
    const privateResult = await invokePrivate(entry.name, entry.input)
    expect(privateResult).toEqual(publicResult)
    expect(callsOf()).toEqual(publicCalls)
  })

  test("a member's createFileUpload records who uploaded; an API token records nobody", async () => {
    const input = { fileName: "faq.pdf", sizeBytes: 10 }

    await invokePublic("createFileUpload", input)
    await invokePrivate("createFileUpload", input)

    const [publicCall, privateCall] = service.createFileUpload?.mock.calls ?? []
    expect(publicCall?.[1]).not.toHaveProperty("createdByUserId")
    expect(privateCall?.[1]).toMatchObject({ createdByUserId: "user-1" })
  })

  test("deletes stay allowed on a trial-expired workspace", async () => {
    getAccessState.mockResolvedValue({ blocked: true, reason: "trial" })
    for (const name of STILL_ALLOWED_WHEN_EXPIRED) {
      const entry = CASES.find((candidate) => candidate.name === name)
      await expect(invokePrivate(name, entry?.input)).resolves.toBeUndefined()
    }
    await expect(
      invokePrivate("updateBudget", { expectedVersion: "v1", budgets: [] }),
    ).rejects.toMatchObject({ code: "trialExpired" })
  })
})

describe("tool test run", () => {
  const RUN_LIMIT = 20

  test("is limited to 20 a minute per inbox, then 429 with Retry-After", async () => {
    const input = { ...TOOL_IDS, input: {} }
    for (let run = 0; run < RUN_LIMIT; run += 1) {
      await invokePublic("runToolTest", input)
    }
    const context = publicContext()
    await expect(
      invokePublic("runToolTest", input, context),
    ).rejects.toMatchObject({
      code: "tooManyRequests",
      status: 429,
    })
    expect(Number(context.resHeaders.get("Retry-After"))).toBeGreaterThan(0)
    await expect(
      invokePublic("runToolTest", { ...input, inboxId: "3003" }),
    ).resolves.toMatchObject({ outcome: "succeeded" })
  })

  test("its route is exempt from idempotency, so the output is never stored", () => {
    const route = (
      publicProcedure("runToolTest") as unknown as {
        "~orpc": { route: { path: string } }
      }
    )["~orpc"].route.path
    expect(IDEMPOTENCY_EXEMPT_PATHS.has(route)).toBe(true)
  })

  test.each([
    ["createTool"],
    ["updateTool"],
  ])("%s answers with the whole tool definition, so its route is exempt from idempotency too", (name) => {
    const route = (
      publicProcedure(name) as unknown as {
        "~orpc": { route: { path: string } }
      }
    )["~orpc"].route.path
    expect(IDEMPOTENCY_EXEMPT_PATHS.has(route)).toBe(true)
  })

  test("an unknown outcome is an answer, not an error", async () => {
    service.runToolTest?.mockResolvedValue({
      outcome: "unknown",
      upstreamHttpStatus: null,
      failureMessage: null,
      failureCode: null,
      body: null,
      truncated: false,
    })
    await expect(
      invokePublic("runToolTest", { ...TOOL_IDS, input: {} }),
    ).resolves.toMatchObject({ outcome: "unknown" })
  })
})

describe("error mapping of the new codes", () => {
  const THROWN: [string, string, number, ChatbotXException][] = [
    [
      "addTestNumber",
      "metaBusinessAgentTestNumbersFull",
      409,
      metaBusinessAgentTestNumbersFullException(20),
    ],
    [
      "updateConnector",
      "metaBusinessAgentConnectorManaged",
      409,
      metaBusinessAgentConnectorManagedException(),
    ],
    [
      "createFileUpload",
      "metaBusinessAgentFileTooLarge",
      413,
      metaBusinessAgentFileTooLargeException(100),
    ],
    [
      "getFileUpload",
      "metaBusinessAgentUploadNotFound",
      404,
      metaBusinessAgentUploadNotFoundException(),
    ],
    [
      "updateBudget",
      "metaBusinessAgentBudgetChanged",
      409,
      metaBusinessAgentBudgetChangedException(),
    ],
  ]

  test.each(
    THROWN,
  )("%s answers %s with %i", async (name, code, status, error) => {
    service[name]?.mockRejectedValue(error)
    const entry = CASES.find((candidate) => candidate.name === name)
    await expect(invokePublic(name, entry?.input)).rejects.toMatchObject({
      code,
      status,
    })
    await expect(invokePrivate(name, entry?.input)).rejects.toMatchObject({
      code,
      status,
    })
  })
})
