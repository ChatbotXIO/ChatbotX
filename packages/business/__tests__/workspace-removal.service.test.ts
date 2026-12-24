import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findAdminForAuth: vi.fn(),
  findTenantByOwner: vi.fn(),
  findWorkspace: vi.fn(),
  findByIdForUpdate: vi.fn(),
  findOwnerForUpdate: vi.fn(),
  finalizeCancelledDeletion: vi.fn(),
  scheduleDeletion: vi.fn(),
  finalizeScheduledDeletion: vi.fn(),
  cancelDeletion: vi.fn(),
  commit: vi.fn(),
  tx: { name: "tx" },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (run: (tx: unknown) => unknown) => {
      const result = await run(mocks.tx)
      mocks.commit()
      return result
    },
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAdminRepository: { findForAuth: mocks.findAdminForAuth },
  userRepository: { findForAccountDeletion: mocks.findOwnerForUpdate },
}))
vi.mock("@chatbotx.io/database/repositories/workspace", () => ({
  workspaceRepository: { findByIdForUpdate: mocks.findByIdForUpdate },
}))
vi.mock("../src/user/provision-root-user", () => ({
  findOrProvisionRootUser: vi.fn(),
}))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findByOwner: mocks.findTenantByOwner },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: {
    findForAuth: mocks.findWorkspace,
    scheduleDeletion: mocks.scheduleDeletion,
    finalizeScheduledDeletion: mocks.finalizeScheduledDeletion,
    cancelDeletion: mocks.cancelDeletion,
    finalizeCancelledDeletion: mocks.finalizeCancelledDeletion,
  },
}))

const { workspaceRemovalService } = await import(
  "../src/workspace-removal/service"
)

const DEADLINE = new Date("2026-12-25T10:00:00.000Z")
const input = { actorId: "actor-1", workspaceId: "ws-1" }

const workspace = (overrides: Record<string, unknown> = {}) => ({
  id: "ws-1",
  ownerId: "owner-1",
  tenantId: "tenant-1",
  scheduledDeletionAt: null,
  purgeStartedAt: null,
  ...overrides,
})

/** The workspace as every read sees it, locked or not. */
const givenWorkspace = (row: ReturnType<typeof workspace> | undefined) => {
  mocks.findWorkspace.mockResolvedValue(row)
  mocks.findByIdForUpdate.mockResolvedValue(row)
}

const expectNothingWritten = () => {
  expect(mocks.scheduleDeletion).not.toHaveBeenCalled()
  expect(mocks.finalizeScheduledDeletion).not.toHaveBeenCalled()
  expect(mocks.cancelDeletion).not.toHaveBeenCalled()
  expect(mocks.finalizeCancelledDeletion).not.toHaveBeenCalled()
}

const callOrder = (mock: { mock: { invocationCallOrder: number[] } }) =>
  mock.mock.invocationCallOrder[0]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findAdminForAuth.mockResolvedValue({ role: "super-admin" })
  mocks.findTenantByOwner.mockResolvedValue({ id: "tenant-1" })
  mocks.findOwnerForUpdate.mockResolvedValue({
    id: "owner-1",
    deletionRequestedAt: null,
    scheduledDeletionAt: null,
  })
  mocks.scheduleDeletion.mockResolvedValue(
    workspace({ scheduledDeletionAt: DEADLINE }),
  )
  givenWorkspace(workspace())
})

describe("authorization", () => {
  test.each([
    "scheduleAsPlatformAdmin",
    "cancelAsPlatformAdmin",
  ] as const)("%s refuses a regular user before reading the workspace", async (method) => {
    mocks.findAdminForAuth.mockResolvedValue(undefined)

    await expect(workspaceRemovalService[method](input)).rejects.toMatchObject({
      code: "forbidden",
      httpStatusCode: 403,
    })
    expect(mocks.findAdminForAuth).toHaveBeenCalledWith("actor-1")
    expect(mocks.findWorkspace).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  test.each([
    "scheduleAsReseller",
    "cancelAsReseller",
  ] as const)("%s refuses a user without a tenant before reading the workspace", async (method) => {
    mocks.findTenantByOwner.mockResolvedValue(undefined)

    await expect(workspaceRemovalService[method](input)).rejects.toMatchObject({
      code: "forbidden",
      httpStatusCode: 403,
    })
    expect(mocks.findTenantByOwner).toHaveBeenCalledWith("actor-1")
    expect(mocks.findWorkspace).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  test.each([
    "super-admin",
    "support",
  ])("a platform administrator with the %s role schedules the deletion", async (role) => {
    mocks.findAdminForAuth.mockResolvedValue({ role })

    await expect(
      workspaceRemovalService.scheduleAsPlatformAdmin(input),
    ).resolves.toEqual({ id: "ws-1", scheduledDeletionAt: DEADLINE })
    expect(mocks.scheduleDeletion).toHaveBeenCalledWith({
      actorId: "actor-1",
      id: "ws-1",
      tx: mocks.tx,
    })
    expect(mocks.finalizeScheduledDeletion).toHaveBeenCalledWith({
      actorId: "actor-1",
      id: "ws-1",
    })
    // The row lock is only held when it is taken on the transaction, and the
    // caches and audit only follow a committed schedule.
    expect(mocks.findByIdForUpdate).toHaveBeenCalledWith(
      { id: "ws-1" },
      mocks.tx,
    )
    expect(callOrder(mocks.commit)).toBeLessThan(
      callOrder(mocks.finalizeScheduledDeletion),
    )
  })
})

describe("reseller scope", () => {
  test.each([
    ["a sub-account's workspace in their tenant", {}],
    ["their own workspace", { ownerId: "actor-1", tenantId: "1" }],
  ])("reaches %s", async (_label, row) => {
    givenWorkspace(workspace(row))
    await workspaceRemovalService.scheduleAsReseller(input)
    expect(mocks.scheduleDeletion).toHaveBeenCalledTimes(1)

    givenWorkspace(workspace({ ...row, scheduledDeletionAt: DEADLINE }))
    await workspaceRemovalService.cancelAsReseller(input)
    expect(mocks.cancelDeletion).toHaveBeenCalledTimes(1)
  })

  test.each([
    "scheduleAsReseller",
    "cancelAsReseller",
  ] as const)("%s answers another tenant's workspace exactly like a missing one", async (method) => {
    const failure = () =>
      workspaceRemovalService[method](input).catch((err: unknown) => err)

    givenWorkspace(workspace({ tenantId: "tenant-2" }))
    const outOfScope = await failure()
    givenWorkspace(undefined)
    const missing = await failure()

    expect(outOfScope).toMatchObject({ code: "notFound", httpStatusCode: 404 })
    expect(outOfScope).toEqual(missing)
    expectNothingWritten()
  })
})

describe("schedule", () => {
  test("keeps the deadline of an already scheduled workspace and writes nothing", async () => {
    givenWorkspace(workspace({ scheduledDeletionAt: DEADLINE }))

    await expect(
      workspaceRemovalService.scheduleAsPlatformAdmin(input),
    ).resolves.toEqual({ id: "ws-1", scheduledDeletionAt: DEADLINE })
    expectNothingWritten()
  })

  test("keeps a deadline another admin set after the first read", async () => {
    mocks.findByIdForUpdate.mockResolvedValue(
      workspace({ scheduledDeletionAt: DEADLINE }),
    )

    await workspaceRemovalService.scheduleAsPlatformAdmin(input)

    expectNothingWritten()
  })

  test("refuses once the purge has started", async () => {
    givenWorkspace(
      workspace({ scheduledDeletionAt: DEADLINE, purgeStartedAt: DEADLINE }),
    )

    await expect(
      workspaceRemovalService.scheduleAsPlatformAdmin(input),
    ).rejects.toMatchObject({ code: "workspaceDeletionStarted" })
    expectNothingWritten()
  })

  test("reports a workspace that does not exist", async () => {
    givenWorkspace(undefined)

    await expect(
      workspaceRemovalService.scheduleAsPlatformAdmin(input),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
  })
})

describe("cancel", () => {
  beforeEach(() => {
    givenWorkspace(workspace({ scheduledDeletionAt: DEADLINE }))
  })

  test("undoes the deletion as the acting admin", async () => {
    await workspaceRemovalService.cancelAsPlatformAdmin(input)

    expect(mocks.cancelDeletion).toHaveBeenCalledWith({
      id: "ws-1",
      tx: mocks.tx,
    })
    expect(mocks.finalizeCancelledDeletion).toHaveBeenCalledWith({
      actorId: "actor-1",
      id: "ws-1",
    })
    expect(callOrder(mocks.commit)).toBeLessThan(
      callOrder(mocks.finalizeCancelledDeletion),
    )
  })

  test("locks the owner before the workspace, as account deletion does", async () => {
    await workspaceRemovalService.cancelAsPlatformAdmin(input)

    expect(mocks.findOwnerForUpdate).toHaveBeenCalledWith("owner-1", mocks.tx)
    expect(mocks.findByIdForUpdate).toHaveBeenCalledWith(
      { id: "ws-1" },
      mocks.tx,
    )
    expect(callOrder(mocks.findOwnerForUpdate)).toBeLessThan(
      callOrder(mocks.findByIdForUpdate),
    )
    expect(callOrder(mocks.findByIdForUpdate)).toBeLessThan(
      callOrder(mocks.cancelDeletion),
    )
  })

  describe.each([
    "cancelAsPlatformAdmin",
    "cancelAsReseller",
  ] as const)("%s", (method) => {
    test.each([
      ["requested", { deletionRequestedAt: DEADLINE }],
      ["scheduled", { scheduledDeletionAt: DEADLINE }],
    ])("refuses while the owner's account deletion is %s", async (_label, row) => {
      mocks.findOwnerForUpdate.mockResolvedValue({
        id: "owner-1",
        deletionRequestedAt: null,
        scheduledDeletionAt: null,
        ...row,
      })

      await expect(
        workspaceRemovalService[method](input),
      ).rejects.toMatchObject({
        code: "workspaceOwnerDeletionPending",
        httpStatusCode: 409,
      })
      expectNothingWritten()
    })
  })

  test("does nothing for a workspace that is not scheduled", async () => {
    givenWorkspace(workspace())

    await workspaceRemovalService.cancelAsPlatformAdmin(input)

    expectNothingWritten()
  })

  test("does nothing when another admin undid it after the first read", async () => {
    mocks.findByIdForUpdate.mockResolvedValue(workspace())

    await workspaceRemovalService.cancelAsPlatformAdmin(input)

    expectNothingWritten()
  })

  test("reports a workspace purged after the first read", async () => {
    mocks.findByIdForUpdate.mockResolvedValue(undefined)

    await expect(
      workspaceRemovalService.cancelAsPlatformAdmin(input),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
    expectNothingWritten()
  })
})
