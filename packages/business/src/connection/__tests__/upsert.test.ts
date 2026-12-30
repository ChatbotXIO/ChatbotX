import type { ConnectionModel } from "@chatbotx.io/database/types"
import type { ConnectionDescriptor } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ConnectionStoreBinding } from "../store-bindings"

// ---------------------------------------------------------------------------
// `upsertConnectionRow`'s revive-in-place branch (`existing` truthy) must
// keep `Connection.sourceId` in sync with the just-validated `descriptor`.
// This matters for a provider like `openaiCompatible`, whose `sourceId` IS
// its own config (`baseURL`): a revive that also updates that config value
// via `store.saveAuthByForeignKey` must not leave `Connection.sourceId`
// pointing at a stale value.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  connectionRepositoryUpdate: vi.fn(),
  connectionRepositoryInsert: vi.fn(),
  connectionRepositoryFindByInboxId: vi.fn(),
  connectionRepositoryLock: vi.fn(),
  transition: vi.fn(),
  compensateQuotaConsumption: vi.fn(async () => undefined),
  compensateWorkspaceQuota: vi.fn(async () => undefined),
  findOwnerUserIdByWorkspaceId: vi.fn(async () => "owner-1"),
  isUniqueViolationError: vi.fn(() => false),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  isUniqueViolationError: mocks.isUniqueViolationError,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    update: mocks.connectionRepositoryUpdate,
    insert: mocks.connectionRepositoryInsert,
    findByInboxId: mocks.connectionRepositoryFindByInboxId,
    findByIdForUpdateById: mocks.connectionRepositoryLock,
  },
}))

vi.mock("../../errors", () => ({
  connectionAlreadyConnectedException: vi.fn(
    () => new Error("already connected"),
  ),
}))

vi.mock("../../logger", () => ({
  logger: { warn: vi.fn(), error: mocks.loggerError, info: vi.fn() },
}))

vi.mock("../../workspace/quota-consumption", () => ({
  compensateWorkspaceQuotaConsumption: mocks.compensateWorkspaceQuota,
}))

vi.mock("../../workspace-member/service", () => ({
  workspaceMemberService: {
    findOwnerUserIdByWorkspaceId: mocks.findOwnerUserIdByWorkspaceId,
  },
}))

vi.mock("../state-service", () => ({
  connectionStateService: {
    transition: mocks.transition,
    compensateQuotaConsumption: mocks.compensateQuotaConsumption,
  },
}))

// Dynamic `import()` is required here, not a static import: the mocks above
// must be registered before `../upsert` (and its `@chatbotx.io/database/
// repositories`/`../workspace-member/service` dependencies) is evaluated,
// which only a post-`vi.mock` dynamic import guarantees — same pattern as
// `@chatbotx.io/connections`'s `internal.test.ts`.
const {
  upsertConnectionRow,
  withQuotaCompensation,
  resolveOwnerId,
  resolveForeignKey,
  toChannelType,
} = await import("../upsert")

beforeEach(() => {
  vi.clearAllMocks()
})

const auth = { authType: "secretText", secretText: "secret" } as const

const existingConnection = {
  id: "connection-1",
  workspaceId: "workspace-1",
  inboxId: null,
  integrationId: "integration-1",
  // Stale identity: this row was connected against the OLD baseURL.
  sourceId: "https://old.example.com",
} as unknown as ConnectionModel

describe("upsertConnectionRow — revive-in-place sourceId sync", () => {
  it("updates Connection.sourceId to the freshly validated descriptor's sourceId", async () => {
    const store: ConnectionStoreBinding = {
      loadAuthByForeignKey: vi.fn(),
      saveAuthByForeignKey: vi.fn(async () => true),
      insertRow: vi.fn(),
      deleteRowByForeignKey: vi.fn(),
      configColumns: ["baseURL"],
    }

    mocks.transition.mockResolvedValue({
      ...existingConnection,
      sourceId: "https://new.example.com",
    })

    const descriptor: ConnectionDescriptor = {
      // The NEW baseURL — this is what `openaiCompatibleConnectionProvider`'s
      // `describe()` returns, since its `sourceId` IS `auth.baseURL`.
      sourceId: "https://new.example.com",
      displayName: "OpenAI-compatible",
    }

    await upsertConnectionRow({
      tx: {} as never,
      workspaceId: "workspace-1",
      provider: "openaiCompatible",
      kind: "integration",
      descriptor,
      auth,
      extraConfig: { baseURL: "https://new.example.com" },
      existing: existingConnection,
      store,
      ownerId: "owner-1",
      quotaConsumption: { consumed: false, workspaceUsageIncremented: false },
    })

    expect(mocks.connectionRepositoryUpdate).toHaveBeenCalledTimes(1)
    const [updateInput] = mocks.connectionRepositoryUpdate.mock.calls[0]
    expect(updateInput.values.sourceId).toBe("https://new.example.com")
  })
})

describe("upsertConnectionRow — switching Instagram login on a disconnected inbox", () => {
  const siblingConnection = (status: string) =>
    ({
      id: "connection-facebook",
      workspaceId: "workspace-1",
      provider: "instagramFacebook",
      inboxId: "inbox-1",
      integrationId: null,
      sourceId: "ig-1",
      status,
    }) as unknown as ConnectionModel

  const connectInstagram = async () => {
    const store: ConnectionStoreBinding = {
      loadAuthByForeignKey: vi.fn(),
      saveAuthByForeignKey: vi.fn(async () => true),
      insertRow: vi.fn(async () => ({ id: "satellite-1" })),
      deleteRowByForeignKey: vi.fn(),
      configColumns: [],
    }
    await upsertConnectionRow({
      tx: {} as never,
      workspaceId: "workspace-1",
      provider: "instagram",
      kind: "channel",
      descriptor: { sourceId: "ig-1", displayName: "Instagram" },
      auth,
      extraConfig: {},
      existing: undefined,
      store,
      ownerId: "owner-1",
      quotaConsumption: { consumed: false, workspaceUsageIncremented: false },
      inboxId: "inbox-1",
    })
    return store
  }

  it("takes over the disconnected row that still holds the inbox", async () => {
    mocks.connectionRepositoryFindByInboxId.mockResolvedValue(
      siblingConnection("disconnected"),
    )

    const store = await connectInstagram()

    expect(mocks.connectionRepositoryInsert).not.toHaveBeenCalled()
    expect(store.insertRow).toHaveBeenCalledTimes(1)
    expect(store.saveAuthByForeignKey).not.toHaveBeenCalled()
    expect(mocks.connectionRepositoryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "connection-facebook",
        values: expect.objectContaining({
          provider: "instagram",
          inboxId: "inbox-1",
          // The expiry belonged to the other login's token.
          authExpiresAt: null,
        }),
      }),
      expect.anything(),
    )
    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "connection-facebook",
        event: "connect.completed",
      }),
    )
  })

  it.each([
    "connected",
    "degraded",
    "needs_reauth",
    "paused",
  ])("reports already connected while that row is %s", async (status) => {
    mocks.connectionRepositoryFindByInboxId.mockResolvedValue(
      siblingConnection(status),
    )

    await expect(connectInstagram()).rejects.toThrow("already connected")
    expect(mocks.connectionRepositoryUpdate).not.toHaveBeenCalled()
    expect(mocks.connectionRepositoryInsert).not.toHaveBeenCalled()
  })

  it("inserts a new row when nothing holds the inbox", async () => {
    mocks.connectionRepositoryFindByInboxId.mockResolvedValue(undefined)
    mocks.connectionRepositoryInsert.mockResolvedValue({ id: "connection-new" })

    await connectInstagram()

    expect(mocks.connectionRepositoryInsert).toHaveBeenCalledTimes(1)
  })
})

describe("withQuotaCompensation", () => {
  it("returns the operation's result and never compensates when it succeeds", async () => {
    const result = await withQuotaCompensation(
      {
        ownerId: "owner-1",
        quotaConsumption: {
          consumed: true,
          workspaceId: "ws-1",
          workspaceUsageIncremented: true,
        },
        context: { connectionId: "conn-1" },
      },
      async () => "ok",
    )

    expect(result).toBe("ok")
    expect(mocks.compensateQuotaConsumption).not.toHaveBeenCalled()
  })

  it("compensates the tracked quota consumption and rethrows the original error", async () => {
    const operationError = new Error("transaction rolled back")

    await expect(
      withQuotaCompensation(
        {
          ownerId: "owner-1",
          quotaConsumption: {
            consumed: true,
            workspaceId: "ws-1",
            workspaceUsageIncremented: true,
          },
          context: { connectionId: "conn-1" },
        },
        () => {
          throw operationError
        },
      ),
    ).rejects.toBe(operationError)

    expect(mocks.compensateQuotaConsumption).toHaveBeenCalledWith({
      ownerId: "owner-1",
      workspaceId: "ws-1",
      workspaceUsageIncremented: true,
    })
  })

  it("skips compensation when nothing was consumed, and still rethrows", async () => {
    const operationError = new Error("transaction rolled back")

    await expect(
      withQuotaCompensation(
        {
          ownerId: "owner-1",
          quotaConsumption: {
            consumed: false,
            workspaceUsageIncremented: false,
          },
          context: {},
        },
        () => {
          throw operationError
        },
      ),
    ).rejects.toBe(operationError)

    expect(mocks.compensateQuotaConsumption).not.toHaveBeenCalled()
  })

  it("skips compensation when no ownerId is available, and still rethrows", async () => {
    const operationError = new Error("transaction rolled back")

    await expect(
      withQuotaCompensation(
        {
          ownerId: undefined,
          quotaConsumption: {
            consumed: true,
            workspaceId: "ws-1",
            workspaceUsageIncremented: true,
          },
          context: {},
        },
        () => {
          throw operationError
        },
      ),
    ).rejects.toBe(operationError)

    expect(mocks.compensateQuotaConsumption).not.toHaveBeenCalled()
  })

  it("logs (but does not throw) a compensation failure, surfacing the original operation error", async () => {
    const operationError = new Error("transaction rolled back")
    mocks.compensateQuotaConsumption.mockRejectedValueOnce(
      new Error("redis unavailable"),
    )

    await expect(
      withQuotaCompensation(
        {
          ownerId: "owner-1",
          quotaConsumption: {
            consumed: true,
            workspaceId: "ws-1",
            workspaceUsageIncremented: false,
          },
          context: { connectionId: "conn-1" },
        },
        () => {
          throw operationError
        },
      ),
    ).rejects.toBe(operationError)

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({ message: "redis unavailable" }),
        connectionId: "conn-1",
        workspaceId: "ws-1",
        ownerId: "owner-1",
      }),
      "connection: quota compensation failed",
    )
  })
})

describe("withQuotaCompensation — workspace seat", () => {
  it("also hands back a workspace seat consumed inside the failed transaction", async () => {
    const operationError = new Error("transaction rolled back")
    const workspaceQuotaConsumption = {
      consumed: true as const,
      userId: "user-1",
      workspaceId: "ws-new",
      teamMembersLiveIncrementedCount: 1,
    }

    await expect(
      withQuotaCompensation(
        {
          ownerId: "owner-1",
          quotaConsumption: {
            consumed: false,
            workspaceUsageIncremented: false,
          },
          workspaceQuotaConsumption,
          context: { provider: "telegram" },
        },
        () => {
          throw operationError
        },
      ),
    ).rejects.toBe(operationError)

    expect(mocks.compensateWorkspaceQuota).toHaveBeenCalledWith(
      workspaceQuotaConsumption,
    )
  })

  it("never touches the workspace seat when the operation succeeds", async () => {
    await withQuotaCompensation(
      {
        ownerId: "owner-1",
        quotaConsumption: { consumed: false, workspaceUsageIncremented: false },
        workspaceQuotaConsumption: {
          consumed: true,
          userId: "user-1",
          workspaceId: "ws-new",
          teamMembersLiveIncrementedCount: 1,
        },
        context: { provider: "telegram" },
      },
      async () => "ok",
    )

    expect(mocks.compensateWorkspaceQuota).not.toHaveBeenCalled()
  })
})

describe("resolveOwnerId", () => {
  it("resolves the workspace owner for a channel-kind connection", async () => {
    const ownerId = await resolveOwnerId({
      kind: "channel",
      workspaceId: "workspace-1",
    })

    expect(ownerId).toBe("owner-1")
    expect(mocks.findOwnerUserIdByWorkspaceId).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
    })
  })

  it("returns undefined for an integration-kind connection without looking up an owner", async () => {
    const ownerId = await resolveOwnerId({
      kind: "integration",
      workspaceId: "workspace-1",
    })

    expect(ownerId).toBeUndefined()
    expect(mocks.findOwnerUserIdByWorkspaceId).not.toHaveBeenCalled()
  })
})

describe("resolveForeignKey", () => {
  it("prefers inboxId when present", () => {
    expect(
      resolveForeignKey({
        inboxId: "inbox-1",
        integrationId: "integration-1",
      } as ConnectionModel),
    ).toBe("inbox-1")
  })

  it("falls back to integrationId when inboxId is null", () => {
    expect(
      resolveForeignKey({
        inboxId: null,
        integrationId: "integration-1",
      } as ConnectionModel),
    ).toBe("integration-1")
  })

  it("returns null when neither FK is set (chatbotx)", () => {
    expect(
      resolveForeignKey({
        inboxId: null,
        integrationId: null,
      } as ConnectionModel),
    ).toBeNull()
  })
})

describe("toChannelType", () => {
  it("maps instagramFacebook onto the shared instagram channel", () => {
    expect(toChannelType("instagramFacebook")).toBe("instagram")
  })

  it("passes other channel providers through unchanged", () => {
    expect(toChannelType("messenger")).toBe("messenger")
  })
})

describe("upsertConnectionRow — lock order", () => {
  const connect = async (input: {
    existing?: ConnectionModel
    locksConnectionFirst?: boolean
    inboxId?: string
  }) => {
    const store: ConnectionStoreBinding = {
      loadAuthByForeignKey: vi.fn(),
      saveAuthByForeignKey: vi.fn(async () => true),
      insertRow: vi.fn(async () => ({ id: "satellite-1" })),
      deleteRowByForeignKey: vi.fn(),
      locksConnectionFirst: input.locksConnectionFirst,
    }
    mocks.connectionRepositoryInsert.mockResolvedValue({ id: "connection-2" })
    await upsertConnectionRow({
      tx: "tx" as never,
      workspaceId: "workspace-1",
      provider: "instagram",
      kind: input.inboxId ? "channel" : "integration",
      descriptor: { sourceId: "source-1", displayName: "Name" },
      auth,
      extraConfig: {},
      existing: input.existing,
      inboxId: input.inboxId,
      store,
      ownerId: "owner-1",
      quotaConsumption: { consumed: false, workspaceUsageIncremented: false },
    })
    return store
  }

  it("locks the existing row before the satellite write when the store asks for it", async () => {
    const store = await connect({
      existing: existingConnection,
      locksConnectionFirst: true,
    })

    expect(mocks.connectionRepositoryLock).toHaveBeenCalledWith(
      { id: "connection-1" },
      "tx",
    )
    expect(
      mocks.connectionRepositoryLock.mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(store.saveAuthByForeignKey).mock.invocationCallOrder[0],
    )
  })

  it("locks the row it takes over before the satellite write", async () => {
    mocks.connectionRepositoryFindByInboxId.mockResolvedValue({
      id: "connection-replaced",
      workspaceId: "workspace-1",
      provider: "instagramFacebook",
      inboxId: "inbox-1",
      status: "disconnected",
    })

    const store = await connect({
      inboxId: "inbox-1",
      locksConnectionFirst: true,
    })

    expect(mocks.connectionRepositoryLock).toHaveBeenCalledWith(
      { id: "connection-replaced" },
      "tx",
    )
    expect(
      mocks.connectionRepositoryLock.mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(store.insertRow).mock.invocationCallOrder[0])
  })

  it("takes no lock for any other store", async () => {
    await connect({ existing: existingConnection })

    expect(mocks.connectionRepositoryLock).not.toHaveBeenCalled()
  })

  it("locks nothing for a brand-new connection", async () => {
    await connect({ locksConnectionFirst: true })

    expect(mocks.connectionRepositoryLock).not.toHaveBeenCalled()
  })
})
