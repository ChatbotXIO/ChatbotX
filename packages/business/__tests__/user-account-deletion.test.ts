import { db } from "@chatbotx.io/database/client"
// biome-ignore lint/performance/noNamespaceImport: replaces the imported batch drainer in place
import * as conversationRepository from "@chatbotx.io/database/repositories"
import {
  accountApiTokenRepository,
  auditLogRepository,
  authAccountRepository,
  connectLinkBundleRepository,
  contactNoteRepository,
  conversationParticipantRepository,
  mobileRefreshTokenRepository,
  oauthAccessTokenRepository,
  oauthConsentRepository,
  oauthRefreshTokenRepository,
  platformAdminRepository,
  sessionRepository,
  tenantRepository,
  userDeviceTokenRepository,
  userRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { QuotaJobAction, quotaQueue } from "@chatbotx.io/worker-config"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import { accountApiTokenService } from "../src/account-api-token/service"
import { tenantService } from "../src/enterprise/tenant/service"
import { resourceDeletionLogService } from "../src/resource-deletion-log/service"
import { isBillingEnabled } from "../src/user/entitlements"
import { userService } from "../src/user/service"
import { userQuotaService } from "../src/user-quota/service"
import { releaseSubAccountSlot } from "../src/user-quota/sub-accounts"
import { workspaceService } from "../src/workspace/service"
import { workspaceMemberService } from "../src/workspace-member/service"

// Runs the real gate unless a test overrides it (enterprise deployments).
vi.mock("../src/user/entitlements", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/user/entitlements")>()
  return { ...original, isBillingEnabled: vi.fn(original.isBillingEnabled) }
})

vi.mock("../src/user-quota/sub-accounts", () => ({
  isTenantSignupPlanReady: vi.fn(),
  releaseSubAccountSlot: vi.fn().mockResolvedValue(undefined),
  reserveSubAccountSlot: vi.fn(),
}))

const dueUser = {
  deletionRequestedAt: new Date("2026-11-11T12:00:00.000Z"),
  id: "user-1",
  isAnonymous: false,
  scheduledDeletionAt: new Date("2026-11-12T11:00:00.000Z"),
  tenantId: "1",
}

beforeEach(() => {
  vi.spyOn(tenantRepository, "setStatusByOwner").mockResolvedValue(undefined)
  vi.spyOn(accountApiTokenRepository, "deleteAllForUser").mockResolvedValue([])
  vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
  vi.spyOn(connectLinkBundleRepository, "revokeByIssuerUser").mockResolvedValue(
    0,
  )
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"))
})

afterEach(() => {
  vi.mocked(releaseSubAccountSlot).mockClear()
  vi.mocked(isBillingEnabled).mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const mockTransaction = (transaction: Record<string, unknown> = {}) => {
  transaction.execute ??= vi.fn()
  vi.spyOn(db, "transaction").mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>) => await run(transaction),
  )
}

describe("userService.requestAccountDeletion", () => {
  test("returns the original deadline without repeating side effects", async () => {
    const scheduledDeletionAt = new Date("2026-11-13T12:00:00.000Z")
    const finalize = vi
      .spyOn(
        workspaceMemberService,
        "finalizeAccountDeletionMembershipRemovals",
      )
      .mockResolvedValue()
    const markDeletionRequested = vi
      .spyOn(userRepository, "markDeletionRequested")
      .mockResolvedValue()
    const clearConnectionAuthorizations = vi
      .spyOn(userRepository, "clearConnectionAuthorizations")
      .mockResolvedValue()
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue({
      ...dueUser,
      scheduledDeletionAt,
    } as never)
    mockTransaction({
      query: {
        tenantModel: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    })

    await expect(
      userService.requestAccountDeletion({
        actor: { userId: "user-1" },
        userId: "user-1",
      }),
    ).resolves.toEqual({ scheduledDeletionAt })

    expect(markDeletionRequested).not.toHaveBeenCalled()
    expect(clearConnectionAuthorizations).toHaveBeenCalledWith(
      "user-1",
      expect.anything(),
    )
    expect(finalize).toHaveBeenCalledWith([])
  })

  test("schedules owned workspaces, revokes credentials, and records the request", async () => {
    const transaction = {
      query: {
        tenantModel: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    }
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue({
      ...dueUser,
      deletionRequestedAt: null,
      scheduledDeletionAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([
      { id: "workspace-1", scheduledDeletionAt: null },
      {
        id: "workspace-2",
        scheduledDeletionAt: new Date("2026-11-13T12:00:00.000Z"),
      },
    ])
    vi.spyOn(workspaceService, "scheduleDeletion").mockResolvedValue(
      {} as never,
    )
    vi.spyOn(workspaceService, "finalizeScheduledDeletion").mockResolvedValue()
    vi.spyOn(
      workspaceMemberService,
      "removeForAccountDeletion",
    ).mockResolvedValue([{ userId: "user-1", workspaceId: "workspace-3" }])
    vi.spyOn(
      workspaceMemberService,
      "finalizeAccountDeletionMembershipRemovals",
    ).mockResolvedValue()
    vi.spyOn(resourceDeletionLogService, "recordRequest").mockResolvedValue()
    vi.spyOn(userRepository, "markDeletionRequested").mockResolvedValue()
    vi.spyOn(sessionRepository, "deleteByUserId").mockResolvedValue()
    vi.spyOn(
      mobileRefreshTokenRepository,
      "revokeAllForUser",
    ).mockResolvedValue()
    vi.spyOn(userDeviceTokenRepository, "deleteByUserId").mockResolvedValue()
    vi.spyOn(accountApiTokenRepository, "deleteAllForUser").mockResolvedValue([
      "t1",
      "t2",
    ])
    const revokeByCredential = vi
      .spyOn(connectLinkBundleRepository, "revokeByIssuerCredential")
      .mockResolvedValue(0)
    vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
    vi.spyOn(oauthAccessTokenRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(oauthConsentRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(oauthRefreshTokenRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(authAccountRepository, "clearTokensByUserId").mockResolvedValue()
    vi.spyOn(
      userRepository,
      "clearConnectionAuthorizations",
    ).mockResolvedValue()
    mockTransaction(transaction)

    const result = await userService.requestAccountDeletion({
      actor: { userId: "user-1" },
      userId: "user-1",
    })

    expect(result.scheduledDeletionAt).toBeInstanceOf(Date)
    expect(workspaceService.scheduleDeletion).toHaveBeenCalledWith({
      actorId: "user-1",
      id: "workspace-1",
      tx: transaction,
    })
    // Agency credentials die in the same transaction as the request.
    expect(accountApiTokenRepository.deleteAllForUser).toHaveBeenCalledWith(
      "user-1",
      transaction,
    )
    // Links the user issued directly die in the same transaction too.
    expect(connectLinkBundleRepository.revokeByIssuerUser).toHaveBeenCalledWith(
      { issuerUserId: "user-1" },
      transaction,
    )
    for (const id of ["t1", "t2"]) {
      expect(revokeByCredential).toHaveBeenCalledWith(
        { issuerCredentialId: `account:${id}` },
        transaction,
      )
    }
    // The token-row cache is busted after commit so revocation is immediate.
    expect(accountApiTokenService.invalidateForUser).toHaveBeenCalledWith(
      "user-1",
    )
    expect(mobileRefreshTokenRepository.revokeAllForUser).toHaveBeenCalledWith(
      "user-1",
      expect.any(Date),
      transaction,
    )
    expect(authAccountRepository.clearTokensByUserId).toHaveBeenCalledWith(
      "user-1",
      transaction,
    )
    expect(userRepository.clearConnectionAuthorizations).toHaveBeenCalledWith(
      "user-1",
      transaction,
    )
  })

  test("invalidates scheduled workspace caches only after the deletion transaction commits", async () => {
    const transaction = {
      query: {
        tenantModel: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    }
    const { promise: commitBarrier, resolve: releaseCommit } =
      Promise.withResolvers<void>()
    const { promise: transactionWorkDone, resolve: resolveTransactionWork } =
      Promise.withResolvers<void>()
    vi.spyOn(db, "transaction").mockImplementation(async (run) => {
      const result = await run(transaction)
      resolveTransactionWork()
      await commitBarrier
      return result
    })
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue({
      ...dueUser,
      deletionRequestedAt: null,
      scheduledDeletionAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([
      { id: "workspace-1", scheduledDeletionAt: null },
      { id: "workspace-2", scheduledDeletionAt: null },
    ])
    vi.spyOn(workspaceService, "scheduleDeletion").mockResolvedValue(
      {} as never,
    )
    vi.spyOn(
      workspaceMemberService,
      "removeForAccountDeletion",
    ).mockResolvedValue([])
    vi.spyOn(
      workspaceMemberService,
      "finalizeAccountDeletionMembershipRemovals",
    ).mockResolvedValue()
    vi.spyOn(resourceDeletionLogService, "recordRequest").mockResolvedValue()
    vi.spyOn(userRepository, "markDeletionRequested").mockResolvedValue()
    vi.spyOn(sessionRepository, "deleteByUserId").mockResolvedValue()
    vi.spyOn(
      mobileRefreshTokenRepository,
      "revokeAllForUser",
    ).mockResolvedValue()
    vi.spyOn(userDeviceTokenRepository, "deleteByUserId").mockResolvedValue()
    vi.spyOn(accountApiTokenRepository, "deleteAllForUser").mockResolvedValue(
      [],
    )
    vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
    vi.spyOn(oauthAccessTokenRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(oauthConsentRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(oauthRefreshTokenRepository, "deleteByUserId").mockResolvedValue(0)
    vi.spyOn(authAccountRepository, "clearTokensByUserId").mockResolvedValue()
    vi.spyOn(
      userRepository,
      "clearConnectionAuthorizations",
    ).mockResolvedValue()
    const workspaceServicePrivate = workspaceService as unknown as {
      invalidateWorkspaceCache: (id: string, tx: unknown) => Promise<void>
    }
    const invalidateWorkspaceCache = vi
      .spyOn(workspaceServicePrivate, "invalidateWorkspaceCache")
      .mockResolvedValue()

    const request = userService.requestAccountDeletion({
      actor: { userId: "user-1" },
      userId: "user-1",
    })
    await transactionWorkDone

    expect(invalidateWorkspaceCache).not.toHaveBeenCalled()

    releaseCommit()
    await request

    expect(invalidateWorkspaceCache).toHaveBeenNthCalledWith(
      1,
      "workspace-1",
      db,
    )
    expect(invalidateWorkspaceCache).toHaveBeenNthCalledWith(
      2,
      "workspace-2",
      db,
    )
  })
})

const spyOnSchedule = () =>
  vi.spyOn(
    userService as unknown as {
      scheduleAccountDeletion: (props: unknown) => Promise<unknown>
    },
    "scheduleAccountDeletion",
  )

describe("userService.requestSubAccountDeletion", () => {
  test("refuses when the actor targets themselves", async () => {
    const schedule = spyOnSchedule()

    await expect(
      userService.requestSubAccountDeletion({
        actorId: "reseller-1",
        userId: "reseller-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(schedule).not.toHaveBeenCalled()
  })

  test("refuses an actor that owns no tenant", async () => {
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue(undefined)
    const schedule = spyOnSchedule()

    await expect(
      userService.requestSubAccountDeletion({
        actorId: "user-2",
        userId: "sub-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(schedule).not.toHaveBeenCalled()
  })

  test("schedules with the reseller as actor, scoped to its tenant", async () => {
    const scheduledDeletionAt = new Date("2026-11-13T12:00:00.000Z")
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue({
      id: "tenant-1",
    } as never)
    const schedule = spyOnSchedule().mockResolvedValue({ scheduledDeletionAt })

    await expect(
      userService.requestSubAccountDeletion({
        actorId: "reseller-1",
        userId: "sub-1",
      }),
    ).resolves.toEqual({ scheduledDeletionAt })
    expect(schedule).toHaveBeenCalledWith({
      actorId: "reseller-1",
      tenantId: "tenant-1",
      userId: "sub-1",
    })
  })

  test("404s and changes nothing for a user of another tenant", async () => {
    stubScheduleSideEffects()
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue({
      id: "tenant-1",
    } as never)
    const markDeletionRequested = vi.spyOn(
      userRepository,
      "markDeletionRequested",
    )
    mockTransaction()

    await expect(
      userService.requestSubAccountDeletion({
        actorId: "reseller-1",
        userId: "user-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(markDeletionRequested).not.toHaveBeenCalled()
  })
})

describe("userService.getSubAccountRemovalOverview", () => {
  test("maps the owned-workspace sample and total within the tenant", async () => {
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue({
      id: "tenant-1",
    } as never)
    vi.spyOn(userRepository, "findById").mockResolvedValue({
      id: "sub-1",
      tenantId: "tenant-1",
    } as never)
    const listOwnedSample = vi
      .spyOn(workspaceRepository, "listOwnedSample")
      .mockResolvedValue({ total: 5, workspaces: [{ id: "w1", name: "One" }] })

    await expect(
      userService.getSubAccountRemovalOverview({
        actorId: "reseller-1",
        userId: "sub-1",
      }),
    ).resolves.toEqual({
      totalWorkspaces: 5,
      workspaces: [{ id: "w1", name: "One" }],
    })
    expect(listOwnedSample).toHaveBeenCalledWith({
      limit: 3,
      ownerId: "sub-1",
      tenantId: "tenant-1",
    })
  })

  test("404s without reading workspaces for a user of another tenant", async () => {
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue({
      id: "tenant-1",
    } as never)
    vi.spyOn(userRepository, "findById").mockResolvedValue({
      id: "other-1",
      tenantId: "tenant-2",
    } as never)
    const listOwnedSample = vi.spyOn(workspaceRepository, "listOwnedSample")

    await expect(
      userService.getSubAccountRemovalOverview({
        actorId: "reseller-1",
        userId: "other-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(listOwnedSample).not.toHaveBeenCalled()
  })

  test("refuses an actor that owns no tenant", async () => {
    vi.spyOn(tenantService, "findByOwner").mockResolvedValue(undefined)

    await expect(
      userService.getSubAccountRemovalOverview({
        actorId: "user-2",
        userId: "sub-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
  })
})

describe("userService.purgeDeletedUser", () => {
  beforeEach(() => {
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue(undefined)
  })

  test("drains every reference table in bounded batches until no rows remain", async () => {
    mockTransaction()
    vi.spyOn(conversationRepository, "unassignUserBatch")
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0)
    vi.spyOn(auditLogRepository, "detachUserBatch").mockResolvedValue(0)
    vi.spyOn(contactNoteRepository, "detachAuthorBatch").mockResolvedValue(0)
    vi.spyOn(
      conversationParticipantRepository,
      "deleteByUserBatch",
    ).mockResolvedValue(0)

    await expect(userService.drainUserReferences("user-1")).resolves.toBe(true)

    expect(conversationRepository.unassignUserBatch).toHaveBeenCalledTimes(2)
    expect(contactNoteRepository.detachAuthorBatch).toHaveBeenCalledWith(
      "user-1",
      5000,
      expect.anything(),
    )
  })

  test("postpones a pending reference drain so it cannot starve the due queue", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(false)
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )

    expect(userRepository.postponePurge).toHaveBeenCalledWith({
      userId: "user-1",
      until: new Date("2026-11-12T13:00:00.000Z"),
    })
  })

  test("reschedules an owned workspace whose deletion was canceled", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([
      { id: "workspace-1", scheduledDeletionAt: null },
    ])
    vi.spyOn(workspaceService, "scheduleDeletion").mockResolvedValue(
      {} as never,
    )
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )

    expect(workspaceService.scheduleDeletion).toHaveBeenCalledWith({
      actorId: "user-1",
      id: "workspace-1",
    })
  })

  test("postpones a failed purge so one user cannot block the due queue", async () => {
    const failure = new Error("database timeout")
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockRejectedValue(failure)
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()

    await expect(userService.purgeDeletedUser(dueUser.id)).rejects.toBe(failure)

    expect(userRepository.postponePurge).toHaveBeenCalledWith({
      userId: "user-1",
      until: new Date("2026-11-12T13:00:00.000Z"),
    })
  })

  test("completes the pending deletion record after deleting a due user", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(userRepository, "deleteIfDue").mockResolvedValue(true)
    vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
      "deletion-log-1",
    )
    const complete = vi
      .spyOn(resourceDeletionLogService, "completePending")
      .mockResolvedValue(1)
    mockTransaction()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "deleted",
    )

    expect(complete).toHaveBeenCalledWith({
      id: "deletion-log-1",
      tx: expect.anything(),
    })
  })

  describe("sub-account slot release", () => {
    const purge = async (user: Record<string, unknown>) => {
      vi.spyOn(userService, "findById").mockResolvedValue(user as never)
      vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
      vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
      vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
        user as never,
      )
      vi.spyOn(userRepository, "deleteIfDue").mockResolvedValue(true)
      vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
        "log-1",
      )
      vi.spyOn(resourceDeletionLogService, "completePending").mockResolvedValue(
        1,
      )
      mockTransaction()
      return await userService.purgeDeletedUser("user-1")
    }

    test("releases the owner's slot when a tenant sub-account is deleted", async () => {
      const release = vi.mocked(releaseSubAccountSlot)

      await expect(purge({ ...dueUser, tenantId: "tenant-1" })).resolves.toBe(
        "deleted",
      )

      expect(release).toHaveBeenCalledWith("tenant-1")
    })

    test("does not release for a root-tenant user", async () => {
      const release = vi.mocked(releaseSubAccountSlot)

      await purge(dueUser)

      expect(release).not.toHaveBeenCalled()
    })

    test("does not release for an anonymous user", async () => {
      const release = vi.mocked(releaseSubAccountSlot)

      await purge({ ...dueUser, tenantId: "tenant-1", isAnonymous: true })

      expect(release).not.toHaveBeenCalled()
    })

    test("a failed release never fails the purge", async () => {
      vi.mocked(releaseSubAccountSlot).mockRejectedValue(
        new Error("redis down"),
      )

      await expect(purge({ ...dueUser, tenantId: "tenant-1" })).resolves.toBe(
        "deleted",
      )
    })
  })

  test("is an idempotent no-op after an earlier run deleted the user", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(undefined)
    const transaction = vi.spyOn(db, "transaction")

    await expect(userService.purgeDeletedUser("user-1")).resolves.toBe("notDue")

    expect(transaction).not.toHaveBeenCalled()
  })
})

const stubScheduleSideEffects = () => {
  vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue({
    ...dueUser,
    deletionRequestedAt: null,
    scheduledDeletionAt: null,
  } as never)
  vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
  vi.spyOn(
    workspaceMemberService,
    "removeForAccountDeletion",
  ).mockResolvedValue([])
  vi.spyOn(
    workspaceMemberService,
    "finalizeAccountDeletionMembershipRemovals",
  ).mockResolvedValue()
  vi.spyOn(resourceDeletionLogService, "recordRequest").mockResolvedValue()
  vi.spyOn(userRepository, "markDeletionRequested").mockResolvedValue()
  vi.spyOn(sessionRepository, "deleteByUserId").mockResolvedValue()
  vi.spyOn(mobileRefreshTokenRepository, "revokeAllForUser").mockResolvedValue()
  vi.spyOn(userDeviceTokenRepository, "deleteByUserId").mockResolvedValue()
  vi.spyOn(oauthAccessTokenRepository, "deleteByUserId").mockResolvedValue(0)
  vi.spyOn(oauthConsentRepository, "deleteByUserId").mockResolvedValue(0)
  vi.spyOn(oauthRefreshTokenRepository, "deleteByUserId").mockResolvedValue(0)
  vi.spyOn(authAccountRepository, "clearTokensByUserId").mockResolvedValue()
  vi.spyOn(userRepository, "clearConnectionAuthorizations").mockResolvedValue()
}

describe("userService.requestUserDeletionByAdmin", () => {
  const transaction = {}

  beforeEach(() => {
    // With billing on, a request that goes through also enqueues a job.
    vi.mocked(isBillingEnabled).mockResolvedValue(true)
    stubScheduleSideEffects()
    vi.spyOn(quotaQueue, "add").mockResolvedValue("" as never)
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue(undefined)
    vi.spyOn(platformAdminRepository, "findForAuth").mockResolvedValue(
      undefined,
    )
    mockTransaction(transaction)
  })

  const request = (userId = "user-1") =>
    userService.requestUserDeletionByAdmin({ actorId: "admin-1", userId })

  const stubTenantOwner = () =>
    vi.mocked(tenantRepository.findByOwner).mockResolvedValue({
      id: "tenant-1",
      ownerId: "user-1",
      status: "active",
    })

  const stubPlatformAdmin = () =>
    vi.mocked(platformAdminRepository.findForAuth).mockResolvedValue({
      role: "support",
      userId: "user-1",
    } as never)

  const stubLockedUser = (user: Record<string, unknown>) =>
    vi.mocked(userRepository.findForAccountDeletion).mockResolvedValue({
      ...dueUser,
      ...user,
    } as never)

  const expectNothingChanged = () => {
    expect(tenantRepository.setStatusByOwner).not.toHaveBeenCalled()
    expect(userRepository.markDeletionRequested).not.toHaveBeenCalled()
    expect(resourceDeletionLogService.recordRequest).not.toHaveBeenCalled()
    expect(sessionRepository.deleteByUserId).not.toHaveBeenCalled()
    expect(quotaQueue.add).not.toHaveBeenCalled()
  }

  test("refuses a reseller tenant owner", async () => {
    stubTenantOwner()

    await expect(request()).rejects.toMatchObject({
      code: "accountOwnsTenant",
      httpStatusCode: 409,
    })
    expect(tenantRepository.findByOwner).toHaveBeenCalledWith(
      "user-1",
      transaction,
    )
    expectNothingChanged()
  })

  test("refuses a platform admin", async () => {
    stubPlatformAdmin()

    await expect(request()).rejects.toMatchObject({
      code: "accountIsPlatformAdmin",
      httpStatusCode: 409,
    })
    expect(platformAdminRepository.findForAuth).toHaveBeenCalledWith(
      "user-1",
      transaction,
    )
    expectNothingChanged()
  })

  test("refuses a user already pending deletion", async () => {
    stubLockedUser({})

    await expect(request()).rejects.toMatchObject({
      code: "accountDeletionPending",
      httpStatusCode: 409,
    })
    expectNothingChanged()
  })

  test("reports tenant ownership, then admin role, before pending deletion", async () => {
    stubLockedUser({})
    stubPlatformAdmin()
    await expect(request()).rejects.toMatchObject({
      code: "accountIsPlatformAdmin",
    })

    stubTenantOwner()
    await expect(request()).rejects.toMatchObject({ code: "accountOwnsTenant" })
  })

  test("404s for a user of another tenant", async () => {
    stubLockedUser({
      deletionRequestedAt: null,
      scheduledDeletionAt: null,
      tenantId: "tenant-2",
    })

    await expect(request()).rejects.toMatchObject({
      code: "notFound",
      httpStatusCode: 404,
    })
    expectNothingChanged()
  })

  test("refuses the actor themself", async () => {
    await expect(request("admin-1")).rejects.toMatchObject({
      code: "forbidden",
      httpStatusCode: 403,
    })
    expectNothingChanged()
  })

  test("schedules an ordinary user with the admin as the requester", async () => {
    // Billing off but a published plan: the gate reads the target's own quota.
    vi.stubEnv("NEXT_PUBLIC_EDITION", "enterprise")
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.mocked(isBillingEnabled).mockResolvedValue(false)
    vi.spyOn(userQuotaService, "getPlanStatus").mockResolvedValue("active")
    vi.mocked(workspaceRepository.listByOwner).mockResolvedValue([
      { id: "workspace-1", scheduledDeletionAt: null },
    ])
    vi.spyOn(workspaceService, "scheduleDeletion").mockResolvedValue(
      {} as never,
    )
    vi.spyOn(workspaceService, "finalizeScheduledDeletion").mockResolvedValue()

    await expect(request()).resolves.toEqual({
      scheduledDeletionAt: expect.any(Date),
    })

    expect(resourceDeletionLogService.recordRequest).toHaveBeenCalledWith({
      requestedByUserId: "admin-1",
      resource: { id: "user-1", type: "user" },
      status: "pending",
      tx: transaction,
    })
    expect(workspaceService.scheduleDeletion).toHaveBeenCalledWith({
      actorId: "admin-1",
      id: "workspace-1",
      tx: transaction,
    })
    expect(workspaceService.finalizeScheduledDeletion).toHaveBeenCalledWith({
      actorId: "admin-1",
      id: "workspace-1",
    })
    // Everything deleted or revoked is the target's, never the admin's.
    expect(tenantRepository.setStatusByOwner).toHaveBeenCalledWith(
      "user-1",
      "suspended",
      transaction,
    )
    expect(workspaceRepository.listByOwner).toHaveBeenCalledWith(
      { ownerId: "user-1" },
      transaction,
    )
    expect(
      workspaceMemberService.removeForAccountDeletion,
    ).toHaveBeenCalledWith({ tx: transaction, userId: "user-1" })
    for (const revoke of [
      accountApiTokenRepository.deleteAllForUser,
      oauthConsentRepository.deleteByUserId,
      oauthRefreshTokenRepository.deleteByUserId,
      oauthAccessTokenRepository.deleteByUserId,
      sessionRepository.deleteByUserId,
      userDeviceTokenRepository.deleteByUserId,
      authAccountRepository.clearTokensByUserId,
      userRepository.clearConnectionAuthorizations,
    ]) {
      expect(revoke).toHaveBeenCalledWith("user-1", transaction)
    }
    expect(mobileRefreshTokenRepository.revokeAllForUser).toHaveBeenCalledWith(
      "user-1",
      expect.any(Date),
      transaction,
    )
    expect(connectLinkBundleRepository.revokeByIssuerUser).toHaveBeenCalledWith(
      { issuerUserId: "user-1" },
      transaction,
    )
    expect(accountApiTokenService.invalidateForUser).toHaveBeenCalledWith(
      "user-1",
    )
    expect(userRepository.markDeletionRequested).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      transaction,
    )
    expect(userQuotaService.getPlanStatus).toHaveBeenCalledWith("user-1")
    expect(quotaQueue.add).toHaveBeenCalledExactlyOnceWith(
      QuotaJobAction.closeBillingForDeletedUser,
      {
        type: QuotaJobAction.closeBillingForDeletedUser,
        data: { userId: "user-1" },
      },
      expect.objectContaining({ jobId: "closeBilling-user-1" }),
    )
  })
})

const tenantTransaction = (tenant: unknown) => ({
  query: { tenantModel: { findFirst: vi.fn().mockResolvedValue(tenant) } },
})

describe("userService reseller account deletion", () => {
  test("schedules a reseller and suspends its tenant in the transaction", async () => {
    stubScheduleSideEffects()
    const suspendInTx = vi
      .spyOn(tenantRepository, "setStatusByOwner")
      .mockResolvedValue("tenant-1")
    const invalidate = vi
      .spyOn(tenantService, "invalidateStatusCaches")
      .mockResolvedValue()
    mockTransaction(tenantTransaction({ id: "tenant-1" }))

    await expect(
      userService.requestAccountDeletion({
        actor: { userId: "user-1" },
        userId: "user-1",
      }),
    ).resolves.toEqual({ scheduledDeletionAt: expect.any(Date) })

    expect(suspendInTx).toHaveBeenCalledWith(
      "user-1",
      "suspended",
      expect.anything(),
    )
    expect(invalidate).toHaveBeenCalledWith("tenant-1", "user-1")
  })

  test("does not bust tenant caches for a non-reseller", async () => {
    stubScheduleSideEffects()
    vi.spyOn(tenantRepository, "setStatusByOwner").mockResolvedValue(undefined)
    const invalidate = vi
      .spyOn(tenantService, "invalidateStatusCaches")
      .mockResolvedValue()
    mockTransaction(tenantTransaction(undefined))

    await userService.requestAccountDeletion({
      actor: { userId: "user-1" },
      userId: "user-1",
    })

    expect(invalidate).not.toHaveBeenCalled()
  })

  test("pages past a permanently failing sub-account so later ones are still scheduled", async () => {
    vi.spyOn(tenantRepository, "listDeletingOwnerTenants").mockResolvedValue([
      { tenantId: "tenant-1", ownerId: "owner-1" },
    ])
    const list = vi
      .spyOn(userRepository, "listTenantSubAccountsAwaitingDeletion")
      .mockResolvedValueOnce([{ userId: "sub-1", tenantId: "tenant-1" }])
      .mockResolvedValueOnce([{ userId: "sub-2", tenantId: "tenant-1" }])
      .mockResolvedValueOnce([])
    vi.spyOn(
      userService as unknown as {
        scheduleAccountDeletion: (props: unknown) => Promise<unknown>
      },
      "scheduleAccountDeletion",
    )
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({})

    await expect(
      userService.requestTenantSubAccountDeletions({ limit: 1 }),
    ).resolves.toBe(1)

    expect(list).toHaveBeenNthCalledWith(2, {
      tenantIds: ["tenant-1"],
      afterUserId: "sub-1",
      limit: 1,
    })
  })

  test("stops after maxUsers and leaves the rest for the next run", async () => {
    vi.spyOn(tenantRepository, "listDeletingOwnerTenants").mockResolvedValue([
      { tenantId: "tenant-1", ownerId: "owner-1" },
    ])
    const list = vi
      .spyOn(userRepository, "listTenantSubAccountsAwaitingDeletion")
      .mockResolvedValueOnce([
        { userId: "sub-1", tenantId: "tenant-1" },
        { userId: "sub-2", tenantId: "tenant-1" },
      ])
      .mockResolvedValue([{ userId: "sub-3", tenantId: "tenant-1" }])
    vi.spyOn(
      userService as unknown as {
        scheduleAccountDeletion: (props: unknown) => Promise<unknown>
      },
      "scheduleAccountDeletion",
    ).mockResolvedValue({})

    await expect(
      userService.requestTenantSubAccountDeletions({ limit: 2, maxUsers: 2 }),
    ).resolves.toBe(2)
    expect(list).toHaveBeenCalledTimes(1)
  })

  test("returns early when no reseller owner is deleting", async () => {
    vi.spyOn(tenantRepository, "listDeletingOwnerTenants").mockResolvedValue([])
    const list = vi.spyOn(
      userRepository,
      "listTenantSubAccountsAwaitingDeletion",
    )
    await expect(userService.requestTenantSubAccountDeletions()).resolves.toBe(
      0,
    )
    expect(list).not.toHaveBeenCalled()
  })

  test("requests each sub-account as the owner and continues past a failure", async () => {
    vi.spyOn(tenantRepository, "listDeletingOwnerTenants").mockResolvedValue([
      { tenantId: "tenant-1", ownerId: "owner-1" },
    ])
    vi.spyOn(userRepository, "listTenantSubAccountsAwaitingDeletion")
      .mockResolvedValueOnce([
        { userId: "sub-1", tenantId: "tenant-1" },
        { userId: "sub-2", tenantId: "tenant-1" },
      ])
      .mockResolvedValue([])
    const schedule = vi
      .spyOn(
        userService as unknown as {
          scheduleAccountDeletion: (props: unknown) => Promise<unknown>
        },
        "scheduleAccountDeletion",
      )
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({})

    await expect(
      userService.requestTenantSubAccountDeletions({ limit: 10 }),
    ).resolves.toBe(1)

    expect(schedule).toHaveBeenNthCalledWith(1, {
      actorId: "owner-1",
      tenantId: "tenant-1",
      userId: "sub-1",
    })
    expect(schedule).toHaveBeenNthCalledWith(2, {
      actorId: "owner-1",
      tenantId: "tenant-1",
      userId: "sub-2",
    })
  })

  test("keeps the owner pending while the tenant still has sub-accounts", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue({
      id: "tenant-1",
      ownerId: "user-1",
      status: "suspended",
    })
    vi.spyOn(tenantRepository, "hasDependents").mockResolvedValue(true)
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()

    await expect(userService.purgeDeletedUser("user-1")).resolves.toBe(
      "pending",
    )
    expect(userRepository.postponePurge).toHaveBeenCalled()
  })

  test("keeps the owner pending while the tenant still has workspaces", async () => {
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue({
      id: "tenant-1",
      ownerId: "user-1",
      status: "suspended",
    })
    vi.spyOn(tenantRepository, "hasDependents").mockResolvedValue(true)
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()

    await expect(userService.purgeDeletedUser("user-1")).resolves.toBe(
      "pending",
    )
  })

  test("deletes accounts, then the tenant, then the owner, and busts caches", async () => {
    const order: string[] = []
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue({
      id: "tenant-1",
      ownerId: "user-1",
      status: "suspended",
    })
    vi.spyOn(tenantRepository, "hasDependents").mockResolvedValue(false)
    vi.spyOn(tenantRepository, "deleteCustomDomains").mockResolvedValue([
      "chat.acme.com",
    ])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(authAccountRepository, "deleteByUserId").mockImplementation(() => {
      order.push("accounts")
      return Promise.resolve()
    })
    vi.spyOn(tenantRepository, "deleteById").mockImplementation(() => {
      order.push("tenant")
      return Promise.resolve()
    })
    vi.spyOn(userRepository, "deleteIfDue").mockImplementation(() => {
      order.push("user")
      return Promise.resolve(true)
    })
    vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
      "log-1",
    )
    vi.spyOn(resourceDeletionLogService, "completePending").mockResolvedValue(1)
    const invalidate = vi
      .spyOn(tenantService, "invalidateDeletedTenant")
      .mockResolvedValue()
    mockTransaction()

    await expect(userService.purgeDeletedUser("user-1")).resolves.toBe(
      "deleted",
    )

    expect(order).toEqual(["accounts", "tenant", "user"])
    expect(invalidate).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      ownerId: "user-1",
      domains: ["chat.acme.com"],
    })
  })
})

describe("account deletion billing closure", () => {
  beforeEach(() => {
    vi.spyOn(tenantRepository, "findByOwner").mockResolvedValue(undefined)
    vi.spyOn(userRepository, "postponePurge").mockResolvedValue()
    vi.spyOn(quotaQueue, "add").mockResolvedValue("" as never)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const stubRepeatedRequest = () => {
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(
      userRepository,
      "clearConnectionAuthorizations",
    ).mockResolvedValue()
    vi.spyOn(
      workspaceMemberService,
      "finalizeAccountDeletionMembershipRemovals",
    ).mockResolvedValue()
    mockTransaction()
  }

  test("on cloud, a deletion request asks the quota worker to close billing", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "cloud")
    stubRepeatedRequest()

    await userService.requestAccountDeletion({
      actor: { userId: "user-1" },
      userId: "user-1",
    })

    expect(quotaQueue.add).toHaveBeenCalledWith(
      QuotaJobAction.closeBillingForDeletedUser,
      {
        type: QuotaJobAction.closeBillingForDeletedUser,
        data: { userId: "user-1" },
      },
      {
        jobId: "closeBilling-user-1",
        removeOnComplete: true,
        removeOnFail: true,
      },
    )
  })

  test("a failed enqueue does not fail the deletion request", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "cloud")
    stubRepeatedRequest()
    vi.mocked(quotaQueue.add).mockRejectedValue(new Error("redis down"))

    await expect(
      userService.requestAccountDeletion({
        actor: { userId: "user-1" },
        userId: "user-1",
      }),
    ).resolves.toEqual({ scheduledDeletionAt: dueUser.scheduledDeletionAt })
  })

  test("off cloud, no billing job is requested", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "community")
    stubRepeatedRequest()

    await userService.requestAccountDeletion({
      actor: { userId: "user-1" },
      userId: "user-1",
    })

    expect(quotaQueue.add).not.toHaveBeenCalled()
  })

  test("on cloud, keeps a due user pending and re-requests closure until billing is closed", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "cloud")
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    const deleteIfDue = vi.spyOn(userRepository, "deleteIfDue")

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )

    expect(quotaQueue.add).toHaveBeenCalledWith(
      QuotaJobAction.closeBillingForDeletedUser,
      expect.objectContaining({ data: { userId: "user-1", purgeDue: true } }),
      expect.objectContaining({ jobId: "closeBilling-user-1" }),
    )
    expect(userRepository.postponePurge).toHaveBeenCalledWith({
      userId: "user-1",
      until: new Date("2026-11-12T13:00:00.000Z"),
    })
    expect(deleteIfDue).not.toHaveBeenCalled()
  })

  test("on enterprise with billing, waits for billingClosedAt before purging", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "enterprise")
    vi.mocked(isBillingEnabled).mockResolvedValue(true)
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    const deleteIfDue = vi.spyOn(userRepository, "deleteIfDue")

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )

    expect(quotaQueue.add).toHaveBeenCalledWith(
      QuotaJobAction.closeBillingForDeletedUser,
      expect.objectContaining({ data: { userId: "user-1", purgeDue: true } }),
      expect.objectContaining({ jobId: "closeBilling-user-1" }),
    )
    expect(deleteIfDue).not.toHaveBeenCalled()
  })

  test("on enterprise without billing, purges without requesting closure", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "enterprise")
    vi.mocked(isBillingEnabled).mockResolvedValueOnce(false)
    vi.spyOn(db.query.userQuotaModel, "findFirst").mockResolvedValue({
      planStatus: null,
    } as never)
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(userRepository, "deleteIfDue").mockResolvedValue(true)
    vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
      "log-1",
    )
    vi.spyOn(resourceDeletionLogService, "completePending").mockResolvedValue(1)
    mockTransaction()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "deleted",
    )
    expect(quotaQueue.add).not.toHaveBeenCalled()
  })

  test("on enterprise that lost billing, still waits for a billed user's closure", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "enterprise")
    vi.mocked(isBillingEnabled).mockResolvedValueOnce(false)
    vi.spyOn(db.query.userQuotaModel, "findFirst").mockResolvedValue({
      planStatus: "active",
    } as never)
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    const deleteIfDue = vi.spyOn(userRepository, "deleteIfDue")

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )

    expect(quotaQueue.add).toHaveBeenCalledWith(
      QuotaJobAction.closeBillingForDeletedUser,
      expect.objectContaining({ data: { userId: "user-1", purgeDue: true } }),
      expect.objectContaining({ jobId: "closeBilling-user-1" }),
    )
    expect(deleteIfDue).not.toHaveBeenCalled()
  })

  test("on cloud, does not request the billing stamp while another purge gate is pending", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "cloud")
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: null,
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(false)

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "pending",
    )
    expect(quotaQueue.add).not.toHaveBeenCalled()
  })

  test("on cloud, purges once billing is closed", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "cloud")
    vi.spyOn(userService, "findById").mockResolvedValue({
      ...dueUser,
      billingClosedAt: new Date("2026-11-12T11:00:00.000Z"),
    } as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(userRepository, "deleteIfDue").mockResolvedValue(true)
    vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
      "log-1",
    )
    vi.spyOn(resourceDeletionLogService, "completePending").mockResolvedValue()
    mockTransaction()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "deleted",
    )
    expect(quotaQueue.add).not.toHaveBeenCalled()
  })

  test("off cloud, the purge never waits on billing", async () => {
    vi.stubEnv("NEXT_PUBLIC_EDITION", "community")
    vi.spyOn(userService, "findById").mockResolvedValue(dueUser as never)
    vi.spyOn(workspaceRepository, "listByOwner").mockResolvedValue([])
    vi.spyOn(userService, "drainUserReferences").mockResolvedValue(true)
    vi.spyOn(userRepository, "findForAccountDeletion").mockResolvedValue(
      dueUser as never,
    )
    vi.spyOn(userRepository, "deleteIfDue").mockResolvedValue(true)
    vi.spyOn(resourceDeletionLogService, "findPendingId").mockResolvedValue(
      "log-1",
    )
    vi.spyOn(resourceDeletionLogService, "completePending").mockResolvedValue()
    mockTransaction()

    await expect(userService.purgeDeletedUser(dueUser.id)).resolves.toBe(
      "deleted",
    )
    expect(quotaQueue.add).not.toHaveBeenCalled()
  })

  test("markBillingClosed stamps the user through the repository", async () => {
    const markBillingClosed = vi
      .spyOn(userRepository, "markBillingClosed")
      .mockResolvedValue(true)

    await expect(userService.markBillingClosed("user-1")).resolves.toBe(true)
    expect(markBillingClosed).toHaveBeenCalledWith({
      userId: "user-1",
      closedAt: new Date("2026-11-12T12:00:00.000Z"),
    })
  })
})
