import { beforeEach, describe, expect, test, vi } from "vitest"
import { ChatbotXException, WorkspacePurgeIncompleteError } from "../../errors"

const mocks = vi.hoisted(() => ({
  businessLoggerError: vi.fn(),
  businessLoggerWarn: vi.fn(),
  resourceDeletionLog: {
    findPendingId: vi.fn(async (): Promise<string | undefined> => undefined),
    completePending: vi.fn(async () => 1),
    recordHistoricalRequest: vi.fn(async () => undefined),
  },
  teardownPaymentProviders: vi.fn(async () => undefined),
  workspaceInsert: vi.fn(),
  workspaceInsertValues: vi.fn(),
  workspaceDelete: vi.fn(),
  workspaceUpdate: vi.fn(),
  workspaceQuotaRelease: vi.fn(),
  tryConsume: vi.fn(),
  createMember: vi.fn(),
  getForUser: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  dbTransaction: vi.fn(),
  purgeWorkspaceHeavyData: vi.fn(),
  purgeWorkspaceActivity: vi.fn(),
  purgeWorkspacePosts: vi.fn(),
  purgeWorkspaceExportFiles: vi.fn(),
  purgeWorkspaceFileUploads: vi.fn(),
  dispatchAuditRecord: vi.fn(),
  hasLiveUninstallTouchingWorkspace: vi.fn(async () => false),
  bumpTemplateStoreVersion: vi.fn(async () => undefined),
  lockTenantStore: vi.fn(async () => undefined),
  hasListingsForWorkspace: vi.fn(async () => true),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  templateStoreRepository: {
    lockTenantStore: mocks.lockTenantStore,
    hasListingsForWorkspace: mocks.hasListingsForWorkspace,
  },
  templateUninstallStateRepository: {
    hasLiveUninstallTouchingWorkspace: mocks.hasLiveUninstallTouchingWorkspace,
  },
}))

vi.mock("../../template/store-cache", () => ({
  bumpTemplateStoreVersion: mocks.bumpTemplateStoreVersion,
}))

vi.mock("@chatbotx.io/analytics", () => ({
  anchoredPeriod: vi.fn(() => ({ start: new Date(), end: new Date() })),
  macRepository: { ensureWorkspaceMac: vi.fn(async () => undefined) },
}))

// `workspace/service.ts` now imports the usage service for the rollback of the
// live team-member counter; mock it so this file's narrow schema mock does not
// have to carry `workspaceUsageModel`.
vi.mock("../../workspace-usage/service", () => ({
  workspaceUsageService: {
    rollbackLiveIncrement: vi.fn(async () => undefined),
  },
}))

vi.mock("../../resource-deletion-log/service", () => ({
  resourceDeletionLogService: mocks.resourceDeletionLog,
}))

vi.mock("../../workspace-deletion-record/service", () => ({
  workspaceDeletionRecordService: {
    markPurged: vi.fn(async () => undefined),
    recordForWorkspace: vi.fn(async () => undefined),
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      userModel: { findFirst: vi.fn(async () => undefined) },
      workspaceModel: { findFirst: vi.fn(async () => undefined) },
    },
    insert: mocks.workspaceInsert,
    delete: mocks.workspaceDelete,
    transaction: mocks.dbTransaction,
  },
  describeDatabaseError: vi.fn((error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined
    if (
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      "message" in cause
    ) {
      const pgCause = cause as {
        code?: string
        detail?: string
        message?: string
        table?: string
      }
      return {
        code: pgCause.code,
        constraint: undefined,
        detail: pgCause.detail,
        message: pgCause.message,
        table: pgCause.table,
      }
    }
    return { message: error instanceof Error ? error.message : String(error) }
  }),
  eq: vi.fn((column, value) => ({ column, value })),
  inArray: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn(() => "") }),
}))

vi.mock("@chatbotx.io/database/partials", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/database/partials")>()
  return {
    ...actual,
    workspaceMemberRoles: { enum: { owner: "owner" } },
  }
})

vi.mock("@chatbotx.io/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/schema")>()),
  ROOT_TENANT_ID: "1",
  workspaceDeletionRecordModel: { workspaceId: {} },
  workspaceMemberModel: {},
  workspaceModel: {},
}))

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn(async (_key: string, resolver: () => unknown) => resolver()),
  invalidateCacheByTags: mocks.invalidateCacheByTags,
  distributedLock: {
    runExclusive: vi.fn(async ({ fn }: { fn: () => unknown }) => fn()),
  },
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  PURGE_WORKSPACES_INTERVAL_MINUTES: 30,
}))

// These suites exercise the quota-driven create path; the community
// workspace cap is covered by __tests__/workspace.service.test.ts.
vi.mock("../../keys", () => ({ isCommunity: vi.fn(() => false) }))

vi.mock("../../enterprise/tenant/service", () => ({
  tenantService: { findByOwner: vi.fn(async () => undefined) },
}))

vi.mock("../../logger", () => ({
  logger: {
    error: mocks.businessLoggerError,
    info: vi.fn(),
    warn: mocks.businessLoggerWarn,
  },
}))

vi.mock("../../quota-enforcement/service", () => ({
  quotaEnforcementService: {
    tryConsume: mocks.tryConsume,
    release: mocks.workspaceQuotaRelease,
  },
}))

vi.mock("../../user-quota/service", () => ({
  userQuotaService: {
    getForUser: mocks.getForUser,
    reconcileOwnerAfterTeardown: vi.fn(async () => undefined),
  },
}))

vi.mock("../../workspace-lifecycle/service", () => ({
  workspaceLifecycleService: {
    freezeWorkspaceRuntime: vi.fn(async () => undefined),
    disconnectWorkspaceIntegrations: vi.fn(async () => undefined),
    disconnectWorkspaceChannels: vi.fn(async () => ({
      disconnected: 0,
      pendingReleases: [],
    })),
    purgeWorkspaceHeavyData: mocks.purgeWorkspaceHeavyData,
  },
}))

vi.mock("../../workspace-lifecycle/purge-batch", () => ({
  withPurgeTimeouts: vi.fn(
    async ({
      fn,
    }: {
      fn: (tx: {
        delete: typeof mocks.workspaceDelete
        update: typeof mocks.workspaceUpdate
      }) => Promise<unknown>
    }) =>
      await fn({
        delete: mocks.workspaceDelete,
        update: mocks.workspaceUpdate,
      }),
  ),
}))

vi.mock("../../connection/state-service", () => ({
  connectionStateService: {
    releasePendingQuota: vi.fn(async () => undefined),
  },
}))

vi.mock("../../contact-activity/service", () => ({
  contactActivityService: {
    purgeWorkspace: mocks.purgeWorkspaceActivity,
  },
}))

vi.mock("../../ads-lead/export", () => ({
  adsLeadExportService: {
    purgeWorkspace: vi.fn().mockResolvedValue({ complete: true, deleted: 0 }),
  },
}))

vi.mock("../../export-file/service", () => ({
  exportFileService: {
    purgeWorkspace: mocks.purgeWorkspaceExportFiles,
  },
}))

vi.mock("../../temporary-file/service", () => ({
  temporaryFileService: {
    purgeWorkspace: mocks.purgeWorkspaceFileUploads,
  },
}))

vi.mock("../../contact-inbox-post/service", () => ({
  contactInboxPostService: {
    purgeWorkspace: mocks.purgeWorkspacePosts,
  },
}))

vi.mock("../../audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.dispatchAuditRecord,
  dispatchAuditRecordSafely: vi.fn(),
}))

vi.mock("../../pipeline/currency-refresh", () => ({
  notifyWorkspaceCurrencyChange: vi.fn(async () => undefined),
}))

vi.mock("../../workspace-member/service", () => ({
  workspaceMemberCacheTag: vi.fn((userId: string) => `member:${userId}`),
  workspaceMemberService: {
    create: mocks.createMember,
    listUserIdsByWorkspaceId: vi.fn(async () => []),
  },
  workspaceRosterCacheTag: vi.fn(
    (workspaceId: string) => `workspace-members:${workspaceId}`,
  ),
}))

vi.mock("../../template/installation-stage", () => ({
  stageSharedTemplateInstall: vi.fn(async () => null),
  stageTenantDefaultInstall: vi.fn(async () => null),
}))
vi.mock("../../template/install-intent", () => ({
  templateInstallIntentService: {
    take: vi.fn(async () => null),
    clear: vi.fn(async () => undefined),
  },
}))
vi.mock("../../template/installation-dispatch", () => ({
  dispatchStagedInstalls: vi.fn(async () => undefined),
}))

const { workspaceService } = await import("../service")
const { withPurgeTimeouts } = await import(
  "../../workspace-lifecycle/purge-batch"
)

beforeEach(() => {
  mocks.businessLoggerError.mockReset()
  mocks.businessLoggerWarn.mockReset()
  mocks.resourceDeletionLog.findPendingId.mockReset()
  mocks.resourceDeletionLog.findPendingId.mockResolvedValue(undefined)
  mocks.resourceDeletionLog.completePending.mockReset()
  mocks.resourceDeletionLog.completePending.mockResolvedValue(1)
  mocks.resourceDeletionLog.recordHistoricalRequest.mockReset()
  mocks.workspaceInsert.mockReset()
  mocks.workspaceInsertValues.mockReset()
  mocks.workspaceDelete.mockReset()
  mocks.workspaceQuotaRelease.mockReset()
  mocks.workspaceQuotaRelease.mockResolvedValue(undefined)
  mocks.tryConsume.mockReset()
  mocks.createMember.mockReset()
  mocks.createMember.mockResolvedValue(undefined)
  mocks.getForUser.mockReset()
  mocks.getForUser.mockResolvedValue(undefined)
  mocks.invalidateCacheByTags.mockReset()
  mocks.dbTransaction.mockReset()
  // `create` without a caller `tx` now owns a transaction around the row
  // writes; by default run the callback against a client that shares the
  // insert mock. Tests that need a specific `tx` still override this.
  mocks.dbTransaction.mockImplementation(
    (callback: (transaction: unknown) => unknown) => {
      // Self-referential so a nested `tx.transaction` (the MAC savepoint)
      // hands back the same client.
      const client: Record<string, unknown> = { insert: mocks.workspaceInsert }
      client.transaction = (nested: (transaction: unknown) => unknown) =>
        nested(client)
      return callback(client)
    },
  )
  mocks.purgeWorkspaceHeavyData.mockReset()
  mocks.purgeWorkspaceHeavyData.mockResolvedValue(0)
  mocks.purgeWorkspaceExportFiles.mockReset()
  mocks.purgeWorkspaceExportFiles.mockResolvedValue({
    complete: true,
    deleted: 0,
  })
  mocks.purgeWorkspaceFileUploads.mockReset()
  mocks.purgeWorkspaceFileUploads.mockResolvedValue({
    complete: true,
    deleted: 0,
  })
  mocks.purgeWorkspacePosts.mockReset()
  mocks.purgeWorkspacePosts.mockResolvedValue({ complete: true, deleted: 0 })
  mocks.purgeWorkspaceActivity.mockReset()
  mocks.purgeWorkspaceActivity.mockResolvedValue({ complete: true, deleted: 0 })
  mocks.dispatchAuditRecord.mockReset()
  mocks.bumpTemplateStoreVersion.mockReset()
  mocks.bumpTemplateStoreVersion.mockResolvedValue(undefined)
  mocks.lockTenantStore.mockReset()
  mocks.lockTenantStore.mockResolvedValue(undefined)
  mocks.hasListingsForWorkspace.mockReset()
  mocks.hasListingsForWorkspace.mockResolvedValue(true)

  mocks.workspaceInsert.mockReturnValue({
    values: mocks.workspaceInsertValues.mockReturnValue({
      returning: vi.fn().mockResolvedValue([{ id: "new-workspace" }]),
    }),
  })
  mocks.workspaceDelete.mockReturnValue({
    where: vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ id: "workspace-1" }]),
    })),
  })
  mocks.workspaceUpdate.mockReturnValue({
    set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
  })
})

describe("WorkspaceService.create", () => {
  test("throws a typed workspaceLimitReached exception when the owner's quota is exhausted", async () => {
    mocks.tryConsume.mockResolvedValue({ ok: false })

    const createWorkspace = workspaceService.create({
      data: { name: "Acme" } as never,
      createdBy: "owner-1",
    })

    await expect(createWorkspace).rejects.toMatchObject({
      code: "workspaceLimitReached",
      message: "Workspace limit reached for this plan",
    })
    await expect(createWorkspace.catch((err) => err)).resolves.toBeInstanceOf(
      ChatbotXException,
    )
    expect(mocks.workspaceInsert).not.toHaveBeenCalled()
  })

  test("creates the workspace and its owner membership when the quota allows it", async () => {
    mocks.tryConsume.mockResolvedValue({ ok: true })

    const result = await workspaceService.create({
      data: { name: "Acme", tenantId: "1" } as never,
      createdBy: "owner-1",
    })

    expect(result).toEqual({ id: "new-workspace" })
    expect(mocks.workspaceInsert).toHaveBeenCalledTimes(1)
    expect(mocks.createMember).toHaveBeenCalledTimes(1)
  })

  test("records a create audit event with the explicit workspaceId override when no tx is passed", async () => {
    mocks.tryConsume.mockResolvedValue({ ok: true })
    mocks.workspaceInsertValues.mockReturnValueOnce({
      returning: vi
        .fn()
        .mockResolvedValue([{ id: "new-workspace", name: "Acme" }]),
    })

    await workspaceService.create({
      data: { name: "Acme", tenantId: "1" } as never,
      createdBy: "owner-1",
    })

    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      userId: "owner-1",
      workspaceId: "new-workspace",
      action: "create",
      detail: "created the workspace (#new-workspace)",
    })
  })

  test("skips the create audit event when the caller passed its own transaction", async () => {
    mocks.tryConsume.mockResolvedValue({ ok: true })
    mocks.workspaceInsertValues.mockReturnValueOnce({
      returning: vi
        .fn()
        .mockResolvedValue([{ id: "new-workspace", name: "Acme" }]),
    })
    const tx: Record<string, unknown> = { insert: mocks.workspaceInsert }
    tx.transaction = (nested: (transaction: unknown) => unknown) => nested(tx)

    await workspaceService.create({
      data: { name: "Acme", tenantId: "1" } as never,
      createdBy: "owner-1",
      tx: tx as never,
    })

    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })
})

describe("WorkspaceService.purgeDueScheduled", () => {
  const setupPurgeTransactions = (
    claimedRows: { id: string; ownerId: string; tenantId: string }[],
  ) => {
    const execute = vi.fn().mockResolvedValueOnce({ rows: claimedRows })
    for (const workspace of claimedRows) {
      execute.mockResolvedValueOnce({
        rows: [
          {
            ...workspace,
            purgeStartedAt: null,
            scheduledDeletionAt: new Date(0),
          },
        ],
      })
    }
    const tx = {
      execute,
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve() }),
      }),
    }
    mocks.dbTransaction.mockImplementation(
      (callback: (transaction: unknown) => unknown) => callback(tx),
    )
  }

  test("deletes only workspaces that tear down cleanly and never aborts the run on a single failure", async () => {
    const claimedRows = [
      { id: "w1", ownerId: "o1", tenantId: "t1" },
      { id: "w2", ownerId: "o2", tenantId: "t2" },
    ]
    setupPurgeTransactions(claimedRows)

    // w1's teardown throws; w2 succeeds.
    mocks.purgeWorkspaceHeavyData.mockImplementation(
      ({ workspaceId }: { workspaceId: string }) =>
        workspaceId === "w1"
          ? Promise.reject(new Error("teardown boom"))
          : Promise.resolve(0),
    )

    // Resolves (does not throw) and counts only the workspace that succeeded.
    await expect(workspaceService.purgeDueScheduled()).resolves.toBe(1)
    // The failed workspace keeps its row; only the clean one is deleted.
    expect(mocks.workspaceDelete).toHaveBeenCalledTimes(1)
  })

  test("defers a workspace while a template uninstall holds a live lease on it", async () => {
    setupPurgeTransactions([{ id: "w1", ownerId: "o1", tenantId: "t1" }])
    mocks.purgeWorkspaceHeavyData.mockResolvedValue(0)
    mocks.hasLiveUninstallTouchingWorkspace.mockResolvedValueOnce(true)

    await expect(workspaceService.purgeDueScheduled()).resolves.toBe(0)
    // The row stays for the next run; nothing cascades under the uninstall.
    expect(mocks.workspaceDelete).not.toHaveBeenCalled()
  })

  test("locks the tenant's store, checks for listings, deletes, then bumps last, in the same transaction", async () => {
    setupPurgeTransactions([{ id: "w1", ownerId: "o1", tenantId: "t1" }])
    mocks.purgeWorkspaceHeavyData.mockResolvedValue(0)
    const order: string[] = []
    mocks.lockTenantStore.mockImplementation(() => {
      order.push("lock")
      return Promise.resolve(undefined)
    })
    mocks.hasListingsForWorkspace.mockImplementation(() => {
      order.push("check")
      return Promise.resolve(true)
    })
    mocks.workspaceDelete.mockImplementation(() => {
      order.push("delete")
      return {
        where: () => ({
          returning: () => Promise.resolve([{ id: "w1" }]),
        }),
      }
    })
    mocks.resourceDeletionLog.findPendingId.mockResolvedValue("log-1")
    mocks.resourceDeletionLog.completePending.mockImplementation(() => {
      order.push("complete-log")
      return Promise.resolve(1)
    })
    mocks.bumpTemplateStoreVersion.mockImplementation(() => {
      order.push("bump")
      return Promise.resolve(undefined)
    })

    await workspaceService.purgeDueScheduled()

    expect(order).toEqual(["lock", "check", "delete", "complete-log", "bump"])
    expect(mocks.bumpTemplateStoreVersion).toHaveBeenCalledWith(
      "t1",
      expect.anything(),
    )
  })

  test("does not bump when the workspace had no store listing", async () => {
    setupPurgeTransactions([{ id: "w1", ownerId: "o1", tenantId: "t1" }])
    mocks.purgeWorkspaceHeavyData.mockResolvedValue(0)
    mocks.hasListingsForWorkspace.mockResolvedValue(false)
    mocks.workspaceDelete.mockReturnValue({
      where: () => ({
        returning: () => Promise.resolve([{ id: "w1" }]),
      }),
    })

    await workspaceService.purgeDueScheduled()

    expect(mocks.lockTenantStore).toHaveBeenCalledWith("t1", expect.anything())
    expect(mocks.hasListingsForWorkspace).toHaveBeenCalledWith(
      "w1",
      expect.anything(),
    )
    expect(mocks.bumpTemplateStoreVersion).not.toHaveBeenCalled()
  })

  test("does not bump when the Workspace delete removed nothing", async () => {
    setupPurgeTransactions([{ id: "w1", ownerId: "o1", tenantId: "t1" }])
    mocks.purgeWorkspaceHeavyData.mockResolvedValue(0)
    mocks.workspaceDelete.mockReturnValue({
      where: () => ({ returning: () => Promise.resolve([]) }),
    })

    await workspaceService.purgeDueScheduled()

    expect(mocks.bumpTemplateStoreVersion).not.toHaveBeenCalled()
  })

  test("skips a workspace that was rescheduled before its fence is acquired", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: claimedRows })
      .mockResolvedValueOnce({ rows: [] })
    const tx = {
      execute,
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
    }
    mocks.dbTransaction.mockImplementation(
      (callback: (transaction: unknown) => unknown) => callback(tx),
    )

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.purgeWorkspaceHeavyData).not.toHaveBeenCalled()
  })

  test("resumes a workspace with an existing purge fence", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: claimedRows })
      .mockResolvedValueOnce({
        rows: [
          {
            ...claimedRows[0],
            purgeStartedAt: new Date("2026-09-30T00:00:00.000Z"),
          },
        ],
      })
    const tx = {
      execute,
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      update: vi.fn(),
    }
    mocks.dbTransaction.mockImplementation(
      (callback: (transaction: unknown) => unknown) => callback(tx),
    )

    await expect(
      workspaceService.purgeDueScheduled({
        chunkSize: 1,
        maxChunks: 1,
        teardownPaymentProviders: mocks.teardownPaymentProviders,
      }),
    ).resolves.toBe(1)

    expect(mocks.purgeWorkspaceHeavyData).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1" }),
    )
    // The store's Stripe account is let go and its PayPal webhook removed
    // before their rows go with the cascade.
    expect(mocks.teardownPaymentProviders).toHaveBeenCalledWith("w1")
    expect(tx.update).not.toHaveBeenCalled()
  })

  test("tears down up to five claimed workspaces concurrently", async () => {
    const claimedRows = Array.from({ length: 6 }, (_, index) => ({
      id: `w${index + 1}`,
      ownerId: `o${index + 1}`,
      tenantId: `t${index + 1}`,
    }))
    setupPurgeTransactions(claimedRows)

    let active = 0
    let maxActive = 0
    mocks.purgeWorkspaceHeavyData.mockImplementation(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 0))
      active -= 1
      return 0
    })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 6, maxChunks: 1 }),
    ).resolves.toBe(6)

    expect(mocks.purgeWorkspaceHeavyData).toHaveBeenCalledTimes(6)
    expect(maxActive).toBe(5)
    expect(mocks.workspaceDelete).toHaveBeenCalledTimes(6)
  })

  test("logs the underlying postgres cause when workspace row delete fails", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    setupPurgeTransactions(claimedRows)
    const pgCause = Object.assign(new Error("statement timeout"), {
      code: "57014",
      detail: "canceling statement due to statement timeout",
      table: "Workspace",
    })
    const deleteError = new Error("Failed query", { cause: pgCause })
    mocks.workspaceDelete.mockReturnValueOnce({
      where: vi.fn(() => ({
        returning: vi.fn().mockRejectedValue(deleteError),
      })),
    })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.businessLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        dbCause: {
          code: "57014",
          constraint: undefined,
          detail: "canceling statement due to statement timeout",
          message: "statement timeout",
          table: "Workspace",
        },
        err: deleteError,
        workspaceId: "w1",
      }),
      "workspace-purge: teardown failed, deferring to next run",
    )
  })

  test("defers a fenced workspace when its export file drain is incomplete", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    setupPurgeTransactions(claimedRows)
    mocks.purgeWorkspaceExportFiles.mockResolvedValue({
      complete: false,
      deleted: 3,
    })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.purgeWorkspaceExportFiles).toHaveBeenCalledWith({
      deadlineAt: expect.any(Number),
      workspaceId: "w1",
    })
    expect(mocks.workspaceDelete).not.toHaveBeenCalled()
    expect(mocks.purgeWorkspacePosts).not.toHaveBeenCalled()
  })

  test("defers a fenced workspace when its file upload drain is incomplete", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    setupPurgeTransactions(claimedRows)
    mocks.purgeWorkspaceFileUploads.mockResolvedValue({
      complete: false,
      deleted: 2,
    })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.purgeWorkspaceFileUploads).toHaveBeenCalledWith({
      deadlineAt: expect.any(Number),
      workspaceId: "w1",
    })
    expect(mocks.workspaceDelete).not.toHaveBeenCalled()
    expect(mocks.purgeWorkspacePosts).not.toHaveBeenCalled()
  })

  test("defers a fenced workspace when its post drain is incomplete", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    setupPurgeTransactions(claimedRows)
    mocks.purgeWorkspacePosts.mockResolvedValue({ complete: false, deleted: 1 })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.workspaceDelete).not.toHaveBeenCalled()
    expect(mocks.workspaceQuotaRelease).not.toHaveBeenCalled()
  })

  test("defers a fenced workspace when its contact activity drain is incomplete", async () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    setupPurgeTransactions(claimedRows)
    mocks.purgeWorkspaceActivity.mockResolvedValue({
      complete: false,
      deleted: 1,
      table: "ContactState",
    })

    await expect(
      workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
    ).resolves.toBe(0)

    expect(mocks.purgeWorkspaceActivity).toHaveBeenCalledWith({
      workspaceId: "w1",
    })
    expect(mocks.workspaceDelete).not.toHaveBeenCalled()
    expect(mocks.workspaceQuotaRelease).not.toHaveBeenCalled()
  })

  describe("deletion log", () => {
    const claimedRows = [{ id: "w1", ownerId: "o1", tenantId: "t1" }]
    const deletedRow = {
      id: "w1",
      name: "Acme",
      deletionRequestedById: "user-1",
      deletionRequestedAt: new Date("2026-11-01T00:00:00.000Z"),
    }
    const mockDeletedRow = () =>
      mocks.workspaceDelete.mockReturnValueOnce({
        where: vi.fn(() => ({
          returning: vi.fn().mockResolvedValue([deletedRow]),
        })),
      })

    test("resolves the pending row before the final transaction and completes it by id inside it", async () => {
      setupPurgeTransactions(claimedRows)
      mocks.resourceDeletionLog.findPendingId.mockResolvedValue("log-1")
      mockDeletedRow()

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(1)

      expect(mocks.resourceDeletionLog.findPendingId).toHaveBeenCalledWith({
        resource: { type: "workspace", id: "w1", workspaceId: "w1" },
        tx: expect.objectContaining({ delete: mocks.workspaceDelete }),
      })
      expect(mocks.resourceDeletionLog.completePending).toHaveBeenCalledWith({
        id: "log-1",
        tx: expect.objectContaining({ delete: mocks.workspaceDelete }),
      })
      expect(
        mocks.resourceDeletionLog.recordHistoricalRequest,
      ).not.toHaveBeenCalled()
      // The unindexed lookup must not run under the final transaction's timeout.
      expect(
        mocks.resourceDeletionLog.findPendingId.mock.invocationCallOrder[0],
      ).toBeLessThan(mocks.workspaceDelete.mock.invocationCallOrder[0])
    })

    test("records a workspace scheduled before the log existed as completed, from what it stored", async () => {
      setupPurgeTransactions(claimedRows)
      mockDeletedRow()

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(1)

      expect(mocks.resourceDeletionLog.completePending).not.toHaveBeenCalled()
      expect(
        mocks.resourceDeletionLog.recordHistoricalRequest,
      ).toHaveBeenCalledWith({
        resource: {
          type: "workspace",
          id: "w1",
          workspaceId: "w1",
          name: "Acme",
        },
        status: "completed",
        requestedByUserId: "user-1",
        requestedAt: deletedRow.deletionRequestedAt,
        tx: expect.objectContaining({ delete: mocks.workspaceDelete }),
      })
    })

    test("does not duplicate a row whose pending request is no longer pending", async () => {
      setupPurgeTransactions(claimedRows)
      mocks.resourceDeletionLog.findPendingId.mockResolvedValue("log-1")
      mocks.resourceDeletionLog.completePending.mockResolvedValue(0)
      mockDeletedRow()

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(1)

      expect(
        mocks.resourceDeletionLog.recordHistoricalRequest,
      ).not.toHaveBeenCalled()
      expect(mocks.businessLoggerWarn).toHaveBeenCalledWith(
        { workspaceId: "w1", pendingLogId: "log-1" },
        "workspace-purge: deletion log row was no longer pending",
      )
    })

    test("leaves the workspace for the next run when completing the log fails", async () => {
      setupPurgeTransactions(claimedRows)
      mocks.resourceDeletionLog.findPendingId.mockResolvedValue("log-1")
      mocks.resourceDeletionLog.completePending.mockRejectedValue(
        new Error("log update failed"),
      )
      mockDeletedRow()

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(0)

      expect(mocks.businessLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "w1" }),
        "workspace-purge: teardown failed, deferring to next run",
      )
    })

    test("defers the purge when the pending lookup times out, without deleting the workspace", async () => {
      setupPurgeTransactions(claimedRows)
      mocks.resourceDeletionLog.findPendingId.mockRejectedValue(
        new WorkspacePurgeIncompleteError("w1", "ResourceDeletionLog"),
      )

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(0)

      expect(mocks.workspaceDelete).not.toHaveBeenCalled()
      expect(mocks.resourceDeletionLog.completePending).not.toHaveBeenCalled()
    })

    test("does not start the final delete when the pending lookup finishes after the deadline", async () => {
      setupPurgeTransactions(claimedRows)
      const PURGE_BUDGET_EXCEEDED_MS = 46 * 60 * 1000
      const realNow = Date.now()
      mocks.resourceDeletionLog.findPendingId.mockImplementation(() => {
        vi.spyOn(Date, "now").mockReturnValue(
          realNow + PURGE_BUDGET_EXCEEDED_MS,
        )
        return Promise.resolve(undefined)
      })

      try {
        await expect(
          workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
        ).resolves.toBe(0)
      } finally {
        vi.restoreAllMocks()
      }

      expect(mocks.workspaceDelete).not.toHaveBeenCalled()
    })

    test("runs the pending lookup under the purge timeouts", async () => {
      setupPurgeTransactions(claimedRows)
      mockDeletedRow()

      await workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 })

      expect(withPurgeTimeouts).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "ResourceDeletionLog",
          workspaceId: "w1",
        }),
      )
    })

    test("writes nothing to the log when the workspace row was not deleted", async () => {
      setupPurgeTransactions(claimedRows)
      mocks.resourceDeletionLog.findPendingId.mockResolvedValue("log-1")
      mocks.workspaceDelete.mockReturnValueOnce({
        where: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([]) })),
      })

      await expect(
        workspaceService.purgeDueScheduled({ chunkSize: 1, maxChunks: 1 }),
      ).resolves.toBe(0)

      expect(mocks.resourceDeletionLog.completePending).not.toHaveBeenCalled()
      expect(
        mocks.resourceDeletionLog.recordHistoricalRequest,
      ).not.toHaveBeenCalled()
    })
  })
})
