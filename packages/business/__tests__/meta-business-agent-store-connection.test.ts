import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaConnector,
  metaFailure,
  metaTool,
  TARGET,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  listProducts: vi.fn(),
  resolveWorkspaceAppUrl: vi.fn(),
  enqueueCleanup: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  lockBusy: new Set<string>(),
  lockedKeys: [] as string[],
  rows: [] as ExternalAgentConnectorModel[],
}))

class FakeLockAcquisitionError extends Error {
  readonly key: string

  constructor(key: string) {
    super("lock")
    this.key = key
  }
}

vi.mock("@chatbotx.io/redis", () => ({
  withCache: async (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: (tags: string[]) => mocks.invalidateCacheByTags(tags),
  distributedLock: {
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      mocks.lockedKeys.push(key)
      if (mocks.lockBusy.has(key)) {
        throw new FakeLockAcquisitionError(key)
      }
      return await fn()
    },
  },
  isLockAcquisitionError: (error: unknown, key?: string) =>
    error instanceof FakeLockAcquisitionError &&
    (key === undefined || error.key === key),
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/webshop/service", () => ({
  webshopService: { listProducts: mocks.listProducts },
}))
vi.mock("../src/platform/settings", () => ({
  resolveWorkspaceAppUrl: mocks.resolveWorkspaceAppUrl,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: mocks.enqueueCleanup,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  isUniqueViolationError: () => false,
}))

// A compare-and-set store with the repository's semantics, so the real
// connector service (and its transition rules) runs under the connect flow.
vi.mock("@chatbotx.io/database/repositories", () => ({
  externalAgentConnectorRepository: {
    insertPending: (input: Partial<ExternalAgentConnectorModel>) => {
      const created = {
        id: `connector-${mocks.rows.length + 1}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        externalConnectorId: null,
        status: "pending",
        attemptRevision: 0,
        connectedAt: null,
        lastVerifiedAt: null,
        lastFailedAt: null,
        lastErrorCode: null,
        ...input,
      } as ExternalAgentConnectorModel
      mocks.rows.push(created)
      return Promise.resolve(created)
    },
    findByInbox: () => Promise.resolve(mocks.rows[0] ?? null),
    findById: (id: string) =>
      Promise.resolve(mocks.rows.find((found) => found.id === id) ?? null),
    findActiveByTokenHash: () => Promise.resolve(null),
    transition: ({
      from,
      patch,
    }: {
      from: ExternalAgentConnectorModel
      patch: Partial<ExternalAgentConnectorModel>
    }) => {
      const index = mocks.rows.findIndex(
        (found) =>
          found.id === from.id &&
          found.status === from.status &&
          found.attemptRevision === from.attemptRevision,
      )
      if (index < 0) {
        return Promise.resolve(null)
      }
      const updated = {
        ...mocks.rows[index],
        ...patch,
        updatedAt: new Date(),
      } as ExternalAgentConnectorModel
      mocks.rows[index] = updated
      return Promise.resolve(updated)
    },
    deleteAtVersion: (from: ExternalAgentConnectorModel) => {
      const before = mocks.rows.length
      mocks.rows = mocks.rows.filter(
        (found) =>
          !(
            found.id === from.id &&
            found.status === from.status &&
            found.attemptRevision === from.attemptRevision
          ),
      )
      return Promise.resolve(mocks.rows.length < before)
    },
  },
}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)
const { META_BUSINESS_AGENT_ERROR_CODES } = await import(
  "../src/meta-business-agent/errors"
)
const { STORE_TOOL_DEFINITIONS } = await import(
  "../src/meta-business-agent/store-tools"
)
const { hashToken } = await import("../src/workspace-api-token/credentials")

const APP_URL = "https://app.example.com"
const SMOKE_TOOL = "get_store_info"

const gateway = createFakeGateway()
const enqueueCleanup = mocks.enqueueCleanup
const request = {
  workspaceId: WORKSPACE_ID,
  inboxId: INBOX_ID,
  gateway,
  enqueueCleanup,
}

const row = () => mocks.rows[0]

const ownTools = () =>
  STORE_TOOL_DEFINITIONS.map((definition) =>
    metaTool(definition.name, {
      request_definition: definition.request_definition,
    }),
  )

/** Meta accepts everything: a fresh connector, tools created on request, a passing smoke test. */
const arrangeHappyMeta = () => {
  gateway.createConnector.mockResolvedValue(
    metaConnector({ base_url: APP_URL }),
  )
  gateway.listConnectorTools.mockResolvedValue([])
  gateway.createConnectorTool.mockImplementation(async (_target, _id, input) =>
    metaTool(input.name),
  )
  gateway.runConnectorTool.mockResolvedValue({
    status: "success",
    output: "{}",
  })
}

const seedRow = (overrides: Partial<ExternalAgentConnectorModel>) => {
  mocks.rows.push({
    id: "connector-seed",
    createdAt: new Date(),
    updatedAt: new Date(),
    workspaceId: WORKSPACE_ID,
    inboxId: INBOX_ID,
    provider: "metaBusinessAgent",
    dataScopes: ["catalog"],
    tokenHash: "old-hash",
    tokenPrefix: "cbx_agt_old0",
    externalConnectorId: null,
    status: "pending",
    attemptRevision: 0,
    connectedAt: null,
    lastVerifiedAt: null,
    lastFailedAt: null,
    lastErrorCode: null,
    ...overrides,
  } as ExternalAgentConnectorModel)
}

const tokenSentToMeta = (): string => {
  const input = gateway.createConnector.mock.calls[0]?.[1]
  return input?.auth_config?.api_key.headers?.[0]?.value ?? ""
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.rows = []
  mocks.lockBusy.clear()
  mocks.lockedKeys.length = 0
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.listProducts.mockResolvedValue({ data: [{ id: "p-1" }] })
  mocks.resolveWorkspaceAppUrl.mockResolvedValue(`${APP_URL}/`)
  mocks.invalidateCacheByTags.mockResolvedValue(undefined)
  enqueueCleanup.mockReset()
  enqueueCleanup.mockResolvedValue(undefined)
})

describe("connectStore", () => {
  test("a fresh connect runs every step in order and ends connected with a working token", async () => {
    arrangeHappyMeta()

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection).toMatchObject({ status: "connected", errorCode: null })
    expect(row()).toMatchObject({
      status: "active",
      externalConnectorId: "remote-1",
    })
    expect(gateway.createConnector).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        name: "store_catalog",
        base_url: APP_URL,
        auth_type: "API_KEY",
      }),
    )
    // The token Meta stores is the one whose hash the row keeps.
    expect(await hashToken(tokenSentToMeta())).toBe(row()?.tokenHash)
    expect(gateway.createConnectorTool).toHaveBeenCalledTimes(
      STORE_TOOL_DEFINITIONS.length,
    )
    expect(gateway.runConnectorTool).toHaveBeenCalledWith(
      TARGET,
      "remote-1",
      `tool-${SMOKE_TOOL}`,
    )
    expect(mocks.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:store-connection`,
    )
    expect(mocks.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("a store with no product is refused before anything is created", async () => {
    mocks.listProducts.mockResolvedValue({ data: [] })

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.storeEmpty,
    })
    expect(mocks.rows).toHaveLength(0)
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test.each([
    [
      "an http app url",
      () =>
        mocks.resolveWorkspaceAppUrl.mockResolvedValue(
          "http://app.example.com",
        ),
    ],
    [
      "a private IP literal",
      () => mocks.resolveWorkspaceAppUrl.mockResolvedValue("https://10.0.0.5"),
    ],
    [
      "a loopback address",
      () =>
        mocks.resolveWorkspaceAppUrl.mockResolvedValue(
          "https://127.0.0.1:3000",
        ),
    ],
    [
      "localhost",
      () => mocks.resolveWorkspaceAppUrl.mockResolvedValue("https://localhost"),
    ],
  ])("%s ends failed/invalidAppUrl without a Meta call", async (_name, arrange) => {
    arrange()

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({
      status: "failed",
      errorCode: "invalidAppUrl",
    })
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("a public https host needs no DNS lookup, so a failing resolver cannot make it invalid", async () => {
    arrangeHappyMeta()
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("DNS over HTTPS unreachable"))

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({ status: "connected" })
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  test("a connector that is active and intact is only verified: no create, no new token", async () => {
    const activatedAt = new Date("2026-01-01T00:00:00Z")
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      tokenHash: "kept",
      connectedAt: activatedAt,
      lastVerifiedAt: activatedAt,
    })
    gateway.getConnector.mockResolvedValue(metaConnector({ base_url: APP_URL }))
    gateway.listConnectorTools.mockResolvedValue(ownTools())

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(gateway.createConnector).not.toHaveBeenCalled()
    expect(gateway.runConnectorTool).not.toHaveBeenCalled()
    expect(row()).toMatchObject({ tokenHash: "kept", attemptRevision: 0 })
    expect(row()?.lastVerifiedAt?.getTime()).toBeGreaterThan(
      activatedAt.getTime(),
    )
  })

  describe("an attempt that died after activation, before its smoke test", () => {
    const seedUnverified = () =>
      seedRow({
        status: "active",
        externalConnectorId: "remote-1",
        tokenHash: "kept",
        connectedAt: new Date("2026-01-01T00:00:00Z"),
        lastVerifiedAt: null,
      })
    const arrangeIntactRemote = () => {
      gateway.getConnector.mockResolvedValue(
        metaConnector({ base_url: APP_URL }),
      )
      gateway.listConnectorTools.mockResolvedValue(ownTools())
    }

    test("the reconnect runs the smoke test and, once it passes, verifies the row", async () => {
      seedUnverified()
      arrangeIntactRemote()
      gateway.runConnectorTool.mockResolvedValue({
        status: "success",
        output: "{}",
      })

      const connection = await metaBusinessAgentService.connectStore(request)

      expect(connection.status).toBe("connected")
      expect(gateway.runConnectorTool).toHaveBeenCalledWith(
        TARGET,
        "remote-1",
        `tool-${SMOKE_TOOL}`,
      )
      expect(row()?.lastVerifiedAt).toBeInstanceOf(Date)
      expect(row()).toMatchObject({ tokenHash: "kept", attemptRevision: 0 })
    })

    test("a failing smoke test ends the connection failed/smokeTestFailed and verifies nothing", async () => {
      seedUnverified()
      arrangeIntactRemote()
      gateway.runConnectorTool.mockResolvedValue({
        status: "error",
        output: "401",
      })

      const connection = await metaBusinessAgentService.connectStore(request)

      expect(connection).toMatchObject({
        status: "failed",
        errorCode: "smokeTestFailed",
      })
      expect(row()).toMatchObject({ status: "failed", lastVerifiedAt: null })
    })

    test("a row verified before a later activation is unverified again", async () => {
      seedRow({
        status: "active",
        externalConnectorId: "remote-1",
        connectedAt: new Date("2026-02-01T00:00:00Z"),
        lastVerifiedAt: new Date("2026-01-01T00:00:00Z"),
      })
      arrangeIntactRemote()
      gateway.runConnectorTool.mockResolvedValue({
        status: "success",
        output: "{}",
      })

      await metaBusinessAgentService.connectStore(request)

      expect(gateway.runConnectorTool).toHaveBeenCalledTimes(1)
    })
  })

  test("a fresh connect whose smoke test fails never stamps the row verified", async () => {
    arrangeHappyMeta()
    gateway.runConnectorTool.mockResolvedValue({
      status: "error",
      output: "401",
    })

    await metaBusinessAgentService.connectStore(request)

    expect(row()).toMatchObject({ status: "failed", lastVerifiedAt: null })
  })

  test.each([
    [
      "the remote connector is gone",
      () =>
        gateway.getConnector.mockRejectedValue(
          metaFailure("notFound", { httpStatusCode: 404 }),
        ),
    ],
    [
      "a tool is missing",
      () => {
        gateway.getConnector.mockResolvedValue(
          metaConnector({ base_url: APP_URL }),
        )
        gateway.listConnectorTools.mockResolvedValueOnce(ownTools().slice(0, 1))
      },
    ],
    [
      "the remote connector is no longer active",
      () =>
        gateway.getConnector.mockResolvedValue(
          metaConnector({
            connection_status: { status: "ERROR", error_message: "x" },
          }),
        ),
    ],
  ])("active but %s is repaired with a new token (revision + 1)", async (_name, arrange) => {
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      tokenHash: "old",
    })
    arrangeHappyMeta()
    arrange()

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(row()?.attemptRevision).toBe(1)
    expect(row()?.tokenHash).not.toBe("old")
    expect(gateway.createConnector).toHaveBeenCalledTimes(1)
  })

  test("a 404 while deleting our own gone connector counts as deleted", async () => {
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      tokenHash: "old",
    })
    arrangeHappyMeta()
    gateway.getConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({ status: "connected" })
    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
  })

  test.each([
    [
      "a tool lost its query parameter definitions",
      metaConnector({ base_url: APP_URL }),
      () =>
        ownTools().map((tool) =>
          tool.name === "search_products"
            ? {
                ...tool,
                request_definition: {
                  method: "GET" as const,
                  path: tool.request_definition.path,
                },
              }
            : tool,
        ),
    ],
    [
      "the connector's base url changed",
      metaConnector({ base_url: "https://elsewhere.example.com" }),
      ownTools,
    ],
    [
      "the key header prefix changed",
      metaConnector({
        base_url: APP_URL,
        auth_config: {
          api_key: {
            headers: [
              { field_name: "Authorization", value: "*", prefix: "Token " },
            ],
          },
        },
      }),
      ownTools,
    ],
  ])("active but %s: our own connector is deleted and re-provisioned (new token), not refused as foreign", async (_name, remote, tools) => {
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      tokenHash: "old",
    })
    arrangeHappyMeta()
    gateway.getConnector.mockResolvedValue(remote)
    gateway.listConnectorTools.mockResolvedValueOnce(tools())

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection).toMatchObject({ status: "connected", errorCode: null })
    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
    expect(gateway.createConnector).toHaveBeenCalledTimes(1)
    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
    expect(row()?.attemptRevision).toBe(1)
    expect(row()?.tokenHash).not.toBe("old")
  })

  test("the workspace app url changed: the connector made for the old url is replaced and the connection ends connected with the new one", async () => {
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      connectedAt: new Date("2026-01-01T00:00:00Z"),
      lastVerifiedAt: new Date("2026-01-01T00:00:00Z"),
    })
    mocks.resolveWorkspaceAppUrl.mockResolvedValue("https://new.example.com/")
    arrangeHappyMeta()
    gateway.getConnector.mockResolvedValue(metaConnector({ base_url: APP_URL }))
    gateway.listConnectorTools.mockResolvedValueOnce(ownTools())
    gateway.createConnector.mockResolvedValue(
      metaConnector({ base_url: "https://new.example.com" }),
    )

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
    expect(gateway.createConnector).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ base_url: "https://new.example.com" }),
    )
  })

  test("a failed row that recorded our connector deletes it before the new attempt", async () => {
    seedRow({
      status: "failed",
      lastErrorCode: "nameTaken",
      externalConnectorId: "remote-1",
    })
    arrangeHappyMeta()

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({ status: "connected" })
    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
  })

  test("a transient error while verifying is reported, never mistaken for a gone connector", async () => {
    seedRow({ status: "active", externalConnectorId: "remote-1" })
    gateway.getConnector.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
    expect(row()).toMatchObject({ status: "active", attemptRevision: 0 })
  })

  test("a failed connector starts a new attempt", async () => {
    seedRow({
      status: "failed",
      lastErrorCode: "toolSetupFailed",
      attemptRevision: 2,
    })
    arrangeHappyMeta()

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(row()).toMatchObject({ attemptRevision: 3, lastErrorCode: null })
  })

  test("409: an identical connector left by a crashed attempt is adopted and gets the new token", async () => {
    seedRow({ status: "pending", externalConnectorId: null })
    arrangeHappyMeta()
    gateway.createConnector.mockRejectedValue(
      metaFailure("alreadyExists", {
        httpStatusCode: 409,
        detail: "already exists",
      }),
    )
    gateway.listConnectors.mockResolvedValue([
      metaConnector({ base_url: APP_URL }),
    ])
    gateway.upsertConnectorApiKey.mockResolvedValue(
      metaConnector({ base_url: APP_URL }),
    )
    // The crashed attempt had created one tool already; only the others are created now.
    gateway.listConnectorTools.mockResolvedValue(ownTools().slice(0, 1))

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(gateway.upsertConnectorApiKey).toHaveBeenCalledTimes(1)
    const sent = gateway.upsertConnectorApiKey.mock.calls[0]?.[2].headers?.[0]
    expect(await hashToken(sent?.value ?? "")).toBe(row()?.tokenHash)
    expect(gateway.createConnectorTool).toHaveBeenCalledTimes(
      STORE_TOOL_DEFINITIONS.length - 1,
    )
  })

  test.each([
    [
      "a different base url",
      metaConnector({ base_url: "https://elsewhere.example.com" }),
      [],
    ],
    [
      "a tool that is not ours",
      metaConnector({ base_url: APP_URL }),
      [metaTool("delete_everything")],
    ],
    [
      "one of our tools without its parameter definitions",
      metaConnector({ base_url: APP_URL }),
      [
        metaTool("get_product", {
          request_definition: {
            method: "GET",
            path: "/api/external-agent/v1/products/{productId}",
          },
        }),
      ],
    ],
  ])("409 with %s is never adopted: failed/nameTaken and the foreign key is untouched", async (_name, existing, tools) => {
    arrangeHappyMeta()
    gateway.createConnector.mockRejectedValue(
      metaFailure("alreadyExists", {
        httpStatusCode: 409,
        detail: "already exists",
      }),
    )
    gateway.listConnectors.mockResolvedValue([existing])
    gateway.listConnectorTools.mockResolvedValue(tools)

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({
      status: "failed",
      errorCode: "nameTaken",
    })
    expect(gateway.upsertConnectorApiKey).not.toHaveBeenCalled()
  })

  test("409 for a name the list does not show is nameTaken", async () => {
    arrangeHappyMeta()
    gateway.createConnector.mockRejectedValue(
      metaFailure("alreadyExists", {
        httpStatusCode: 409,
        detail: "already exists",
      }),
    )
    gateway.listConnectors.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({ errorCode: "nameTaken" })
  })

  test("a tool that cannot be created ends failed/toolSetupFailed", async () => {
    arrangeHappyMeta()
    gateway.createConnectorTool.mockRejectedValue(metaFailure("invalidRequest"))

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({
      status: "failed",
      errorCode: "toolSetupFailed",
    })
  })

  test.each([
    [
      "an error status",
      () =>
        gateway.runConnectorTool.mockResolvedValue({
          status: "error",
          output: "401",
        }),
    ],
    [
      "a rejected tool call",
      () =>
        gateway.runConnectorTool.mockRejectedValue(
          metaFailure("invalidRequest"),
        ),
    ],
  ])("a smoke test with %s ends failed/smokeTestFailed and the token stops authenticating", async (_name, arrange) => {
    arrangeHappyMeta()
    arrange()

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({
      status: "failed",
      errorCode: "smokeTestFailed",
    })
    expect(row()?.status).toBe("failed")
  })

  test("Meta being down while creating the connector ends failed/providerUnavailable", async () => {
    arrangeHappyMeta()
    gateway.createConnector.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).resolves.toMatchObject({
      status: "failed",
      errorCode: "providerUnavailable",
    })
  })

  test("a business-account problem marks the attempt failed but is reported as the error it is", async () => {
    arrangeHappyMeta()
    gateway.createConnector.mockRejectedValue(
      metaFailure("termsRequired", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.termsRequired,
    })
    expect(row()).toMatchObject({
      status: "failed",
      lastErrorCode: "providerRejected",
    })
  })

  test("a competing attempt that moved the row is the declared conflict, not a connector error", async () => {
    arrangeHappyMeta()
    gateway.createConnector.mockImplementation(() => {
      mocks.rows[0] = { ...mocks.rows[0], attemptRevision: 99 }
      return Promise.resolve(metaConnector())
    })

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.conflict,
      httpStatusCode: 409,
    })
  })

  test("a crash between steps leaves a resumable pending row; the next connect finishes it", async () => {
    arrangeHappyMeta()
    gateway.listConnectorTools.mockRejectedValueOnce(new Error("process died"))

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toThrow("process died")
    expect(row()).toMatchObject({
      status: "pending",
      externalConnectorId: "remote-1",
    })

    // Second run: Meta already has our connector (409), it is adopted, the rest completes.
    gateway.createConnector.mockRejectedValue(
      metaFailure("alreadyExists", {
        httpStatusCode: 409,
        detail: "already exists",
      }),
    )
    gateway.listConnectors.mockResolvedValue([
      metaConnector({ base_url: APP_URL }),
    ])
    gateway.upsertConnectorApiKey.mockResolvedValue(
      metaConnector({ base_url: APP_URL }),
    )
    gateway.listConnectorTools.mockResolvedValue([])

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(connection.status).toBe("connected")
    expect(row()?.attemptRevision).toBe(1)
  })

  test("a revoking connector is finished first (remote delete, row delete), then a fresh one is issued", async () => {
    seedRow({
      status: "revoking",
      externalConnectorId: "remote-old",
      tokenHash: "dead",
    })
    arrangeHappyMeta()
    gateway.deleteConnector.mockResolvedValue(undefined)

    const connection = await metaBusinessAgentService.connectStore(request)

    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-old")
    expect(connection.status).toBe("connected")
    expect(mocks.rows).toHaveLength(1)
    expect(row()?.id).not.toBe("connector-seed")
  })

  test("a revoking connector whose remote delete fails blocks the connect and queues the cleanup", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-old" })
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    })
    expect(enqueueCleanup).toHaveBeenCalledWith({
      connectorId: "connector-seed",
      attemptRevision: 0,
    })
    expect(gateway.createConnector).not.toHaveBeenCalled()
  })

  test("a connect that cannot get the store-connection lock is busy", async () => {
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:store-connection`)

    await expect(
      metaBusinessAgentService.connectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
    })
    expect(mocks.rows).toHaveLength(0)
  })
})

describe("disconnectStore", () => {
  test("revokes at once, deletes the remote connector, then the row", async () => {
    seedRow({ status: "active", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockResolvedValue(undefined)

    await metaBusinessAgentService.disconnectStore(request)

    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
    expect(mocks.rows).toHaveLength(0)
  })

  test("a remote connector that is already gone (404) still ends with the row deleted", async () => {
    seedRow({ status: "active", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await metaBusinessAgentService.disconnectStore(request)

    expect(mocks.rows).toHaveLength(0)
  })

  test("a row that never reached Meta is deleted without a Meta call", async () => {
    seedRow({ status: "failed", externalConnectorId: null })

    await metaBusinessAgentService.disconnectStore(request)

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(mocks.rows).toHaveLength(0)
  })

  test("any other Meta failure keeps the row revoking (token already dead) and queues the cleanup", async () => {
    seedRow({
      status: "active",
      externalConnectorId: "remote-1",
      attemptRevision: 4,
    })
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(
      metaBusinessAgentService.disconnectStore(request),
    ).resolves.toBeUndefined()

    expect(row()).toMatchObject({
      status: "revoking",
      externalConnectorId: "remote-1",
    })
    expect(enqueueCleanup).toHaveBeenCalledWith({
      connectorId: "connector-seed",
      attemptRevision: 4,
    })
  })

  test("after the channel was disconnected (no target) the token is still revoked, locally and without a Meta call", async () => {
    seedRow({ status: "active", externalConnectorId: "remote-1" })
    mocks.findIntegration.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.disconnectStore(request),
    ).resolves.toBeUndefined()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(mocks.rows).toHaveLength(0)
  })

  test("an inbox that is not the workspace's stays not found, even with no target", async () => {
    mocks.findInbox.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.disconnectStore(request),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("nothing connected is a no-op", async () => {
    await expect(
      metaBusinessAgentService.disconnectStore(request),
    ).resolves.toBeUndefined()
    expect(gateway.deleteConnector).not.toHaveBeenCalled()
  })

  test("a disconnect that cannot get the lock is busy", async () => {
    seedRow({ status: "active" })
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:store-connection`)

    await expect(
      metaBusinessAgentService.disconnectStore(request),
    ).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
    })
    expect(row()?.status).toBe("active")
  })
})

describe("getStoreConnection", () => {
  test("a channel Meta's agent does not cover is not found, like the other reads", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "telegram" })

    await expect(
      metaBusinessAgentService.getStoreConnection(request),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("nothing stored is notConnected", async () => {
    await expect(
      metaBusinessAgentService.getStoreConnection(request),
    ).resolves.toMatchObject({
      status: "notConnected",
    })
  })

  test("never calls Meta; a pending row abandoned for over 15 minutes gets its cleanup queued", async () => {
    seedRow({
      status: "pending",
      updatedAt: new Date(Date.now() - 16 * 60 * 1000),
    })

    const connection =
      await metaBusinessAgentService.getStoreConnection(request)

    expect(connection.status).toBe("connecting")
    expect(enqueueCleanup).toHaveBeenCalledWith({
      connectorId: "connector-seed",
      attemptRevision: 0,
    })
    expect(gateway.getConnector).not.toHaveBeenCalled()
  })

  test("a revoking row whose cleanup ran out of attempts gets it queued again (a fresh job: the failed one was removed)", async () => {
    seedRow({
      status: "revoking",
      attemptRevision: 2,
      updatedAt: new Date(Date.now() - 16 * 60 * 1000),
    })

    const connection =
      await metaBusinessAgentService.getStoreConnection(request)

    expect(connection.status).toBe("disconnecting")
    expect(enqueueCleanup).toHaveBeenCalledWith({
      connectorId: "connector-seed",
      attemptRevision: 2,
    })
  })

  test("a revoking row still inside its cleanup job's window queues nothing", async () => {
    seedRow({ status: "revoking" })

    await metaBusinessAgentService.getStoreConnection(request)

    expect(enqueueCleanup).not.toHaveBeenCalled()
  })

  test("a fresh pending row queues nothing", async () => {
    seedRow({ status: "pending" })

    await metaBusinessAgentService.getStoreConnection(request)

    expect(enqueueCleanup).not.toHaveBeenCalled()
  })
})

describe("cleanupStoreConnector (durable cleanup job)", () => {
  const STALE = new Date(Date.now() - 16 * 60 * 1000)
  const cleanup = (attemptRevision = 0, connectorId = "connector-seed") =>
    metaBusinessAgentService.cleanupStoreConnector({
      connectorId,
      attemptRevision,
      gateway,
    })

  test("a revoking row: deletes the remote connector, then the row", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockResolvedValue(undefined)

    await cleanup()

    expect(gateway.deleteConnector).toHaveBeenCalledExactlyOnceWith(
      TARGET,
      "remote-1",
    )
    expect(mocks.rows).toHaveLength(0)
    expect(mocks.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:store-connection`,
    )
  })

  test("a revoking row whose channel was disconnected finishes locally instead of failing on every retry", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    mocks.findIntegration.mockResolvedValue(null)

    await expect(cleanup()).resolves.toBeUndefined()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(mocks.rows).toHaveLength(0)
  })

  test("a remote connector already gone (404) still deletes the row", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await cleanup()

    expect(mocks.rows).toHaveLength(0)
  })

  test("any other Meta failure throws so the queue retries, and the row stays revoking", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )

    await expect(cleanup()).rejects.toMatchObject({ code: "unavailable" })

    expect(row()?.status).toBe("revoking")
    // The job itself retries: it never queues another job under its own id.
    expect(enqueueCleanup).not.toHaveBeenCalled()
  })

  test("a revoking row that never reached Meta is deleted without a Meta call", async () => {
    seedRow({ status: "revoking", externalConnectorId: null })

    await cleanup()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(mocks.rows).toHaveLength(0)
  })

  test("a stale pending row: deletes the remote connector and marks the attempt failed (row kept, token still inert)", async () => {
    seedRow({
      status: "pending",
      externalConnectorId: "remote-1",
      updatedAt: STALE,
    })
    gateway.deleteConnector.mockResolvedValue(undefined)

    await cleanup()

    expect(gateway.deleteConnector).toHaveBeenCalledWith(TARGET, "remote-1")
    expect(row()).toMatchObject({
      status: "failed",
      lastErrorCode: "providerUnavailable",
      attemptRevision: 0,
    })
  })

  test("a stale pending row with no remote connector is only marked failed", async () => {
    seedRow({ status: "pending", updatedAt: STALE })

    await cleanup()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(row()?.status).toBe("failed")
  })

  test.each([
    ["a fresh pending row (a connect may be running)", { status: "pending" }],
    ["an active connector", { status: "active" }],
    ["a failed connector", { status: "failed" }],
  ] as const)("%s: nothing to clean", async (_label, overrides) => {
    seedRow({ externalConnectorId: "remote-1", ...overrides })

    await cleanup()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(row()?.status).toBe(overrides.status)
  })

  test("a missing row is a no-op (already cleaned)", async () => {
    await cleanup(0, "gone")

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(mocks.lockedKeys).toHaveLength(0)
  })

  test("a newer attempt owns the row: the job for the old revision does nothing", async () => {
    seedRow({
      status: "revoking",
      externalConnectorId: "remote-1",
      attemptRevision: 3,
    })

    await cleanup(2)

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
    expect(row()?.status).toBe("revoking")
  })

  test("a row that moved between the read and the compare-and-set is skipped, not an error", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    gateway.deleteConnector.mockImplementation(() => {
      // A concurrent disconnect finished the revoke first.
      mocks.rows = []
      return Promise.resolve()
    })

    await expect(cleanup()).resolves.toBeUndefined()
  })

  test("a row without an inbox is not a Meta connector: nothing happens", async () => {
    seedRow({ status: "revoking", inboxId: null, externalConnectorId: "r" })

    await cleanup()

    expect(gateway.deleteConnector).not.toHaveBeenCalled()
  })

  test("the store-connection lock being busy throws so the queue retries", async () => {
    seedRow({ status: "revoking", externalConnectorId: "remote-1" })
    mocks.lockBusy.add(`meta-business-agent:${INBOX_ID}:store-connection`)

    await expect(cleanup()).rejects.toMatchObject({
      code: META_BUSINESS_AGENT_ERROR_CODES.busy,
    })
    expect(gateway.deleteConnector).not.toHaveBeenCalled()
  })

  test("the cached overview is dropped after the cleanup", async () => {
    seedRow({ status: "revoking", externalConnectorId: null })

    await cleanup()

    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `meta-business-agent:${INBOX_ID}`,
    ])
  })
})
