// @vitest-environment node

import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import { redactErrSerializer, scrubLogArgs } from "@chatbotx.io/logger"
import type { AnyProcedure } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

// oRPC keeps its tracer in a versioned global: `@orpc/shared` is not a direct
// dependency, so the key is built from the installed `@orpc/server` version, which
// ships in lockstep.
const orpcVersion = (
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../node_modules/@orpc/server/package.json"),
      "utf8",
    ),
  ) as { version: string }
).version
const setGlobalOtelConfig = (config: unknown) => {
  Reflect.set(globalThis, `__@orpc/shared@${orpcVersion}/otel/config__`, config)
}

const TOKEN = "EAAB-custom-connection-secret-token"
const DATASET_ID = "123456789"

const mocks = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  findCapiIntegration: vi.fn(),
  getDataset: vi.fn(),
  connectRepo: vi.fn(),
  encryptObject: vi.fn(),
  audit: vi.fn(),
  checkApiRateLimit: vi.fn(),
  assertSuperAdmin: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/log", () => ({
  logger: mocks.logger,
  httpLogger: mocks.logger,
}))
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})
vi.mock("@chatbotx.io/database/repositories", () => {
  const nested: unknown = new Proxy(
    {},
    { get: (_o, prop) => (prop === "then" ? undefined : nested) },
  )
  const named: Record<string, unknown> = {
    integrationMessengerRepository: { connectCustomCapi: mocks.connectRepo },
  }
  return new Proxy(named, {
    get: (target, prop: string) => {
      if (prop in target) {
        return target[prop]
      }
      return prop === "then" ? undefined : nested
    },
  })
})
vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  getDataset: mocks.getDataset,
  sendConversionEvent: vi.fn(),
  ensureDataset: vi.fn(),
  buildDatasetName: vi.fn(),
  MetaConversionsException: class MetaConversionsException extends Error {},
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: { encryptObject: mocks.encryptObject, decryptObject: vi.fn() },
}))
vi.mock("../../../packages/business/src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.audit,
  dispatchAuditRecord: vi.fn(),
}))
vi.mock(
  "@/features/meta-conversions/lib/find-capi-integration",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/features/meta-conversions/lib/find-capi-integration")
    >()),
    findCapiIntegration: mocks.findCapiIntegration,
  }),
)
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  checkApiRateLimit: mocks.checkApiRateLimit,
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: mocks.assertSuperAdmin,
}))
vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: unknown) => handler
  return { workspaceActionClient: chain }
})
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  userQuotaService: {
    getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  },
  quotaEnforcementService: { isAtLimit: vi.fn().mockResolvedValue(false) },
}))

const { call } = await import("@orpc/server")
const { createCapiRoutes } = await import(
  "../src/features/channel-integrations/api/public"
)
const { connectCustomCapiAction } = await import(
  "../src/features/meta-conversions/actions/connect-custom-capi.action"
)
const { connectCustomCapiFor } = await import(
  "../src/features/meta-conversions/lib/capi-operations"
)
const { customConnectionBudget } = await import(
  "../src/features/meta-conversions/lib/custom-connection-budget"
)
const { createTimingInterceptor } = await import("../src/lib/orpc/handlers")
const { IDEMPOTENCY_EXEMPT_PATHS } = await import(
  "../src/lib/idempotency/constants"
)

const routes = createCapiRoutes("messenger")
const connect = routes.connectCustomCapi as AnyProcedure

const integration = {
  id: "9",
  workspaceId: "ws-1",
  inboxId: "21",
  pageId: "page-1",
  name: "Page",
  auth: { tokens: { accessToken: "page-token" } },
  datasetId: null,
  capiAccessToken: null,
}

const authResult = (
  scopes: string[] | null,
  permission: WorkspaceApiTokenPermission = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" },
  apiToken: { id: "token-1", permission, scopes },
})

const invoke = (input: Record<string, unknown>, resHeaders = new Headers()) =>
  call(connect, input, {
    context: {
      headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
      resHeaders,
    },
  })

const validInput = { id: "9", datasetId: DATASET_ID, accessToken: TOKEN }

/** Everything a log line would carry for a thrown error, after the real logger's serializer. */
const loggedErrors = () =>
  JSON.stringify(
    Object.values(mocks.logger).flatMap((fn) =>
      fn.mock.calls.map((args: unknown[]) => {
        const [first, ...rest] = args
        const fields = first as { err?: unknown } | undefined
        return scrubLogArgs([
          fields && typeof fields === "object" && "err" in fields
            ? { ...fields, err: redactErrSerializer(fields.err) }
            : first,
          ...rest,
        ])
      }),
    ),
  )

beforeEach(() => {
  vi.clearAllMocks()
  setGlobalOtelConfig(undefined)
  mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
  mocks.findCapiIntegration.mockResolvedValue(integration)
  mocks.getDataset.mockResolvedValue(DATASET_ID)
  mocks.encryptObject.mockResolvedValue({ encrypted: true })
  mocks.connectRepo.mockResolvedValue({ id: "9" })
  mocks.checkApiRateLimit.mockResolvedValue({ limited: false, retryAfter: 0 })
})

describe("PUT /v1/messenger-channels/{id}/capi/custom-connection: access", () => {
  test("a token without the ads scope is refused before anything is read", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(["channels"]))

    await expect(invoke(validInput)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
    expect(mocks.findCapiIntegration).not.toHaveBeenCalled()
    expect(mocks.getDataset).not.toHaveBeenCalled()
  })

  test("a read-only ads token cannot replace the credential", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )

    await expect(invoke(validInput)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(mocks.getDataset).not.toHaveBeenCalled()
    expect(mocks.connectRepo).not.toHaveBeenCalled()
  })

  test("an unrestricted full token connects, and the response is the dataset and the flag only", async () => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue(authResult(null))

    const result = await invoke(validInput)

    expect(result).toEqual({ datasetId: DATASET_ID, capiConnected: true })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  test("a channel of another workspace is notFound and nothing reaches Meta", async () => {
    mocks.findCapiIntegration.mockResolvedValue(null)

    await expect(invoke(validInput)).rejects.toMatchObject({
      code: "notFound",
      status: 404,
    })
    expect(mocks.findCapiIntegration).toHaveBeenCalledWith("messenger", {
      id: "9",
      workspaceId: "ws-1",
    })
    expect(mocks.getDataset).not.toHaveBeenCalled()
  })

  test("an Instagram Business Login channel is channelUnsupported", async () => {
    const instagram = createCapiRoutes("instagram")
    mocks.findCapiIntegration.mockResolvedValue({
      ...integration,
      igId: "ig-1",
      type: "instagram",
    })

    await expect(
      call(instagram.connectCustomCapi as AnyProcedure, validInput, {
        context: {
          headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
        },
      }),
    ).rejects.toMatchObject({ code: "channelUnsupported", status: 422 })
    expect(mocks.getDataset).not.toHaveBeenCalled()
  })

  test("the route is exempt from idempotency replay on every channel, so no fingerprint of the credential is kept", () => {
    for (const channel of ["whatsapp", "messenger", "instagram"] as const) {
      const route = (
        createCapiRoutes(channel).connectCustomCapi as unknown as {
          "~orpc": { route: { path: string } }
        }
      )["~orpc"].route
      expect(IDEMPOTENCY_EXEMPT_PATHS.has(route.path)).toBe(true)
    }
  })
})

describe("custom connection: what is stored", () => {
  test("Meta refusing the pair is invalidToken and stores nothing", async () => {
    mocks.getDataset.mockRejectedValue(
      new Error(`(#190) Invalid OAuth access token ${TOKEN}`),
    )

    const error = await invoke(validInput).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: "invalidToken", status: 422 })
    expect(mocks.connectRepo).not.toHaveBeenCalled()
    expect(mocks.encryptObject).not.toHaveBeenCalled()
  })

  test("the browser action and the public route store the same state; only the actor stamp differs", async () => {
    await invoke(validInput)
    const apiWrite = mocks.connectRepo.mock.calls[0]
    mocks.connectRepo.mockClear()

    const action = connectCustomCapiAction as unknown as (args: {
      parsedInput: {
        channel: "messenger"
        datasetId: string
        accessToken: string
      }
      bindArgsParsedInputs: readonly [string, string]
      ctx: { user: { id: string } }
    }) => Promise<unknown>
    await action({
      parsedInput: {
        channel: "messenger",
        datasetId: DATASET_ID,
        accessToken: TOKEN,
      },
      bindArgsParsedInputs: ["ws-1", "9"],
      ctx: { user: { id: "user-1" } },
    })
    const browserWrite = mocks.connectRepo.mock.calls[0]

    expect(apiWrite?.[0]).toEqual({
      id: "9",
      workspaceId: "ws-1",
      datasetId: DATASET_ID,
      capiAccessToken: { encrypted: true },
      capiSettingsUpdatedById: null,
      capiConnectionMethod: "customDataset",
    })
    expect(browserWrite?.[0]).toEqual({
      ...apiWrite?.[0],
      capiSettingsUpdatedById: "user-1",
    })
    expect(mocks.assertSuperAdmin).toHaveBeenCalledWith("ws-1")
    expect(mocks.encryptObject).toHaveBeenCalledTimes(2)
    expect(mocks.encryptObject).toHaveBeenCalledWith({ accessToken: TOKEN })
  })

  test("the audit trail names the API token and the destination, never the credential", async () => {
    await invoke(validInput)

    const [record] = mocks.audit.mock.calls[0] ?? []
    expect(record.detail).toContain("via api-token:token-1")
    expect(record.detail).toContain("messenger integration #9")
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(TOKEN)
  })
})

describe("custom connection: rate limit", () => {
  test("a spent budget is rateLimited with Retry-After, before Meta is asked", async () => {
    mocks.checkApiRateLimit.mockResolvedValue({ limited: true, retryAfter: 42 })
    const resHeaders = new Headers()

    await expect(invoke(validInput, resHeaders)).rejects.toMatchObject({
      code: "rateLimited",
      status: 429,
    })
    expect(resHeaders.get("Retry-After")).toBe("42")
    expect(mocks.getDataset).not.toHaveBeenCalled()
    expect(mocks.connectRepo).not.toHaveBeenCalled()
  })

  test("the budget is per workspace and shared by the browser form and the API", async () => {
    await invoke(validInput)
    const action = connectCustomCapiAction as unknown as (args: {
      parsedInput: {
        channel: "messenger"
        datasetId: string
        accessToken: string
      }
      bindArgsParsedInputs: readonly [string, string]
      ctx: { user: { id: string } }
    }) => Promise<unknown>
    await action({
      parsedInput: {
        channel: "messenger",
        datasetId: DATASET_ID,
        accessToken: TOKEN,
      },
      bindArgsParsedInputs: ["ws-1", "9"],
      ctx: { user: { id: "user-1" } },
    })

    expect(mocks.checkApiRateLimit).toHaveBeenCalledTimes(2)
    for (const [attempt] of mocks.checkApiRateLimit.mock.calls) {
      expect(attempt).toMatchObject({
        scope: "capi-custom-connection-rate-limit",
        key: "ws-1",
      })
    }
  })

  test("a refused scope or channel never spends the budget", async () => {
    mocks.findCapiIntegration.mockResolvedValue(null)

    await invoke(validInput).catch(() => undefined)
    mocks.findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["ads"], "read_only"),
    )
    await invoke(validInput).catch(() => undefined)

    expect(mocks.checkApiRateLimit).not.toHaveBeenCalled()
  })
})

describe("custom connection: the browser's own words", () => {
  const messages = {
    notFound: "t:notFound",
    invalidToken: "t:invalidToken",
    channelUnsupported: "t:channelUnsupported",
    rateLimited: "t:rateLimited",
  }
  const browser = (overrides: Record<string, unknown> = {}) =>
    connectCustomCapiFor({
      channel: "messenger",
      workspaceId: "ws-1",
      integrationId: "9",
      datasetId: DATASET_ID,
      accessToken: TOKEN,
      actor: { userId: "user-1" },
      spendBudget: customConnectionBudget("ws-1"),
      messages,
      ...overrides,
    })

  test.each([
    [
      "a spent budget",
      () =>
        mocks.checkApiRateLimit.mockResolvedValue({
          limited: true,
          retryAfter: 5,
        }),
      "rateLimited",
    ],
    [
      "a refused pair",
      () => mocks.getDataset.mockRejectedValue(new Error("no")),
      "invalidToken",
    ],
    [
      "a write that matched no row",
      () => mocks.connectRepo.mockResolvedValue(null),
      "notFound",
    ],
  ])("%s is shown translated, keeping its code", async (_label, arrange, code) => {
    arrange()

    await expect(browser()).rejects.toMatchObject({
      code,
      message: `t:${code}`,
    })
  })

  test("an Instagram Business Login channel is shown translated as channelUnsupported", async () => {
    mocks.findCapiIntegration.mockResolvedValue({
      ...integration,
      igId: "ig-1",
      type: "instagram",
    })

    await expect(browser({ channel: "instagram" })).rejects.toMatchObject({
      code: "channelUnsupported",
      message: "t:channelUnsupported",
    })
  })

  test("without translations the API's stable English stays", async () => {
    mocks.checkApiRateLimit.mockResolvedValue({ limited: true, retryAfter: 5 })

    await expect(browser({ messages: undefined })).rejects.toMatchObject({
      code: "rateLimited",
      message: expect.stringContaining("Too many attempts"),
    })
  })
})

describe("custom connection: the access token never leaves", () => {
  test("a request refused by validation does not log, return or trace the token", async () => {
    const spans = captureSpans()

    const error = await invoke({ ...validInput, datasetId: "" }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ status: 422 })
    expect(JSON.stringify(error)).not.toContain(TOKEN)
    expect(loggedErrors()).not.toContain(TOKEN)
    expect(JSON.stringify(spans)).not.toContain(TOKEN)
    // The validation failure was logged at all: the check above is not vacuous.
    expect(mocks.logger.warn).toHaveBeenCalled()
  })

  test("a token Meta refuses is not in the error, the logs or the trace, even when Meta echoes it", async () => {
    mocks.getDataset.mockRejectedValue(
      new Error(
        `GET https://graph.facebook.com/v22.0/${DATASET_ID}?access_token=${TOKEN} failed: Bearer ${TOKEN}`,
      ),
    )
    const spans = captureSpans()

    const error = await invoke(validInput).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: "invalidToken" })
    expect(JSON.stringify(error)).not.toContain(TOKEN)
    expect(
      JSON.stringify(Object.getOwnPropertyNames(error as object)),
    ).not.toContain(TOKEN)
    expect((error as { cause?: unknown }).cause).toBeUndefined()
    expect(loggedErrors()).not.toContain(TOKEN)
    expect(JSON.stringify(spans)).not.toContain(TOKEN)
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(TOKEN)
  })

  test("a successful connection leaves no trace of the token in logs, spans or audit", async () => {
    const spans = captureSpans()

    await invoke(validInput)

    expect(loggedErrors()).not.toContain(TOKEN)
    expect(JSON.stringify(spans)).not.toContain(TOKEN)
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(TOKEN)
  })

  test("the HTTP access log of a request carries the route and status, not the body or headers", async () => {
    const interceptor = createTimingInterceptor("test")

    await interceptor({
      request: {
        method: "PUT",
        url: new URL(
          "https://builder.test/v1/messenger-channels/9/capi/custom-connection",
        ),
      },
      next: async () =>
        ({
          matched: true,
          response: { status: 200, headers: {}, body: undefined },
        }) as never,
    })

    expect(mocks.logger.info).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(mocks.logger.info.mock.calls)).not.toContain(TOKEN)
    expect(Object.keys(mocks.logger.info.mock.calls[0]?.[0])).toEqual([
      "label",
      "method",
      "path",
      "status",
      "durationMs",
    ])
  })
})

/** A tracer that records every attribute and exception a span receives. */
function captureSpans(): unknown[] {
  const spans: unknown[] = []
  const makeSpan = (name: string) => {
    const span = {
      name,
      attributes: {} as Record<string, unknown>,
      exceptions: [] as unknown[],
      status: undefined as unknown,
      setAttribute(key: string, value: unknown) {
        span.attributes[key] = value
        return span
      },
      recordException(exception: unknown) {
        span.exceptions.push(exception)
      },
      setStatus(status: unknown) {
        span.status = status
        return span
      },
      end: () => undefined,
      spanContext: () => ({}),
    }
    spans.push(span)
    return span
  }
  const tracer = {
    startSpan: makeSpan,
    startActiveSpan: (name: string, ...rest: unknown[]) => {
      const callback = rest.at(-1) as (span: unknown) => unknown
      return callback(makeSpan(name))
    },
  }
  setGlobalOtelConfig({ tracer })
  return spans
}
