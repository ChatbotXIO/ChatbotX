import { beforeEach, describe, expect, test, vi } from "vitest"
import { ZodError } from "zod"

const TOKEN = "EAAB-secret-token-value"

const mocks = vi.hoisted(() => ({
  getDataset: vi.fn(),
  connectCustomCapi: vi.fn(),
  encryptObject: vi.fn(),
  audit: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  getDataset: mocks.getDataset,
  // Same constructor shape as the real one: it takes Meta's error source, not a message.
  MetaConversionsException: class MetaConversionsException extends Error {
    constructor(source: { httpStatusCode: number; message?: string }) {
      super(source.message)
    }
  },
  sendConversionEvent: vi.fn(),
  ensureDataset: vi.fn(),
  buildDatasetName: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationMessengerRepository: {
    connectCustomCapi: mocks.connectCustomCapi,
  },
  integrationInstagramRepository: {},
  integrationWhatsappRepository: {},
  metaCapiEventRepository: {},
  metaCapiDestinationRepository: {},
  contactInboxRepository: {},
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: { encryptObject: mocks.encryptObject, decryptObject: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendMetaCapiEvent: "sendMetaCapiEvent" },
  enqueueIntegrationJob: vi.fn(),
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.audit,
  dispatchAuditRecord: vi.fn(),
}))
vi.mock("../src/logger", () => ({ logger: mocks.logger }))
vi.mock("../src/contact/service", () => ({ contactService: {} }))
vi.mock("../src/contact-inbox/service", () => ({ contactInboxService: {} }))
vi.mock("../src/inbox/service", () => ({ inboxService: {} }))
vi.mock("../src/integration-messenger/service", () => ({
  messengerIntegrationService: {},
}))
vi.mock("../src/integration-instagram/service", () => ({
  instagramIntegrationService: {},
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {},
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: {},
}))
vi.mock("../src/meta-conversions/delivery", () => ({
  deliverClaimedMetaCapiEvent: vi.fn(),
}))

const { MetaConversionsException } = await import(
  "@chatbotx.io/integration-meta-conversions"
)
const { connectCustomConnection } = await import(
  "../src/meta-conversions/custom-connection"
)

const integration = {
  id: "9",
  workspaceId: "1",
  inboxId: "21",
  pageId: "page-1",
  name: "Page",
  auth: { tokens: { accessToken: "page-token" } },
  datasetId: null,
  capiAccessToken: null,
}

const call = (overrides: object = {}) =>
  connectCustomConnection({
    channel: "messenger",
    integration: integration as never,
    datasetId: "123456789",
    accessToken: TOKEN,
    actor: { userId: "u1" },
    spendBudget: () => Promise.resolve(),
    ...overrides,
  })

/** Everything that left the service: errors, audit records and log lines. */
const leaked = (error?: unknown) =>
  JSON.stringify([
    error instanceof Error
      ? [
          error.message,
          error.stack?.split("\n")[0],
          error.cause,
          Object.keys(error),
        ]
      : null,
    error
      ? JSON.parse(JSON.stringify(error, Object.getOwnPropertyNames(error)))
      : null,
    mocks.audit.mock.calls,
    Object.values(mocks.logger).flatMap((fn) => fn.mock.calls),
  ])

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getDataset.mockResolvedValue("123456789")
  mocks.encryptObject.mockResolvedValue({ encrypted: true })
  mocks.connectCustomCapi.mockResolvedValue({ id: "9" })
})

describe("connectCustomConnection", () => {
  test("validates the pair with Meta, then stores dataset and encrypted token in one write stamped with the member", async () => {
    const result = await call()

    expect(result).toEqual({ datasetId: "123456789", capiConnected: true })
    expect(mocks.getDataset).toHaveBeenCalledWith({
      datasetId: "123456789",
      accessToken: TOKEN,
    })
    expect(mocks.encryptObject).toHaveBeenCalledWith({ accessToken: TOKEN })
    expect(mocks.connectCustomCapi).toHaveBeenCalledWith(
      {
        id: "9",
        workspaceId: "1",
        datasetId: "123456789",
        capiAccessToken: { encrypted: true },
        capiSettingsUpdatedById: "u1",
        capiConnectionMethod: "customDataset",
      },
      undefined,
    )
  })

  test("a token caller stamps nobody and the audit names the API token", async () => {
    await call({ actor: { apiCredentialId: "tok-7" } })

    expect(mocks.connectCustomCapi.mock.calls[0]?.[0]).toMatchObject({
      capiSettingsUpdatedById: null,
    })
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "1",
      action: "update",
      detail: expect.stringContaining("via tok-7"),
    })
  })

  test("the audit entry names the destination and the dataset, never the credential", async () => {
    await call()

    const [record] = mocks.audit.mock.calls[0] ?? []
    expect(record.detail).toContain("#123456789")
    expect(record.detail).toContain("messenger integration #9")
    expect(leaked()).not.toContain(TOKEN)
  })

  test("Meta rejecting the pair is invalidToken, nothing is stored and none of Meta's text or the token escapes", async () => {
    mocks.getDataset.mockRejectedValue(
      new Error(`(#190) Invalid OAuth access token ${TOKEN}: Bearer ${TOKEN}`),
    )

    const error = await call().catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: "invalidToken", httpStatusCode: 422 })
    expect(mocks.connectCustomCapi).not.toHaveBeenCalled()
    expect(leaked(error)).not.toContain(TOKEN)
    expect(leaked(error)).not.toContain("OAuth")
  })

  test("a browser caller may see Meta's own message as capiRequestFailed, scrubbed of the token; the API never does", async () => {
    mocks.getDataset.mockRejectedValue(
      new MetaConversionsException({
        httpStatusCode: 400,
        message: `(#200) Missing permission for ${TOKEN} (access_token=${TOKEN})`,
      }),
    )

    const browser = await call({ surfaceProviderMessage: true }).catch(
      (caught: unknown) => caught,
    )
    const api = await call().catch((caught: unknown) => caught)

    expect(browser).toMatchObject({
      code: "capiRequestFailed",
      httpStatusCode: 400,
      message: expect.stringContaining("(#200) Missing permission"),
    })
    expect(leaked(browser)).not.toContain(TOKEN)
    expect(api).toMatchObject({ code: "invalidToken", httpStatusCode: 422 })
    expect(leaked(api)).not.toContain("Missing permission")
    expect(mocks.connectCustomCapi).not.toHaveBeenCalled()
    expect(mocks.audit.mock.calls[0]?.[0].detail).toContain("invalidToken")
  })

  test("a malformed dataset id is invalidToken too, with the token absent from the error", async () => {
    const error = await call({ datasetId: "not-a-number" }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: "invalidToken" })
    expect(error).not.toBeInstanceOf(ZodError)
    expect(mocks.getDataset).not.toHaveBeenCalled()
    expect(leaked(error)).not.toContain(TOKEN)
  })

  test("a failure of the write itself is not an invalid token and is not rewritten", async () => {
    mocks.connectCustomCapi.mockRejectedValue(new Error("db down"))

    await expect(call()).rejects.toThrow("db down")
    expect(mocks.audit).not.toHaveBeenCalled()
  })

  test("the attempt budget is spent before anything reaches Meta, and an exhausted budget stops the call", async () => {
    const order: string[] = []
    mocks.getDataset.mockImplementation(() => {
      order.push("meta")
      return Promise.resolve("123456789")
    })

    await call({
      spendBudget: () => {
        order.push("budget")
        return Promise.resolve()
      },
    })
    expect(order).toEqual(["budget", "meta"])

    mocks.getDataset.mockClear()
    await expect(
      call({ spendBudget: () => Promise.reject(new Error("rateLimited")) }),
    ).rejects.toThrow("rateLimited")
    expect(mocks.getDataset).not.toHaveBeenCalled()
    expect(mocks.connectCustomCapi).toHaveBeenCalledTimes(1)
  })

  test("an Instagram Business Login integration is channelUnsupported (not a 500), audited, and Meta is never asked", async () => {
    const error = await connectCustomConnection({
      channel: "instagram",
      integration: { ...integration, igId: "ig", type: "instagram" } as never,
      datasetId: "123456789",
      accessToken: TOKEN,
      actor: { userId: "u1" },
      spendBudget: () => Promise.resolve(),
    }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      code: "channelUnsupported",
      httpStatusCode: 422,
    })
    expect(mocks.getDataset).not.toHaveBeenCalled()
    expect(mocks.audit.mock.calls[0]?.[0].detail).toContain(
      "channelUnsupported",
    )
    expect(leaked(error)).not.toContain(TOKEN)
  })

  test("a refused pair is audited with the code only, never the credential or the submitted dataset id", async () => {
    mocks.getDataset.mockRejectedValue(new Error(TOKEN))

    await call().catch(() => undefined)

    const [record] = mocks.audit.mock.calls[0] ?? []
    expect(record.detail).toContain("invalidToken")
    expect(record.detail).not.toContain("123456789")
    expect(leaked()).not.toContain(TOKEN)
  })

  test("a write that matched no integration row is notFound, not a success", async () => {
    mocks.connectCustomCapi.mockResolvedValue(null)

    await expect(call()).rejects.toMatchObject({
      code: "notFound",
      httpStatusCode: 404,
    })
    expect(mocks.audit.mock.calls[0]?.[0].detail).toContain("notFound")
  })
})
