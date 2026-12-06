// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertWorkspaceSuperAdmin: vi.fn(),
  consumeOAuthNonce: vi.fn(),
  takeIntent: vi.fn(),
  findMessenger: vi.fn(),
  findInstagram: vi.fn(),
  connectCapiWithToken: vi.fn(),
  recordConnectFailure: vi.fn(),
  auditRecord: vi.fn(),
  exchangeMessengerCode: vi.fn(),
  exchangeLongLivedToken: vi.fn(),
  getUserPages: vi.fn(),
  exchangeInstagramCode: vi.fn(),
  getPageInstagramAccess: vi.fn(),
  capiDatasetProvisioner: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: mocks.assertWorkspaceSuperAdmin,
}))
vi.mock("@/lib/oauth-state-nonce", () => ({
  consumeOAuthNonce: mocks.consumeOAuthNonce,
}))
vi.mock("@/features/meta-conversions/lib/bulk-connect-intent", () => ({
  bulkConnectIntentStore: { take: mocks.takeIntent },
}))
vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: { findByIdForWorkspace: mocks.findMessenger },
  instagramIntegrationService: { findByIdForWorkspace: mocks.findInstagram },
  metaConversionsService: {
    connectCapiWithToken: mocks.connectCapiWithToken,
    recordConnectFailure: mocks.recordConnectFailure,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.auditRecord },
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  exchangeCodeForToken: mocks.exchangeMessengerCode,
  getUserPages: mocks.getUserPages,
}))
vi.mock("@chatbotx.io/integration-messenger/apis/page", () => ({
  exchangeLongLivedToken: mocks.exchangeLongLivedToken,
}))
vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  exchangeCodeForToken: mocks.exchangeInstagramCode,
  getPageInstagramAccess: mocks.getPageInstagramAccess,
}))
vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  getDataset: vi.fn(),
}))
vi.mock("@/features/meta-conversions/lib/provision-capi-dataset", () => ({
  capiDatasetProvisioner: mocks.capiDatasetProvisioner,
}))
vi.mock("@/lib/log", () => ({
  logger: {
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
    error: mocks.loggerError,
    debug: vi.fn(),
  },
}))

const { completeMetaCapiConnect } = await import(
  "@/app/integrations/[...integration]/callback-meta-capi"
)
const { BULK_CONNECT_CONCURRENCY } = await import(
  "@/features/meta-conversions/lib/capi-connect-result"
)

const credentialConfig = {
  clientId: "app-1",
  clientSecret: "secret",
  version: "v25.0",
}
const base = {
  workspaceId: "ws-1",
  userId: "user-1",
  credentialConfig,
  callbackUrl: "https://builder.example.test/integrations/x/callback",
  code: "auth-code",
  request: { ipAddress: "203.0.113.7", userAgent: "vitest" },
}
const bulkState = (channel: "messenger" | "instagram") => ({
  capiChannel: channel,
  nonce: "n-1",
})
const messengerCall = () =>
  completeMetaCapiConnect({
    ...base,
    channel: "messenger",
    state: bulkState("messenger"),
  })
const instagramCall = () =>
  completeMetaCapiConnect({
    ...base,
    channel: "instagram",
    state: bulkState("instagram"),
  })

const intentOf = (
  channel: "messenger" | "instagram",
  integrationIds: string[],
) => ({
  workspaceId: "ws-1",
  userId: "user-1",
  channel,
  integrationIds,
  createdAt: 1,
})

const messengerRows = (ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => [id, { id, workspaceId: "ws-1", pageId: `page-${id}` }]),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertWorkspaceSuperAdmin.mockResolvedValue(undefined)
  mocks.consumeOAuthNonce.mockResolvedValue(true)
  mocks.capiDatasetProvisioner.mockReturnValue(vi.fn())
  mocks.connectCapiWithToken.mockResolvedValue({})
  mocks.recordConnectFailure.mockResolvedValue(true)
  mocks.exchangeMessengerCode.mockResolvedValue("short-user-token")
  mocks.exchangeLongLivedToken.mockImplementation(
    async (_config: unknown, token: string) => `long:${token}`,
  )
  mocks.exchangeInstagramCode.mockResolvedValue("long-user-token")
})

const useMessengerBatch = (ids: string[], pageIds = ids) => {
  const rows = messengerRows(ids)
  mocks.takeIntent.mockResolvedValue(intentOf("messenger", ids))
  mocks.findMessenger.mockImplementation(
    async ({ id, workspaceId }: { id: string; workspaceId: string }) =>
      workspaceId === "ws-1" ? (rows[id] ?? null) : null,
  )
  mocks.getUserPages.mockResolvedValue({
    pages: pageIds.map((id) => ({
      id: `page-${id}`,
      access_token: `page-token-${id}`,
    })),
    bmLookupFailed: false,
  })
}

describe("bulk Conversions API connect — Messenger", () => {
  test("exchanges the code once and lists the user's Pages once for every integration", async () => {
    useMessengerBatch(["1", "2", "3", "4", "5"])

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 5,
      failed: 0,
    })

    expect(mocks.exchangeMessengerCode).toHaveBeenCalledTimes(1)
    expect(mocks.getUserPages).toHaveBeenCalledTimes(1)
    expect(mocks.connectCapiWithToken).toHaveBeenCalledTimes(5)
    const stored = mocks.connectCapiWithToken.mock.calls.map(
      ([input]) => input.accessToken,
    )
    expect(stored.sort()).toEqual(
      ["1", "2", "3", "4", "5"].map((id) => `long:page-token-${id}`),
    )
    expect(mocks.connectCapiWithToken.mock.calls[0]?.[0]).toMatchObject({
      channel: "messenger",
      capiSettingsUpdatedById: "user-1",
    })
  })

  test("writes one audit entry per connected integration", async () => {
    useMessengerBatch(["1", "2"])

    await messengerCall()

    expect(mocks.auditRecord).toHaveBeenCalledTimes(2)
    expect(mocks.auditRecord.mock.calls.map(([entry]) => entry.detail)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("integration 1"),
        expect.stringContaining("integration 2"),
      ]),
    )
  })

  test("a failure never rolls back the others and is persisted for its own integration", async () => {
    useMessengerBatch(["1", "2", "3"], ["1", "3"])
    mocks.connectCapiWithToken.mockImplementation(
      ({ integration }: { integration: { id: string } }) =>
        integration.id === "3"
          ? Promise.reject(new Error("dataset refused"))
          : Promise.resolve({}),
    )

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 1,
      failed: 2,
    })

    expect(mocks.recordConnectFailure).toHaveBeenCalledWith({
      channel: "messenger",
      workspaceId: "ws-1",
      integrationId: "2",
      code: "pageNotFound",
    })
    expect(mocks.recordConnectFailure).toHaveBeenCalledWith({
      channel: "messenger",
      workspaceId: "ws-1",
      integrationId: "3",
      code: "datasetFailed",
    })
    expect(mocks.recordConnectFailure).toHaveBeenCalledTimes(2)
    expect(mocks.auditRecord).toHaveBeenCalledTimes(1)
  })

  test("an integration deleted before the callback is counted failed and never written", async () => {
    useMessengerBatch(["1", "2"])
    mocks.findMessenger.mockImplementation(async ({ id }: { id: string }) =>
      id === "2" ? null : { id, workspaceId: "ws-1", pageId: `page-${id}` },
    )

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 1,
      failed: 1,
    })

    expect(mocks.recordConnectFailure).not.toHaveBeenCalled()
    expect(mocks.connectCapiWithToken).toHaveBeenCalledTimes(1)
  })

  test("a database error while reloading an integration is a failure of its own, logged, and never a deletion", async () => {
    useMessengerBatch(["1", "2"])
    const dbError = new Error("connection terminated")
    mocks.findMessenger.mockImplementation(({ id }: { id: string }) =>
      id === "2"
        ? Promise.reject(dbError)
        : Promise.resolve({ id, workspaceId: "ws-1", pageId: `page-${id}` }),
    )

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 1,
      failed: 1,
    })

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: dbError, integrationId: "2" }),
      expect.stringContaining("reloading an integration failed"),
    )
    expect(mocks.recordConnectFailure).not.toHaveBeenCalled()
  })

  test("a non-Error rejection is logged as an Error, so the logger keeps its message and stack", async () => {
    useMessengerBatch(["1", "2"])
    mocks.findMessenger.mockImplementation(({ id }: { id: string }) =>
      id === "2"
        ? Promise.reject("socket hang up")
        : Promise.resolve({ id, workspaceId: "ws-1", pageId: `page-${id}` }),
    )

    await messengerCall()

    const [fields] = mocks.loggerError.mock.calls.find(
      ([logged]) => logged.integrationId === "2",
    ) ?? [{}]
    expect(fields.err).toBeInstanceOf(Error)
    expect(fields.err.message).toBe("socket hang up")
  })

  test("a failing audit entry or failure record is logged, and does not undo the connect", async () => {
    useMessengerBatch(["1", "2"], ["1"])
    const auditError = new Error("audit down")
    const recordError = new Error("record down")
    mocks.auditRecord.mockRejectedValueOnce(auditError)
    mocks.recordConnectFailure.mockRejectedValueOnce(recordError)

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 1,
      failed: 1,
    })

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: auditError, integrationId: "1" }),
      expect.stringContaining("audit entry or failure record"),
    )
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: recordError, integrationId: "2" }),
      expect.stringContaining("audit entry or failure record"),
    )
  })

  test("reloads every id scoped to the workspace, so a forged id of another workspace is never connected", async () => {
    const rows = messengerRows(["1"])
    mocks.takeIntent.mockResolvedValue(intentOf("messenger", ["1", "666"]))
    mocks.findMessenger.mockImplementation(
      async ({ id, workspaceId }: { id: string; workspaceId: string }) =>
        workspaceId === "ws-1" ? (rows[id] ?? null) : null,
    )
    mocks.getUserPages.mockResolvedValue({
      pages: [
        { id: "page-666", access_token: "foreign-token" },
        { id: "page-1", access_token: "t1" },
      ],
      bmLookupFailed: false,
    })

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 1,
      failed: 1,
    })

    expect(mocks.findMessenger).toHaveBeenCalledWith({
      id: "666",
      workspaceId: "ws-1",
    })
    expect(
      mocks.connectCapiWithToken.mock.calls.map(
        ([input]) => input.integration.id,
      ),
    ).toEqual(["1"])
  })

  test("never exchanges the code when no integration is left", async () => {
    mocks.takeIntent.mockResolvedValue(intentOf("messenger", ["1"]))
    mocks.findMessenger.mockResolvedValue(null)

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 0,
      failed: 1,
    })

    expect(mocks.exchangeMessengerCode).not.toHaveBeenCalled()
  })

  test("a failed code exchange fails every integration with a recorded failure", async () => {
    useMessengerBatch(["1", "2"])
    mocks.exchangeMessengerCode.mockRejectedValue(new Error("code used"))

    await expect(messengerCall()).resolves.toEqual({
      status: "batch",
      connected: 0,
      failed: 2,
    })

    expect(mocks.recordConnectFailure).toHaveBeenCalledTimes(2)
    expect(mocks.recordConnectFailure).toHaveBeenCalledWith(
      expect.objectContaining({ code: "failed" }),
    )
    expect(mocks.getUserPages).not.toHaveBeenCalled()
  })

  test("connects at most BULK_CONNECT_CONCURRENCY integrations at a time", async () => {
    const ids = Array.from({ length: 10 }, (_, index) => String(index + 1))
    useMessengerBatch(ids)
    let running = 0
    let peak = 0
    mocks.connectCapiWithToken.mockImplementation(async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return {}
    })

    await expect(messengerCall()).resolves.toMatchObject({ connected: 10 })

    expect(peak).toBe(BULK_CONNECT_CONCURRENCY)
  })
})

describe("bulk Conversions API connect — Instagram", () => {
  test("exchanges the code once and looks up each account's Page once", async () => {
    const ids = ["1", "2", "3"]
    mocks.takeIntent.mockResolvedValue(intentOf("instagram", ids))
    mocks.findInstagram.mockImplementation(async ({ id }: { id: string }) => ({
      id,
      workspaceId: "ws-1",
      type: "facebook",
      pageId: `page-${id}`,
      igId: `ig-${id}`,
    }))
    mocks.getPageInstagramAccess.mockImplementation(
      async ({ pageId }: { pageId: string }) => ({
        igId: `ig-${pageId.slice("page-".length)}`,
        pageAccessToken: `token-${pageId}`,
      }),
    )

    await expect(instagramCall()).resolves.toEqual({
      status: "batch",
      connected: 3,
      failed: 0,
    })

    expect(mocks.exchangeInstagramCode).toHaveBeenCalledTimes(1)
    expect(mocks.getPageInstagramAccess).toHaveBeenCalledTimes(3)
    expect(mocks.connectCapiWithToken).toHaveBeenCalledTimes(3)
  })

  test("an account whose Page no longer shows it fails with accountNotFound", async () => {
    mocks.takeIntent.mockResolvedValue(intentOf("instagram", ["1"]))
    mocks.findInstagram.mockResolvedValue({
      id: "1",
      workspaceId: "ws-1",
      type: "facebook",
      pageId: "page-1",
      igId: "ig-1",
    })
    mocks.getPageInstagramAccess.mockResolvedValue({
      igId: "someone-else",
      pageAccessToken: "t",
    })

    await expect(instagramCall()).resolves.toMatchObject({ failed: 1 })

    expect(mocks.recordConnectFailure).toHaveBeenCalledWith({
      channel: "instagram",
      workspaceId: "ws-1",
      integrationId: "1",
      code: "accountNotFound",
    })
  })

  test("an Instagram Business Login account is never connected", async () => {
    mocks.takeIntent.mockResolvedValue(intentOf("instagram", ["1"]))
    mocks.findInstagram.mockResolvedValue({ id: "1", type: "instagram" })

    await expect(instagramCall()).resolves.toMatchObject({
      connected: 0,
      failed: 1,
    })

    expect(mocks.exchangeInstagramCode).not.toHaveBeenCalled()
    expect(mocks.connectCapiWithToken).not.toHaveBeenCalled()
  })
})

describe("bulk Conversions API connect — request binding", () => {
  test("a replayed callback finds no intent and answers sessionExpired without any provider call", async () => {
    mocks.takeIntent.mockResolvedValue(null)

    await expect(messengerCall()).resolves.toEqual({
      status: "error",
      reason: "sessionExpired",
    })

    expect(mocks.exchangeMessengerCode).not.toHaveBeenCalled()
    expect(mocks.connectCapiWithToken).not.toHaveBeenCalled()
  })

  test("a nonce that does not match the cookie never reads the intent", async () => {
    mocks.consumeOAuthNonce.mockResolvedValueOnce(false)

    await expect(messengerCall()).resolves.toEqual({
      status: "error",
      reason: "sessionExpired",
    })

    expect(mocks.takeIntent).not.toHaveBeenCalled()
  })

  test.each([
    ["another workspace", { workspaceId: "ws-2" }],
    ["another member", { userId: "user-2" }],
    ["another channel", { channel: "instagram" as const }],
  ])("refuses an intent that belongs to %s", async (_name, override) => {
    useMessengerBatch(["1"])
    mocks.takeIntent.mockResolvedValue({
      ...intentOf("messenger", ["1"]),
      ...override,
    })

    await expect(messengerCall()).resolves.toBe("notFound")

    expect(mocks.exchangeMessengerCode).not.toHaveBeenCalled()
  })

  test("a member who lost super admin mid-flow connects nothing", async () => {
    useMessengerBatch(["1"])
    mocks.assertWorkspaceSuperAdmin.mockRejectedValueOnce(new Error("nope"))

    await expect(messengerCall()).resolves.toBe("notFound")

    expect(mocks.assertWorkspaceSuperAdmin).toHaveBeenCalledWith("ws-1")
    expect(mocks.exchangeMessengerCode).not.toHaveBeenCalled()
    expect(mocks.connectCapiWithToken).not.toHaveBeenCalled()
  })

  test("the user token never reaches the intent, the audit, a recorded failure or a log", async () => {
    useMessengerBatch(["1", "2"], ["1"])

    await messengerCall()

    const observable = JSON.stringify([
      mocks.takeIntent.mock.calls,
      mocks.auditRecord.mock.calls,
      mocks.recordConnectFailure.mock.calls,
      mocks.loggerWarn.mock.calls,
      mocks.loggerInfo.mock.calls,
      mocks.loggerError.mock.calls,
    ])
    expect(observable).not.toContain("short-user-token")
    expect(observable).not.toContain("long:short-user-token")
    expect(observable).not.toContain("page-token")
  })

  test("a single-integration state keeps its own flow and never reads a batch intent", async () => {
    mocks.findMessenger.mockResolvedValue({
      id: "7",
      workspaceId: "ws-1",
      pageId: "page-7",
    })
    mocks.getUserPages.mockResolvedValue({
      pages: [{ id: "page-7", access_token: "t7" }],
      bmLookupFailed: false,
    })

    await expect(
      completeMetaCapiConnect({
        ...base,
        channel: "messenger",
        state: {
          capiChannel: "messenger",
          capiIntegrationId: "7",
          nonce: "n-1",
        },
      }),
    ).resolves.toEqual({ status: "success" })

    expect(mocks.takeIntent).not.toHaveBeenCalled()
  })
})
