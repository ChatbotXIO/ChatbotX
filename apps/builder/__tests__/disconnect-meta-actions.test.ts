// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const txChain = {
    set: vi.fn(),
    where: vi.fn(),
  }
  txChain.set.mockReturnValue(txChain)
  txChain.where.mockResolvedValue(undefined)

  const tx = {
    update: vi.fn(() => txChain),
    delete: vi.fn(() => txChain),
  }

  return {
    auditRecord: vi.fn().mockResolvedValue(undefined),
    coexistTearDownForIntegration: vi.fn().mockResolvedValue(undefined),
    contactScanCancel: vi.fn().mockResolvedValue(undefined),
    contactSyncCancelForInbox: vi.fn().mockResolvedValue(undefined),
    dbTransaction: vi.fn(async (callback: (tx: unknown) => Promise<void>) =>
      callback(tx),
    ),
    connectionStateDisconnect: vi.fn().mockResolvedValue(undefined),
    findOrFail: vi.fn(),
    instagramExists: vi.fn().mockResolvedValue(false),
    metaCapiDeleteByIntegration: vi.fn().mockResolvedValue(undefined),
    loggerWarn: vi.fn(),
    loggerError: vi.fn(),
    messengerDisconnect: vi.fn().mockResolvedValue(undefined),
    messengerDisconnectSafe: vi.fn(() => false),
    messengerExists: vi.fn().mockResolvedValue(false),
    messengerServiceDisconnect: vi.fn(
      (props: {
        id: string
        tx: { delete: (...args: unknown[]) => unknown }
      }) => Promise.resolve(props.tx.delete()),
    ),
    instagramServiceDisconnect: vi.fn(
      (props: {
        id: string
        tx: { delete: (...args: unknown[]) => unknown }
      }) => Promise.resolve(props.tx.delete()),
    ),
    instagramDisconnect: vi.fn().mockResolvedValue(undefined),
    instagramDisconnectChannel: vi.fn().mockResolvedValue(undefined),
    instagramFacebookDisconnect: vi.fn().mockResolvedValue(undefined),
    subscribePageToAppWebhook: vi.fn().mockResolvedValue(undefined),
    tx,
    txChain,
    workspaceFindById: vi.fn(),
  }
})

vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.auditRecord },
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  createPendingRelease: () => ({ current: null }),
  connectionStateService: {
    disconnectInbox: mocks.connectionStateDisconnect,
    releasePendingQuota: vi.fn().mockResolvedValue(undefined),
  },
}))

// The connections package imports these by subpath, which the barrel mock below
// does not intercept.
vi.mock("@chatbotx.io/business/coexist", () => ({
  coexistService: {
    tearDownForIntegration: mocks.coexistTearDownForIntegration,
  },
}))
vi.mock("@chatbotx.io/business/contact-scan", () => ({
  contactScanService: { cancelForIntegration: mocks.contactScanCancel },
}))
vi.mock("@chatbotx.io/business/contact-sync", () => ({
  contactSyncService: { cancelForInbox: mocks.contactSyncCancelForInbox },
}))
vi.mock("@chatbotx.io/business/integration-instagram/service", () => ({
  instagramIntegrationService: {
    existsForPage: mocks.instagramExists,
    findByIdForWorkspace: mocks.findOrFail,
    disconnect: mocks.instagramServiceDisconnect,
    disconnectChannel: mocks.instagramDisconnectChannel,
  },
}))
vi.mock("@chatbotx.io/business/integration-messenger/service", () => ({
  messengerIntegrationService: {
    existsForPage: mocks.messengerExists,
    findByIdForWorkspace: mocks.findOrFail,
    disconnect: mocks.messengerServiceDisconnect,
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  contactSyncService: { cancelForInbox: mocks.contactSyncCancelForInbox },
  coexistService: {
    tearDownForIntegration: mocks.coexistTearDownForIntegration,
  },
  contactScanService: { cancelForIntegration: mocks.contactScanCancel },
  instagramIntegrationService: {
    existsForPage: mocks.instagramExists,
    findByIdForWorkspace: mocks.findOrFail,
    disconnect: mocks.instagramServiceDisconnect,
    disconnectChannel: mocks.instagramDisconnectChannel,
  },
  messengerIntegrationService: {
    existsForPage: mocks.messengerExists,
    findByIdForWorkspace: mocks.findOrFail,
    disconnect: mocks.messengerServiceDisconnect,
  },
  workspaceService: { findById: mocks.workspaceFindById },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.dbTransaction },
  and: vi.fn((...conditions: unknown[]) => ({ conditions })),
  eq: vi.fn((field: unknown, value: unknown) => ({ field, value })),
  findOrFail: mocks.findOrFail,
  inArray: vi.fn((field: unknown, values: unknown[]) => ({ field, values })),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: {
    deleteByIntegration: mocks.metaCapiDeleteByIntegration,
  },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  coexistSyncRunModel: {
    finishedAt: "finishedAt",
    integrationId: "integrationId",
    status: "status",
  },
  integrationInstagramModel: { id: "instagramId" },
  integrationMessengerModel: { id: "messengerId" },
  tagChannelModel: {
    channelType: "channelType",
    integrationId: "tagIntegrationId",
  },
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  integration: { disconnect: mocks.messengerDisconnect },
  isDisconnectSafeError: mocks.messengerDisconnectSafe,
  isRevokedTokenError: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/integration-instagram", () => ({
  isRevokedTokenError: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  isRevokedTokenError: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/integration-messenger/apis/page", () => ({
  subscribePageToAppWebhook: mocks.subscribePageToAppWebhook,
}))

vi.mock("@/features/common/schema", () => ({
  workspaceIdAndIdRequestParams: [],
}))

vi.mock("@/integration", () => ({
  integrations: {
    instagram: { disconnect: mocks.instagramDisconnect },
    instagramFacebook: { disconnect: mocks.instagramFacebookDisconnect },
  },
}))

vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ warn: mocks.loggerWarn, error: mocks.loggerError }),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: mocks.loggerWarn, error: vi.fn() },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClientAllowExpired: {
    bindArgsSchemas: vi.fn(() => ({
      action: vi.fn(),
    })),
  },
}))

const { disconnectMessenger } = await import(
  "../src/features/integration-messenger/actions/disconnect-messenger"
)
const { disconnectInstagram } = await import(
  "../src/features/integration-instagram/actions/disconnect-instagram"
)

const messengerRow = {
  id: "messenger-1",
  inboxId: "inbox-1",
  auth: {
    clientId: "client-1",
    tokens: { accessToken: "page-token" },
    metadata: { pageId: "page-1", version: "v99.0" },
  },
}

const instagramFacebookRow = {
  id: "instagram-1",
  inboxId: "inbox-2",
  type: "facebook",
  auth: {
    clientId: "client-1",
    metadata: { pageId: "page-1", igId: "ig-1", version: "v99.0" },
  },
}

describe("Meta disconnect actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.dbTransaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<void>) => callback(mocks.tx),
    )
    mocks.instagramExists.mockResolvedValue(false)
    mocks.messengerExists.mockResolvedValue(false)
    mocks.messengerDisconnect.mockResolvedValue(undefined)
    mocks.messengerDisconnectSafe.mockReturnValue(false)
    mocks.instagramDisconnect.mockResolvedValue(undefined)
    mocks.instagramFacebookDisconnect.mockResolvedValue(undefined)
    mocks.subscribePageToAppWebhook.mockResolvedValue(undefined)
    mocks.workspaceFindById.mockResolvedValue({
      id: "workspace-1",
      ownerId: "owner-1",
    })
  })

  test("messenger disconnect preserves a shared Instagram page subscription", async () => {
    mocks.findOrFail.mockResolvedValueOnce(messengerRow)
    mocks.instagramExists.mockResolvedValueOnce(true)

    await disconnectMessenger({ workspaceId: "workspace-1", id: "messenger-1" })

    expect(mocks.messengerDisconnect).not.toHaveBeenCalled()
    expect(mocks.subscribePageToAppWebhook).toHaveBeenCalledWith({
      pageId: "page-1",
      accessToken: "page-token",
      version: "v99.0",
      subscribedFields: "general_info",
    })
    expect(mocks.connectionStateDisconnect).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      tx: mocks.tx,
      pendingRelease: { current: null },
    })
  })

  test("messenger disconnect calls the integration when no sibling exists", async () => {
    mocks.findOrFail.mockResolvedValueOnce(messengerRow)

    await disconnectMessenger({ workspaceId: "workspace-1", id: "messenger-1" })

    expect(mocks.messengerDisconnect).toHaveBeenCalledWith(messengerRow.auth)
    expect(mocks.subscribePageToAppWebhook).not.toHaveBeenCalled()
    expect(mocks.metaCapiDeleteByIntegration).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        channel: "messenger",
        integrationId: "messenger-1",
      },
      mocks.tx,
    )
  })

  test("facebook-backed Instagram disconnect skips app unsubscribe when Messenger sibling exists", async () => {
    mocks.findOrFail.mockResolvedValueOnce(instagramFacebookRow)
    mocks.messengerExists.mockResolvedValueOnce(true)

    await disconnectInstagram({
      workspaceId: "workspace-1",
      integrationInstagramId: "instagram-1",
    })

    expect(mocks.instagramFacebookDisconnect).not.toHaveBeenCalled()
    expect(mocks.instagramDisconnectChannel).toHaveBeenCalledTimes(1)
  })

  test("facebook-backed Instagram disconnect calls app unsubscribe when no Messenger sibling exists", async () => {
    mocks.findOrFail.mockResolvedValueOnce(instagramFacebookRow)

    await disconnectInstagram({
      workspaceId: "workspace-1",
      integrationInstagramId: "instagram-1",
    })

    expect(mocks.instagramFacebookDisconnect).toHaveBeenCalledWith(
      instagramFacebookRow.auth,
    )
    // The local teardown (contact scan, contact import, coexist, CAPI rows,
    // inbox disconnect) lives in the service, in one transaction it owns.
    expect(mocks.instagramDisconnectChannel).toHaveBeenCalledWith({
      integration: instagramFacebookRow,
      workspaceId: "workspace-1",
      ownerId: "owner-1",
    })
    expect(mocks.auditRecord).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      action: "disconnect",
      detail: "disconnected the Instagram channel (#instagram-1)",
    })
  })

  test("messenger disconnect proceeds with local teardown when the Graph error is disconnect-safe", async () => {
    mocks.findOrFail.mockResolvedValueOnce(messengerRow)
    const graphError = new Error("(#100) App is not installed: page-1")
    mocks.messengerDisconnect.mockRejectedValueOnce(graphError)
    mocks.messengerDisconnectSafe.mockReturnValueOnce(true)

    await disconnectMessenger({ workspaceId: "workspace-1", id: "messenger-1" })

    expect(mocks.messengerDisconnectSafe).toHaveBeenCalledWith(graphError)
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "page-1" }),
      expect.stringContaining("proceeding with local disconnect"),
    )
    expect(mocks.tx.delete).toHaveBeenCalled()
    expect(mocks.connectionStateDisconnect).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      tx: mocks.tx,
      pendingRelease: { current: null },
    })
    expect(mocks.auditRecord).toHaveBeenCalled()
  })

  test("messenger disconnect proceeds with local teardown and logs an error when the Graph error is not disconnect-safe", async () => {
    mocks.findOrFail.mockResolvedValueOnce(messengerRow)
    const graphError = new Error("(#4) Application request limit reached")
    mocks.messengerDisconnect.mockRejectedValueOnce(graphError)
    mocks.messengerDisconnectSafe.mockReturnValueOnce(false)

    await disconnectMessenger({ workspaceId: "workspace-1", id: "messenger-1" })

    expect(mocks.messengerDisconnectSafe).toHaveBeenCalledWith(graphError)
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "page-1" }),
      expect.stringContaining("proceeding with local database cleanup"),
    )
    expect(mocks.tx.delete).toHaveBeenCalled()
    expect(mocks.connectionStateDisconnect).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      tx: mocks.tx,
      pendingRelease: { current: null },
    })
    expect(mocks.auditRecord).toHaveBeenCalled()
  })

  test("messenger disconnect records a disconnect audit event after the transaction resolves", async () => {
    mocks.findOrFail.mockResolvedValueOnce(messengerRow)

    await disconnectMessenger({ workspaceId: "workspace-1", id: "messenger-1" })

    expect(mocks.auditRecord).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      action: "disconnect",
      detail: "disconnected the Messenger channel (#messenger-1)",
    })
  })
})
