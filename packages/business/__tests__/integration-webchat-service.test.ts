// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import { webchatsAdapter } from "../src/template/adapters/webchats"

// The broadcast policy import reaches quota/workspace modules these narrow mocks omit.
vi.mock("../src/broadcast/plan-policy.service", () => ({
  broadcastPlanPolicyService: {},
}))

const {
  mockIsCommunity,
  mockCount,
  mockCreateId,
  mockConnectionFindByProviderSourceId,
  mockConnectionUpdateDisplayName,
  mockCreateNewContactWithMac,
  mockDispatchAuditRecord,
  mockEmitContactCreated,
  mockEmitAnalytics,
  mockFindActiveFlowById,
  mockFindFirst,
  mockFindMany,
  mockInboxCreate,
  mockIsAtLimit,
  mockInsert,
  mockMessageCleanup,
  mockParsePagination,
  mockRelationsFilterToSQL,
  mockResolveWorkspaceAppUrl,
  mockTransaction,
  mockUpdate,
  mockUpdateSet,
  mockUpdateWhere,
  mockUpsertConnectionRow,
  mockWebTouchRecord,
  mockWebTouchResolve,
  mockWorkspaceCreate,
  mockWorkspaceFindById,
  mockWorkspaceFindOrFail,
} = vi.hoisted(() => {
  let createIdCallCount = 0
  const mockUpdateWhere = vi.fn(async () => undefined)
  const mockUpdateSet = vi.fn(() => ({ where: mockUpdateWhere }))
  const mockUpdate = vi.fn(() => ({ set: mockUpdateSet }))
  const mockFindFirst = vi.fn()
  const mockInsertReturning = vi.fn()
  const mockInsertValues = vi.fn(() => ({ returning: mockInsertReturning }))
  const mockInsert = vi.fn(() => ({ values: mockInsertValues }))

  return {
    mockConnectionFindByProviderSourceId: vi.fn(),
    mockConnectionUpdateDisplayName: vi.fn(),
    mockUpdate,
    mockUpdateSet,
    mockUpdateWhere,
    mockIsCommunity: vi.fn(() => true),
    mockCount: vi.fn(async () => 25),
    mockCreateId: vi.fn(() => `id-${++createIdCallCount}`),
    mockCreateNewContactWithMac: vi.fn(),
    mockDispatchAuditRecord: vi.fn(),
    mockEmitContactCreated: vi.fn(),
    mockEmitAnalytics: vi.fn(),
    mockFindActiveFlowById: vi.fn(async () => ({ id: "flow-1" })),
    mockFindFirst,
    mockFindMany: vi.fn(async () => []),
    mockInboxCreate: vi.fn(async () => ({
      inbox: { id: "inbox-1" },
      wasCreated: true,
    })),
    mockIsAtLimit: vi.fn(async () => false),
    mockInsert,
    mockMessageCleanup: vi.fn(),
    mockParsePagination: vi.fn(),
    mockRelationsFilterToSQL: vi.fn(),
    mockResolveWorkspaceAppUrl: vi.fn(async () => "https://app.example.com"),
    mockTransaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({
        update: mockUpdate,
        query: { integrationWebchatModel: { findFirst: mockFindFirst } },
      }),
    ),
    mockUpsertConnectionRow: vi.fn(async () => ({ id: "conn-1" })),
    mockWebTouchRecord: vi.fn(async () => undefined),
    mockWebTouchResolve: vi.fn(async () => []),
    mockWorkspaceCreate: vi.fn(async () => ({
      id: "ws-new",
      ownerId: "user-1",
    })),
    mockWorkspaceFindById: vi.fn(),
    mockWorkspaceFindOrFail: vi.fn(async () => ({
      id: "ws-1",
      ownerId: "owner-1",
    })),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...conditions: unknown[]) => ({ conditions })),
  db: {
    $count: mockCount,
    query: {
      integrationWebchatModel: {
        findFirst: mockFindFirst,
        findMany: mockFindMany,
      },
    },
    transaction: mockTransaction,
    insert: mockInsert,
    update: mockUpdate,
  },
  eq: vi.fn((field: unknown, value: unknown) => ({ field, value })),
  findOrFail: vi.fn(async ({ where }: { where: unknown }) => {
    const row = await mockFindFirst(where)
    if (!row) {
      throw new Error("not found")
    }
    return row
  }),
  relationsFilterToSQL: mockRelationsFilterToSQL,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mockConnectionFindByProviderSourceId,
  },
}))

// The service only holds a reference to it (its own tests are the builder's
// create-webchat-message-action test and the worker chain tests); loading it for real
// would pull the conversation / contact services into this schema mock.
vi.mock("../src/integration-webchat/record-guest-message", () => ({
  recordGuestMessage: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactInboxModel: {},
  contactModel: {},
  conversationModel: {},
  integrationWebchatModel: { id: "id", workspaceId: "workspaceId" },
}))

vi.mock("@chatbotx.io/database/utils", () => ({
  parsePagination: mockParsePagination,
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal()),
  createId: mockCreateId,
  zodBigintAsString: () => z.string(),
}))

vi.mock("../src/keys", () => ({
  isCommunity: mockIsCommunity,
}))

vi.mock("../src/platform/settings", () => ({
  resolveWorkspaceAppUrl: mockResolveWorkspaceAppUrl,
}))

// Records the trackers handed to `withQuotaCompensation` on the failure
// path and rethrows, like the real helper (whose own compensation is covered
// in src/connection/__tests__/upsert.test.ts).
const compensationInputs = vi.hoisted(() => [] as unknown[])
const mockWithQuotaCompensation = vi.hoisted(() =>
  vi.fn(async (input: unknown, operation: () => Promise<unknown>) => {
    try {
      return await operation()
    } catch (err) {
      compensationInputs.push(input)
      throw err
    }
  }),
)
vi.mock("../src/connection", () => ({
  CONNECTION_STORE_BINDINGS: { webchat: { duplicateConstraint: undefined } },
  upsertConnectionRow: mockUpsertConnectionRow,
  withQuotaCompensation: mockWithQuotaCompensation,
}))

vi.mock("../src/inbox/service", () => ({
  inboxService: { create: mockInboxCreate, disconnect: vi.fn() },
}))

vi.mock("../src/connection/state-service", () => ({
  connectionStateService: {
    disconnectInbox: vi.fn(),
    updateDisplayName: mockConnectionUpdateDisplayName,
  },
}))

vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {
    createNewContactWithMac: mockCreateNewContactWithMac,
    isAtLimit: mockIsAtLimit,
  },
}))

vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mockDispatchAuditRecord,
}))

const { mockDispatchStagedInstalls } = vi.hoisted(() => ({
  mockDispatchStagedInstalls: vi.fn(async (_workspaceId: string) => undefined),
}))
vi.mock("../src/template/installation-dispatch", () => ({
  dispatchStagedInstalls: mockDispatchStagedInstalls,
}))

vi.mock("../src/flow/service", () => ({
  flowService: { findActiveById: mockFindActiveFlowById },
}))

// Runs through the mocked `db.transaction` and records the initial lock keys.
const { lockOptionsSpy } = vi.hoisted(() => ({ lockOptionsSpy: vi.fn() }))
vi.mock("../src/template/template-resource-locks", async () => {
  const { db } = await import("@chatbotx.io/database/client")
  return {
    withTemplateLockedTransaction: (
      run: (tx: unknown) => unknown,
      options?: unknown,
    ) => {
      lockOptionsSpy(options)
      return db.transaction(run as never)
    },
  }
})

vi.mock("../src/template/installed-resource.service", async () => ({
  ...(await import("./helpers/template-guard-mocks")).templateGuardMocks({
    useTransaction: true,
    assertDeletable: vi.fn(async () => undefined),
    assertResourceEditable: vi.fn(),
  }),
}))

vi.mock("../src/workspace", () => ({
  workspaceService: {
    create: mockWorkspaceCreate,
    findById: mockWorkspaceFindById,
    findOrFail: mockWorkspaceFindOrFail,
  },
}))

vi.mock("../src/contact-activity/web-touch", () => ({
  webTouchService: {
    record: mockWebTouchRecord,
    resolve: mockWebTouchResolve,
  },
}))

vi.mock("../src/message-cleanup/service", () => ({
  messageCleanupService: { cancelByInboxSource: mockMessageCleanup },
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: mockEmitAnalytics,
}))

vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: mockEmitContactCreated,
}))

const { integrationWebchatService } = await import(
  "../src/integration-webchat/service"
)

const baseData = {
  name: "My Webchat",
  auth: {},
  enable: true,
  authorizedDomains: [],
  conversationStarters: [],
  persistentMenus: [],
  brandColor: "#000000",
  hideHeader: false,
  showLogo: true,
  hideMessageInput: false,
  customCss: null,
  welcomeFlowId: null,
}

describe("integrationWebchatService.createWithWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    compensationInputs.length = 0
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          update: mockUpdate,
          query: { integrationWebchatModel: { findFirst: mockFindFirst } },
        }),
    )
    mockWorkspaceFindOrFail.mockResolvedValue({
      id: "ws-1",
      ownerId: "owner-1",
    } as never)
    mockWorkspaceCreate.mockResolvedValue({
      id: "ws-new",
      ownerId: "user-1",
    } as never)
    mockInboxCreate.mockResolvedValue({
      inbox: { id: "inbox-1" },
      wasCreated: true,
    } as never)
    mockUpsertConnectionRow.mockResolvedValue({ id: "conn-1" } as never)
    mockFindFirst.mockResolvedValue({ id: "webchat-1" } as never)
  })

  test("releases the new workspace's seat when the transaction fails after the workspace was created", async () => {
    // `workspaceService.create` consumed the seat (Redis, outside the tx) and
    // marked the tracker; the webchat insert then fails and the tx rolls
    // back the Workspace row — the seat must be handed back too.
    mockWorkspaceCreate.mockImplementation((props: unknown) => {
      const { quotaConsumption } = props as {
        quotaConsumption?: { consumed: boolean; userId?: string }
      }
      if (quotaConsumption) {
        Object.assign(quotaConsumption, { consumed: true, userId: "user-1" })
      }
      return Promise.resolve({ id: "ws-new", ownerId: "user-1" } as never)
    })
    const failure = new Error("webchat insert failed")
    mockUpsertConnectionRow.mockRejectedValueOnce(failure)

    await expect(
      integrationWebchatService.createWithWorkspace({
        createdBy: "user-1",
        workspaceName: "My Chatbot",
        data: baseData,
      }),
    ).rejects.toBe(failure)

    expect(compensationInputs).toHaveLength(1)
    expect(compensationInputs[0]).toMatchObject({
      ownerId: "user-1",
      workspaceQuotaConsumption: { consumed: true, userId: "user-1" },
    })
    expect(mockDispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("hands the channel quota back when the transaction fails after connect.completed already consumed it", async () => {
    // `upsertConnectionRow` consumed the channel slot (tracker mutated by
    // reference, as the real transition does); the read-back of the webchat
    // row then fails and the whole transaction rolls back.
    mockUpsertConnectionRow.mockImplementation((props: unknown) => {
      const { quotaConsumption } = props as {
        quotaConsumption: Record<string, unknown>
      }
      Object.assign(quotaConsumption, {
        consumed: true,
        workspaceId: "ws-1",
        workspaceUsageIncremented: true,
      })
      return Promise.resolve({ id: "conn-1" } as never)
    })
    mockFindFirst.mockResolvedValue(undefined as never)

    await expect(
      integrationWebchatService.createWithWorkspace({
        workspaceId: "ws-1",
        createdBy: "user-1",
        workspaceName: "My Chatbot",
        data: baseData,
      }),
    ).rejects.toThrow("IntegrationWebchat row missing")

    expect(compensationInputs).toHaveLength(1)
    expect(compensationInputs[0]).toMatchObject({
      ownerId: "owner-1",
      quotaConsumption: {
        consumed: true,
        workspaceId: "ws-1",
        workspaceUsageIncremented: true,
      },
      workspaceQuotaConsumption: { consumed: false },
    })
  })

  test("dispatches the staged installs once, after the transaction, only for a workspace it created", async () => {
    const order: string[] = []
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) => {
        const result = await callback({
          update: mockUpdate,
          query: { integrationWebchatModel: { findFirst: mockFindFirst } },
        })
        order.push("commit")
        return result
      },
    )
    mockDispatchStagedInstalls.mockImplementation(() => {
      order.push("dispatch")
      return Promise.resolve(undefined)
    })

    await integrationWebchatService.createWithWorkspace({
      createdBy: "user-1",
      workspaceName: "My Chatbot",
      data: baseData,
    })
    expect(order).toEqual(["commit", "dispatch"])
    expect(mockDispatchStagedInstalls).toHaveBeenCalledTimes(1)
    expect(mockDispatchStagedInstalls).toHaveBeenCalledWith("ws-new")

    mockDispatchStagedInstalls.mockClear()
    await integrationWebchatService.createWithWorkspace({
      workspaceId: "ws-1",
      createdBy: "user-1",
      workspaceName: "My Chatbot",
      data: baseData,
    })
    expect(mockDispatchStagedInstalls).not.toHaveBeenCalled()
  })

  test("does not dispatch when the transaction fails", async () => {
    mockUpsertConnectionRow.mockRejectedValueOnce(new Error("insert failed"))

    await expect(
      integrationWebchatService.createWithWorkspace({
        createdBy: "user-1",
        workspaceName: "My Chatbot",
        data: baseData,
      }),
    ).rejects.toThrow("insert failed")

    expect(mockDispatchStagedInstalls).not.toHaveBeenCalled()
  })

  test("creates a workspace only when workspaceId is absent and reports createdWorkspace correctly", async () => {
    const withWorkspace = await integrationWebchatService.createWithWorkspace({
      workspaceId: "ws-1",
      createdBy: "user-1",
      actorUserId: "user-1",
      workspaceName: "My Chatbot",
      data: baseData,
    })
    expect(mockWorkspaceCreate).not.toHaveBeenCalled()
    expect(withWorkspace.createdWorkspace).toBe(false)
    expect(withWorkspace.workspaceId).toBe("ws-1")
    expect(mockDispatchAuditRecord).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: "ws-1",
      action: "connect",
      detail: "connected a new Webchat channel (#webchat-1)",
    })

    vi.clearAllMocks()
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          query: { integrationWebchatModel: { findFirst: mockFindFirst } },
        }),
    )
    mockWorkspaceCreate.mockResolvedValue({
      id: "ws-new",
      ownerId: "user-1",
    } as never)
    mockInboxCreate.mockResolvedValue({
      inbox: { id: "inbox-1" },
      wasCreated: true,
    } as never)
    mockUpsertConnectionRow.mockResolvedValue({ id: "conn-1" } as never)
    mockFindFirst.mockResolvedValue({ id: "webchat-1" } as never)

    const withoutWorkspace =
      await integrationWebchatService.createWithWorkspace({
        createdBy: "user-1",
        actorUserId: "user-1",
        workspaceName: "My Chatbot",
        data: baseData,
      })
    expect(mockWorkspaceCreate).toHaveBeenCalledTimes(1)
    expect(withoutWorkspace.createdWorkspace).toBe(true)
    expect(withoutWorkspace.workspaceId).toBe("ws-new")
    expect(mockDispatchAuditRecord).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: "ws-new",
      action: "connect",
      detail: "connected a new Webchat channel (#webchat-1)",
    })
  })

  test("lets workspace-token audit context identify a token-created webchat", async () => {
    await integrationWebchatService.createWithWorkspace({
      workspaceId: "ws-1",
      createdBy: "owner-1",
      workspaceName: "My Chatbot",
      data: baseData,
    })

    expect(mockDispatchAuditRecord).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      action: "connect",
      detail: "connected a new Webchat channel (#webchat-1)",
    })
  })
})

describe("integrationWebchatService.create — quota gate", () => {
  const tx = {
    query: { integrationWebchatModel: { findFirst: mockFindFirst } },
  } as never

  beforeEach(() => {
    vi.clearAllMocks()
    mockIsAtLimit.mockResolvedValue(false)
    mockInboxCreate.mockResolvedValue({
      inbox: { id: "inbox-1" },
      wasCreated: true,
    } as never)
    mockUpsertConnectionRow.mockResolvedValue({ id: "conn-1" } as never)
    mockFindFirst.mockResolvedValue({ id: "webchat-1" } as never)
    mockIsCommunity.mockReturnValue(true)
  })

  test("throws channelLimitReached and creates no Inbox/Connection row when the owner's channel quota is already full", async () => {
    mockIsAtLimit.mockResolvedValue(true)

    await expect(
      integrationWebchatService.create(
        { workspaceId: "ws-1", ownerId: "owner-1", data: baseData },
        tx,
      ),
    ).rejects.toMatchObject({ code: "channelLimitReached" })

    expect(mockInboxCreate).not.toHaveBeenCalled()
    expect(mockUpsertConnectionRow).not.toHaveBeenCalled()
  })

  test("creates the Inbox + Connection row when quota has capacity", async () => {
    mockIsAtLimit.mockResolvedValue(false)

    const created = await integrationWebchatService.create(
      { workspaceId: "ws-1", ownerId: "owner-1", data: baseData },
      tx,
    )

    expect(created).toEqual({
      integration: { id: "webchat-1" },
      connection: { id: "conn-1" },
    })
    expect(mockInboxCreate).toHaveBeenCalledTimes(1)
    expect(mockUpsertConnectionRow).toHaveBeenCalledWith(
      expect.objectContaining({
        extraConfig: expect.objectContaining({
          persistentMenus: [
            {
              label: "⚡ Built with chatbotx.io",
              type: "url",
              url: "https://app.example.com/?ref=selfhosted&channel=webchat",
            },
          ],
        }),
      }),
    )
    expect(mockResolveWorkspaceAppUrl).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      tx,
    })
  })

  test("replaces a foreign-host branding entry instead of duplicating it", async () => {
    await integrationWebchatService.create(
      {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        data: {
          ...baseData,
          persistentMenus: [
            {
              label: "⚡ Built with chatbotx.io",
              type: "url",
              url: "https://old.example.com/?ref=selfhosted&channel=webchat",
            },
            { label: "Docs", type: "url", url: "https://docs.example.com" },
          ],
        },
      },
      tx,
    )

    expect(mockUpsertConnectionRow).toHaveBeenCalledWith(
      expect.objectContaining({
        extraConfig: expect.objectContaining({
          persistentMenus: [
            { label: "Docs", type: "url", url: "https://docs.example.com" },
            {
              label: "⚡ Built with chatbotx.io",
              type: "url",
              url: "https://app.example.com/?ref=selfhosted&channel=webchat",
            },
          ],
        }),
      }),
    )
  })

  test("does not resolve the workspace app URL when community branding is disabled", async () => {
    mockIsCommunity.mockReturnValue(false)

    await integrationWebchatService.create(
      { workspaceId: "ws-1", ownerId: "owner-1", data: baseData },
      tx,
    )

    expect(mockResolveWorkspaceAppUrl).not.toHaveBeenCalled()
  })
})

describe("integrationWebchatService.list", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("computes pageCount as ceil(total/limit)", async () => {
    mockParsePagination.mockReturnValue({ limit: 10, offset: 0 })
    mockCount.mockResolvedValue(25)
    mockFindMany.mockResolvedValue([])

    const result = await integrationWebchatService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 10,
    })

    expect(result.pageCount).toBe(3)
  })

  test("returns pageCount 1 when unpaginated", async () => {
    mockParsePagination.mockReturnValue(null)
    mockFindMany.mockResolvedValue([])

    const result = await integrationWebchatService.list({
      workspaceId: "ws-1",
    })

    expect(result.pageCount).toBe(1)
    expect(mockCount).not.toHaveBeenCalled()
  })
})

describe("integrationWebchatService.findByIdForWorkspaceOrNull", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("returns undefined instead of throwing when no row matches", async () => {
    mockFindFirst.mockResolvedValue(undefined)

    const result = await integrationWebchatService.findByIdForWorkspaceOrNull({
      id: "missing",
      workspaceId: "ws-1",
    })

    expect(result).toBeUndefined()
  })
})

describe("integrationWebchatService.update", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsCommunity.mockReturnValue(true)
  })

  // The action layer pre-checks ownership, but the method takes a
  // `workspaceId` and must scope on it itself — a mismatched (id, workspaceId)
  // pair must update nothing rather than another workspace's row.
  test("scopes the update by workspaceId as well as id", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { name: "Support" },
    })

    expect(mockUpdateWhere).toHaveBeenCalledWith({
      conditions: [
        { field: "id", value: "webchat-1" },
        { field: "workspaceId", value: "ws-1" },
      ],
    })
  })

  // `workspaceId` scopes the row; writing it would let a mismatched pair move
  // the webchat into another workspace.
  test("never writes workspaceId into the update payload", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { name: "Support" },
    })

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.not.objectContaining({ workspaceId: expect.anything() }),
    )
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Support" }),
    )
  })

  test("synchronizes the connection display name when the webchat is renamed", async () => {
    mockConnectionFindByProviderSourceId.mockResolvedValue({ id: "conn-1" })

    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { name: "Support" },
    })

    expect(mockConnectionUpdateDisplayName).toHaveBeenCalledWith({
      id: "conn-1",
      workspaceId: "ws-1",
      displayName: "Support",
      tx: expect.anything(),
    })
  })

  // The public API handler spreads a partial update straight through, so an
  // omitted `welcomeFlowId` must leave the stored value alone rather than
  // being coerced to null — this is the "in" check in the service, not
  // something either caller pre-normalizes.
  test("leaves welcomeFlowId untouched when the field is absent from data", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { name: "Support" },
    })

    expect(mockFindActiveFlowById).not.toHaveBeenCalled()
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.not.objectContaining({ welcomeFlowId: expect.anything() }),
    )
  })

  test("normalizes an explicit falsy welcomeFlowId to null", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { welcomeFlowId: "" },
    })

    expect(mockFindActiveFlowById).not.toHaveBeenCalled()
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ welcomeFlowId: null }),
    )
  })

  test("validates a non-null welcomeFlowId belongs to the same workspace before writing it", async () => {
    mockFindActiveFlowById.mockResolvedValueOnce({ id: "flow-1" })

    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { welcomeFlowId: "flow-1" },
    })

    expect(mockFindActiveFlowById).toHaveBeenCalledWith({
      id: "flow-1",
      workspaceId: "ws-1",
      tx: expect.anything(),
    })
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ welcomeFlowId: "flow-1" }),
    )
  })

  test("locks the webchat and its welcome flow before the stored row is read", async () => {
    mockFindActiveFlowById.mockResolvedValueOnce({ id: "flow-1" })

    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { welcomeFlowId: "flow-1" },
    })

    expect(lockOptionsSpy).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      initialKeys: [
        { kind: "integrationWebchat", resourceId: "webchat-1" },
        { kind: "flow", resourceId: "flow-1" },
      ],
    })
  })

  test("locks only the webchat when no welcome flow is written", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: {},
    })

    expect(lockOptionsSpy).toHaveBeenCalledWith({
      workspaceId: expect.any(String),
      initialKeys: [{ kind: "integrationWebchat", resourceId: "webchat-1" }],
    })
  })

  // Prevents a caller from pointing welcomeFlowId at another workspace's
  // flow — findActiveById is itself workspace-scoped, so a foreign or
  // nonexistent id resolves to undefined and must reject rather than write.
  test("rejects a welcomeFlowId that does not belong to the workspace", async () => {
    mockFindActiveFlowById.mockResolvedValueOnce(undefined)

    await expect(
      integrationWebchatService.update({
        workspaceId: "ws-1",
        id: "webchat-1",
        data: { welcomeFlowId: "foreign-flow" },
      }),
    ).rejects.toThrow("Welcome flow not found")

    expect(mockUpdateSet).not.toHaveBeenCalled()
  })

  test("adds branding to updated persistent menus in community deployments", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { persistentMenus: [] },
    })

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        persistentMenus: [
          {
            label: "⚡ Built with chatbotx.io",
            type: "url",
            url: "https://app.example.com/?ref=selfhosted&channel=webchat",
          },
        ],
      }),
    )
  })

  test("leaves updated persistent menus unchanged outside community deployments", async () => {
    mockIsCommunity.mockReturnValue(false)
    const persistentMenus = [
      { label: "Docs", type: "url" as const, url: "https://docs.example.com" },
    ]

    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { persistentMenus },
    })

    expect(mockResolveWorkspaceAppUrl).not.toHaveBeenCalled()
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ persistentMenus }),
    )
  })

  test("leaves persistent menus untouched when absent from an update", async () => {
    await integrationWebchatService.update({
      workspaceId: "ws-1",
      id: "webchat-1",
      data: { name: "Support" },
    })

    expect(mockResolveWorkspaceAppUrl).not.toHaveBeenCalled()
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ persistentMenus: undefined }),
    )
  })
})

describe("webchatsAdapter.insert — quota exhausted during template install", () => {
  const buildEntry = (sourceId: string) => ({
    sourceId,
    name: `Webchat ${sourceId}`,
    auth: {},
    enable: true,
    authorizedDomains: [],
    conversationStarters: [],
    persistentMenus: [],
    brandColor: "#000000",
    hideHeader: false,
    showLogo: true,
    hideMessageInput: false,
    customCss: null,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockInboxCreate.mockResolvedValue({
      inbox: { id: "inbox-2" },
      wasCreated: true,
    } as never)
    mockUpsertConnectionRow.mockResolvedValue({ id: "conn-2" } as never)
  })

  test("skips the quota-exhausted webchat without creating any Inbox/Connection row, while still installing the rest of the batch", async () => {
    mockIsAtLimit
      .mockResolvedValueOnce(true) // first entry: quota already full
      .mockResolvedValueOnce(false) // second entry: capacity available
    mockFindFirst.mockResolvedValueOnce({ id: "webchat-2" } as never)

    const tx = {
      query: {
        workspaceModel: {
          findFirst: vi.fn(async () => ({ ownerId: "owner-1" })),
        },
        integrationWebchatModel: { findFirst: mockFindFirst },
      },
    }
    const track = vi.fn()
    const warn = vi.fn()

    await webchatsAdapter.insert(
      {
        tx: tx as never,
        workspaceId: "ws-1",
        installationId: "install-1",
        idMaps: {},
        track,
        warn,
      },
      [buildEntry("src-1"), buildEntry("src-2")],
    )

    // The quota-exhausted entry (src-1) must never reach the Inbox or
    // Connection tables — proving the fix moved the quota check ahead of
    // both inserts instead of inserting first and swallowing the failure.
    expect(mockInboxCreate).toHaveBeenCalledTimes(1)
    expect(mockUpsertConnectionRow).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "webchats",
        entityKind: "quota",
        path: "webchats.src-1",
        value: "channelLimitReached",
      }),
    )
    // Only the entry with capacity gets tracked as an installed resource —
    // the skipped one is never counted as connected.
    expect(track).toHaveBeenCalledTimes(1)
    expect(track).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceResourceId: "src-2",
        resourceId: "webchat-2",
      }),
    )
  })
})

describe("integrationWebchatService.findOrCreateGuestConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFindFirst.mockResolvedValue({ id: "webchat-1", inboxId: "inbox-1" })
    mockWorkspaceFindById.mockResolvedValue({
      id: "ws-1",
      ownerId: "owner-1",
    })
    mockWebTouchResolve.mockResolvedValue([])
  })

  test("returns null when the atomic contact quota denies creation", async () => {
    mockCreateNewContactWithMac.mockResolvedValue({ ok: false, level: "user" })

    await expect(
      integrationWebchatService.findOrCreateGuestConversation({
        guestConversationId: "guest-1",
        integration: { inboxId: "inbox-1" },
        workspace: { ownerId: "owner-1" },
        workspaceId: "ws-1",
      }),
    ).resolves.toBeNull()

    expect(mockCreateNewContactWithMac).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "owner-1",
        workspaceId: "ws-1",
      }),
    )
    expect(mockEmitContactCreated).not.toHaveBeenCalled()
    expect(mockEmitAnalytics).not.toHaveBeenCalled()
  })

  test("creates a normalized guest profile transactionally and emits after commit", async () => {
    const contact = {
      id: "contact-1",
      firstName: "Guest",
      email: "guest-1",
      phoneNumber: null,
      createdAt: new Date("2026-12-01"),
    }
    const contactInbox = {
      id: "contact-inbox-1",
      inboxId: "inbox-1",
      contactId: contact.id,
      source: "webchat",
      sourceId: "guest-1",
      channel: "webchat",
      language: "vi",
    }
    const conversation = {
      id: "conversation-1",
      contactId: contact.id,
      workspaceId: "ws-1",
    }
    const createdRows = [contact, contactInbox, conversation]
    const fakeTx = {
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          returning: vi.fn(async () => [createdRows.shift()]),
        })),
      })),
    }

    mockCreateNewContactWithMac.mockImplementation(
      async (input: {
        create: (tx: typeof fakeTx) => Promise<{
          contactId: string
          contactInboxId: string
          inboxId: string
          value: {
            contact: typeof contact
            contactInbox: typeof contactInbox
            conversation: typeof conversation
          }
        }>
      }) => ({
        ok: true,
        ...(await input.create(fakeTx)),
      }),
    )

    await expect(
      integrationWebchatService.findOrCreateGuestConversation({
        guestConversationId: "guest-1",
        integration: { inboxId: "inbox-1" },
        locale: "vi-VN",
        parentUrl: "https://example.com/chat",
        timezone: "Asia/Ho_Chi_Minh",
        workspace: { ownerId: "owner-1" },
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual({
      contact,
      contactInbox,
      conversation,
      webTouches: [],
    })

    expect(fakeTx.insert).toHaveBeenCalledTimes(3)
    expect(fakeTx.insert.mock.results[0]?.value.values).toHaveBeenCalledWith(
      expect.objectContaining({
        locale: "vi_VN",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    )
    expect(fakeTx.insert.mock.results[1]?.value.values).toHaveBeenCalledWith(
      expect.objectContaining({
        language: "vi",
        webchatParentUrl: "https://example.com/chat",
      }),
    )
    expect(mockMessageCleanup).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      sourceIds: ["guest-1"],
      tx: fakeTx,
    })
    expect(mockEmitContactCreated).toHaveBeenCalledWith(
      "ws-1",
      "contact-1",
      "Guest",
      undefined,
      "guest-1",
      "contact-inbox-1",
    )
    expect(mockEmitAnalytics).toHaveBeenCalledTimes(1)
    expect(mockEmitAnalytics).toHaveBeenCalledWith("analytics:dashboard", {
      eventType: "contact:created",
      workspaceId: "ws-1",
      contactId: "contact-inbox-1",
      occurredAt: contact.createdAt,
      source: "webchat",
      sourceId: "guest-1",
      channel: "webchat",
      inboxId: "inbox-1",
      language: "vi",
      metadata: {
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "createWebchatMessage",
          triggerType: "contact_created",
        },
      },
    })
  })

  test("resolves the visitor's page before the quota transaction and records its web visit inside it", async () => {
    const contact = { id: "contact-1", createdAt: new Date("2026-12-01") }
    const createdRows = [
      contact,
      { id: "ci-1", sourceId: "guest-1" },
      { id: "conv-1" },
    ]
    const fakeTx = {
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          returning: vi.fn(async () => [createdRows.shift()]),
        })),
      })),
    }
    const references = [{ referenceId: "9", referenceType: "webPage" as const }]
    mockWebTouchResolve.mockResolvedValue(references)
    mockCreateNewContactWithMac.mockImplementation(
      async (input: {
        create: (tx: typeof fakeTx) => Promise<Record<string, unknown>>
      }) => ({ ok: true, ...(await input.create(fakeTx)) }),
    )

    const created =
      await integrationWebchatService.findOrCreateGuestConversation({
        guestConversationId: "guest-1",
        integration: { inboxId: "inbox-1" },
        parentUrl: "https://shop.test/pricing?utm_source=ads",
        workspace: { ownerId: "owner-1" },
        workspaceId: "ws-1",
      })

    expect(mockWebTouchResolve).toHaveBeenCalledWith({
      url: "https://shop.test/pricing?utm_source=ads",
      workspaceId: "ws-1",
    })
    expect(mockWebTouchResolve.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreateNewContactWithMac.mock.invocationCallOrder[0] ?? 0,
    )
    expect(mockWebTouchRecord).toHaveBeenCalledWith({
      contactId: "contact-1",
      occurredAt: contact.createdAt,
      references,
      tx: fakeTx,
      workspaceId: "ws-1",
    })
    // The same set is handed on, so a first message sent with the guest's
    // creation does not resolve it again for the contact's origin.
    expect(created?.webTouches).toBe(references)
  })
})
