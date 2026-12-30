// @vitest-environment node
import { createRouterClient } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  service: { get: vi.fn(), update: vi.fn(), preview: vi.fn() },
  findToken: vi.fn(),
  findAccountToken: vi.fn(),
  idempotencyStore: new Map<string, unknown>(),
}))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceApiTokenService: { findWorkspaceByTokenHash: mocks.findToken },
  accountApiTokenService: {
    findByTokenHash: mocks.findAccountToken,
    touchLastUsed: async () => undefined,
  },
  userService: { findById: async () => ({ id: "11", tenantId: "1" }) },
}))
vi.mock("@chatbotx.io/business/tenant-legal-pages", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/business/tenant-legal-pages")
  >()),
  tenantLegalPagesService: mocks.service,
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  withAuditContext: async (_context: unknown, fn: () => Promise<unknown>) =>
    await fn(),
}))
vi.mock("@/lib/auth/auth", () => ({ auth: { api: { getSession: vi.fn() } } }))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: async () => undefined,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "127.0.0.1",
}))
// An in-memory stand-in for the Redis claim: the first call claims, a repeat of
// the same key and credential replays the stored answer.
vi.mock("@/lib/idempotency/api-idempotency", () => ({
  fingerprintInput: async () => "fingerprint",
  isValidIdempotencyKey: () => true,
  claimIdempotencyKey: (scope: {
    credentialId: string
    procedurePath: string
    idempotencyKey: string
  }) => {
    const key = `${scope.credentialId}:${scope.procedurePath}:${scope.idempotencyKey}`
    return Promise.resolve(
      mocks.idempotencyStore.has(key)
        ? { kind: "replay", output: mocks.idempotencyStore.get(key) }
        : { kind: "claimed", claimId: key },
    )
  },
  completeIdempotencyKey: (input: { claimId: string; output: unknown }) => {
    mocks.idempotencyStore.set(input.claimId, input.output)
    return Promise.resolve()
  },
  releaseIdempotencyKey: async () => undefined,
}))

const { whiteLabelLegalPagesPublicRouter: router } = await import(
  "@/enterprise/features/legal-pages/api/public"
)
const {
  LegalPagesIncompleteException,
  legalPagesDomainRequiredException,
  legalPagesNotAvailableException,
  legalPagesNotPublishedException,
} = await import("@chatbotx.io/business/tenant-legal-pages")

const ownerScope = { kind: "owner", ownerId: "11" }
const state = {
  details: {
    legalName: "Banana Agency Co., Ltd",
    registeredAddress: null,
    countryCode: "VN",
    registrationNumber: null,
    contactEmail: "legal@example.com",
  },
  published: true,
  linkedOnSignUp: false,
  missingFields: [],
  customDomain: "app.banana.example",
  urls: {
    terms: "https://app.banana.example/legal/terms",
    privacy: "https://app.banana.example/legal/privacy",
    "cookie-policy": null,
    dpa: null,
  },
}
const document = {
  title: "Terms of Service",
  sections: [
    {
      heading: "Who we are",
      blocks: [{ type: "paragraph", text: "Banana *Agency* <b>Co.</b>" }],
    },
  ],
}

const callerContext = (token = "cbx_acc_fixture", extraHeaders = {}) => ({
  context: {
    headers: new Headers({ Authorization: `Bearer ${token}`, ...extraHeaders }),
    resHeaders: new Headers(),
  },
})
const clientOf = (token?: string, extraHeaders?: Record<string, string>) => {
  const options = callerContext(token, extraHeaders)
  return { client: createRouterClient(router, options), options }
}
type LegalPagesClient = ReturnType<typeof clientOf>["client"]
const accountToken = (
  scopes: string[],
  permission: "full" | "read_only" = "full",
) => ({
  id: "account-token",
  userId: "11",
  permission,
  scopes,
  expiresAt: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.idempotencyStore.clear()
  mocks.findAccountToken.mockResolvedValue(accountToken(["legal_pages"]))
  mocks.service.get.mockResolvedValue(state)
  mocks.service.update.mockResolvedValue(state)
  mocks.service.preview.mockResolvedValue(document)
})

describe("white-label legal pages API authorization", () => {
  const refusedCalls: ReadonlyArray<
    readonly [
      "get" | "update" | "preview",
      (client: LegalPagesClient) => Promise<unknown>,
    ]
  > = [
    ["get", (client) => client.get({})],
    ["update", (client) => client.update({ legalName: "Banana" })],
    ["preview", (client) => client.preview({ document: "terms" })],
  ]

  test.each(
    refusedCalls,
  )("%s refuses a workspace token", async (operation, call) => {
    await expect(call(clientOf("cbx_ws_fixture").client)).rejects.toMatchObject(
      {
        status: 401,
      },
    )
    expect(mocks.service[operation]).not.toHaveBeenCalled()
  })

  test.each([
    [
      "the default onboarding scopes",
      ["workspaces:provision", "connect_links"],
    ],
    ["workspace_data", ["workspace_data"]],
    ["ai_credit_usage", ["ai_credit_usage"]],
  ])("a token with %s alone has no access", async (_name, scopes) => {
    mocks.findAccountToken.mockResolvedValue(accountToken(scopes))
    const { client } = clientOf()
    await expect(client.get()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(client.update({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(client.preview({ document: "terms" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(mocks.service.get).not.toHaveBeenCalled()
    expect(mocks.service.update).not.toHaveBeenCalled()
    expect(mocks.service.preview).not.toHaveBeenCalled()
  })

  test("the tenant is the token owner's and never comes from the input", async () => {
    const { client } = clientOf()
    await client.get()
    await client.update({
      legalName: "Banana",
      // a client-supplied tenant must be dropped by the schema, not forwarded
      ...({ tenantId: "999" } as Record<string, unknown>),
    })
    await client.preview({ document: "dpa" })
    expect(mocks.service.get).toHaveBeenCalledWith({ scope: ownerScope })
    expect(mocks.service.update).toHaveBeenCalledWith({
      scope: ownerScope,
      input: { legalName: "Banana" },
    })
    expect(mocks.service.preview).toHaveBeenCalledWith({
      scope: ownerScope,
      input: { document: "dpa" },
    })
  })

  test("a read-only token reads and previews but cannot change anything", async () => {
    mocks.findAccountToken.mockResolvedValue(
      accountToken(["legal_pages"], "read_only"),
    )
    const { client } = clientOf()
    await expect(client.get()).resolves.toMatchObject({ published: true })
    await expect(client.preview({ document: "terms" })).resolves.toMatchObject({
      document: "terms",
    })
    await expect(client.update({ published: false })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(mocks.service.update).not.toHaveBeenCalled()
  })
})

describe("white-label legal pages API input", () => {
  test("omitted keys stay out of the call and null is passed through to clear", async () => {
    const { client } = clientOf()
    await client.update({})
    await client.update({ registeredAddress: null, contactEmail: "" })
    expect(mocks.service.update.mock.calls[0][0].input).toEqual({})
    expect(mocks.service.update.mock.calls[1][0].input).toEqual({
      registeredAddress: null,
      contactEmail: "",
    })
    expect("legalName" in mocks.service.update.mock.calls[1][0].input).toBe(
      false,
    )
  })

  test.each([
    ["an unknown country code", { countryCode: "ZZ" }],
    ["EU, a code that is not a country", { countryCode: "EU" }],
    ["UN, a code that is not a country", { countryCode: "UN" }],
    ["SU, a retired code", { countryCode: "SU" }],
    ["an invalid email", { contactEmail: "not-an-email" }],
    ["a legal name over 200 characters", { legalName: "x".repeat(201) }],
  ])("%s is a 422 and nothing is saved", async (_name, input) => {
    await expect(clientOf().client.update(input)).rejects.toMatchObject({
      status: 422,
    })
    expect(mocks.service.update).not.toHaveBeenCalled()
  })

  test("an unknown document is a 422", async () => {
    await expect(
      clientOf().client.preview({
        document: "security",
      } as unknown as Parameters<LegalPagesClient["preview"]>[0]),
    ).rejects.toMatchObject({ status: 422 })
    expect(mocks.service.preview).not.toHaveBeenCalled()
  })
})

describe("white-label legal pages API results", () => {
  test("every answer is sent no-store", async () => {
    for (const run of [
      (client: ReturnType<typeof clientOf>["client"]) => client.get(),
      (client: ReturnType<typeof clientOf>["client"]) => client.update({}),
      (client: ReturnType<typeof clientOf>["client"]) =>
        client.preview({ document: "terms" }),
    ]) {
      const { client, options } = clientOf()
      await run(client)
      expect(options.context.resHeaders.get("Cache-Control")).toBe("no-store")
    }
  })

  test("preview returns the document as Markdown with company text escaped", async () => {
    const result = await clientOf().client.preview({
      document: "terms",
      legalName: "Unsaved Name",
    })
    expect(result.document).toBe("terms")
    expect(result.markdown).toContain("# Terms of Service")
    expect(result.markdown).toContain("Banana \\*Agency\\* \\<b\\>Co.\\</b\\>")
    expect(mocks.service.preview).toHaveBeenCalledWith({
      scope: ownerScope,
      input: { document: "terms", legalName: "Unsaved Name" },
    })
  })
})

describe("white-label legal pages API errors", () => {
  test.each([
    ["not an eligible tenant", legalPagesNotAvailableException(), 403],
    ["no active domain", legalPagesDomainRequiredException(), 409],
    ["linking while unpublished", legalPagesNotPublishedException(), 409],
  ])("%s is a declared %i", async (_name, error, status) => {
    mocks.service.update.mockRejectedValue(error)
    await expect(
      clientOf().client.update({ published: true }),
    ).rejects.toMatchObject({ code: error.code, status, defined: true })
  })

  test("a refusal to publish names the missing fields as data", async () => {
    mocks.service.update.mockRejectedValue(
      new LegalPagesIncompleteException(["contactEmail", "legalName"]),
    )
    await expect(
      clientOf().client.update({ published: true }),
    ).rejects.toMatchObject({
      code: "legalPagesIncomplete",
      status: 422,
      defined: true,
      data: { missingFields: "contactEmail,legalName" },
    })
  })

  test("an ineligible caller is refused on every operation", async () => {
    for (const operation of ["get", "update", "preview"] as const) {
      mocks.service[operation].mockRejectedValue(
        legalPagesNotAvailableException(),
      )
    }
    const { client } = clientOf()
    await expect(client.get()).rejects.toMatchObject({ status: 403 })
    await expect(client.update({})).rejects.toMatchObject({ status: 403 })
    await expect(client.preview({ document: "dpa" })).rejects.toMatchObject({
      status: 403,
    })
  })
})

describe("white-label legal pages API retries", () => {
  test("a repeated update with the same Idempotency-Key runs once", async () => {
    const key = { "Idempotency-Key": "publish-1" }
    const first = await clientOf(undefined, key).client.update({
      published: true,
    })
    const second = await clientOf(undefined, key).client.update({
      published: true,
    })
    expect(second).toEqual(first)
    expect(mocks.service.update).toHaveBeenCalledTimes(1)
  })

  test("a repeated preview is never replayed from a stored answer", async () => {
    const key = { "Idempotency-Key": "preview-1" }
    await clientOf(undefined, key).client.preview({ document: "terms" })
    await clientOf(undefined, key).client.preview({ document: "terms" })
    expect(mocks.service.preview).toHaveBeenCalledTimes(2)
  })
})
