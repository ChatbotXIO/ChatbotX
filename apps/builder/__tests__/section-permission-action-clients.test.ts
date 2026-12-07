// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isPlatformAdmin: vi.fn().mockResolvedValue(false),
  isSuperAdmin: vi.fn().mockReturnValue(false),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  resolveWorkspaceAccess: vi.fn(),
  findOrFail: vi.fn(),
  isDatabaseError: vi.fn().mockReturnValue(false),
  getCurrentUserId: vi.fn().mockResolvedValue("user-1"),
  getAllWorkspaceMembers: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn().mockResolvedValue(null),
  hasWorkspacePermission: vi.fn(),
  triggerDeleteMany: vi.fn().mockResolvedValue(undefined),
  webhookDeleteMany: vi.fn().mockResolvedValue(undefined),
  folderCreate: vi.fn().mockResolvedValue(undefined),
  folderListTypes: vi.fn(),
  folderUpdate: vi.fn().mockResolvedValue(undefined),
  folderBulkDelete: vi.fn().mockResolvedValue(undefined),
  folderChange: vi.fn().mockResolvedValue(undefined),
}))

// Wrap the real predicate so a test can assert the action gate delegates to it.
vi.mock("@chatbotx.io/business/workspace-member/permissions", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/business/workspace-member/permissions")
  >("@chatbotx.io/business/workspace-member/permissions")
  mocks.hasWorkspacePermission.mockImplementation(actual.hasWorkspacePermission)
  return { ...actual, hasWorkspacePermission: mocks.hasWorkspacePermission }
})

vi.mock("@/lib/tenant/request-tenant", async () =>
  (await import("./helpers/workspace-action-mocks")).requestTenantMock(),
)

vi.mock("@chatbotx.io/business", () => ({
  isPlatformAdmin: mocks.isPlatformAdmin,
  isSuperAdmin: mocks.isSuperAdmin,
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  resolveWorkspaceAccess: mocks.resolveWorkspaceAccess,
  triggerService: { deleteMany: mocks.triggerDeleteMany },
  webhookService: { deleteMany: mocks.webhookDeleteMany },
  folderService: {
    create: mocks.folderCreate,
    listTypesByIds: mocks.folderListTypes,
    update: mocks.folderUpdate,
    bulkDelete: mocks.folderBulkDelete,
    changeFolder: mocks.folderChange,
  },
}))

vi.mock("@chatbotx.io/business/audit", async () =>
  (await import("./helpers/workspace-action-mocks")).auditMock(),
)

vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: mocks.findOrFail,
  isDatabaseError: mocks.isDatabaseError,
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  userModel: {},
}))

vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: mocks.getAllWorkspaceMembers,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mocks.getCurrentUserId,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", async () =>
  (await import("./helpers/workspace-action-mocks")).guestRateLimitMock(),
)

vi.mock("@/lib/workspace/authorize-workspace-access", async () =>
  (
    await import("./helpers/workspace-action-mocks")
  ).authorizeWorkspaceAccessMock(mocks.checkWorkspaceOwnerAccess),
)

vi.mock("next/headers", async () =>
  (await import("./helpers/workspace-action-mocks")).nextHeadersMock(),
)

vi.mock("@/lib/log", async () =>
  (await import("./helpers/workspace-action-mocks")).logMock(),
)

vi.mock("next-intl/server", async () =>
  (await import("./helpers/workspace-action-mocks")).nextIntlServerMock(),
)

const { deleteTriggersAction } = await import(
  "@/features/triggers/actions/delete-triggers-action"
)
const { deleteWebhooksAction } = await import(
  "@/features/webhooks/actions/delete-webhooks-action"
)

const { createFolderAction } = await import(
  "@/features/folders/actions/create-folder.action"
)
const { changeFolderAction } = await import(
  "@/features/folders/actions/change-folder.action"
)
const { deleteFolderAction } = await import(
  "@/features/folders/actions/delete-folder.action"
)
const { editFolderAction } = await import(
  "@/features/folders/actions/edit-folder-action"
)

const user = { id: "user-1", mustChangePassword: false }

type DeleteAction = (
  workspaceId: string,
  input: { ids: string[] },
) => Promise<{ serverError?: string }>

function mockMember(permissions: Record<string, boolean>) {
  mocks.resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: "123", ownerId: "owner-1" },
    member: { permissions },
    isSupportSession: false,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isPlatformAdmin.mockResolvedValue(false)
  mocks.isSuperAdmin.mockResolvedValue(false)
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getCurrentUserId.mockResolvedValue("user-1")
  mocks.findOrFail.mockResolvedValue(user)
  mocks.getAllWorkspaceMembers.mockResolvedValue({
    workspaceMembers: [],
    workspaces: [],
  })
  mocks.checkWorkspaceOwnerAccess.mockResolvedValue(null)
})

describe.each([
  {
    section: "triggers",
    action: deleteTriggersAction as unknown as DeleteAction,
    deleteMany: mocks.triggerDeleteMany,
  },
  {
    section: "webhooks",
    action: deleteWebhooksAction as unknown as DeleteAction,
    deleteMany: mocks.webhookDeleteMany,
  },
])("$section actions", ({ section, action, deleteMany }) => {
  test(`a non-super-admin holding \`${section}\` can run them`, async () => {
    mockMember({ [section]: true })

    const result = await action("123", { ids: ["1"] })

    expect(result.serverError).toBeUndefined()
    expect(deleteMany).toHaveBeenCalledWith({
      workspaceId: "123",
      ids: ["1"],
    })
  })

  test(`a member without \`${section}\` is refused before the service runs`, async () => {
    mockMember({ analytics: true, flows: true, contacts: true })

    const result = await action("123", { ids: ["1"] })

    expect(result.serverError).toBe("errors.permissionRequired")
    expect(deleteMany).not.toHaveBeenCalled()
  })

  test("delegates the decision to hasWorkspacePermission with its own key", async () => {
    mockMember({ [section]: true })

    await action("123", { ids: ["1"] })

    expect(mocks.hasWorkspacePermission).toHaveBeenCalledWith(
      { [section]: true },
      section,
    )
  })
})

type ActionResult = { serverError?: string }

describe("folder actions follow the section key of the folder type", () => {
  const create = createFolderAction as unknown as (
    workspaceId: string,
    input: { name: string; parentId: null; folderType: string },
  ) => Promise<ActionResult>
  const change = changeFolderAction as unknown as (
    workspaceId: string,
    input: { folderType: string; modelIds: string[]; newFolderId: string },
  ) => Promise<ActionResult>
  const remove = deleteFolderAction as unknown as (
    workspaceId: string,
    input: { ids: string[] },
  ) => Promise<ActionResult>
  const edit = editFolderAction as unknown as (
    workspaceId: string,
    id: string,
    input: { name: string },
  ) => Promise<ActionResult>

  test.each([
    ["trigger", "triggers"],
    ["webhook", "webhooks"],
  ])("creating a %s folder needs `%s`", async (folderType, key) => {
    mockMember({ [key]: true })
    expect(
      (await create("123", { name: "A", parentId: null, folderType }))
        .serverError,
    ).toBeUndefined()
    expect(mocks.folderCreate).toHaveBeenCalledTimes(1)

    mocks.folderCreate.mockClear()
    mockMember({ analytics: true })
    expect(
      (await create("123", { name: "A", parentId: null, folderType }))
        .serverError,
    ).toBe("errors.permissionRequired")
    expect(mocks.folderCreate).not.toHaveBeenCalled()
  })

  test("other folder types stay open to any member, as before", async () => {
    mockMember({})

    const result = await create("123", {
      name: "A",
      parentId: null,
      folderType: "tag",
    })

    expect(result.serverError).toBeUndefined()
    expect(mocks.folderCreate).toHaveBeenCalledTimes(1)
  })

  test("moving items into a trigger folder needs `triggers`", async () => {
    mockMember({ webhooks: true })

    const result = await change("123", {
      folderType: "trigger",
      modelIds: ["1"],
      newFolderId: "2",
    })

    expect(result.serverError).toBe("errors.permissionRequired")
    expect(mocks.folderChange).not.toHaveBeenCalled()
  })

  test("renaming a folder reads its stored type and refuses a member without the key", async () => {
    mocks.folderListTypes.mockResolvedValue(["webhook"])
    mockMember({ triggers: true })

    const result = await edit("123", "5", { name: "B" })

    expect(result.serverError).toBe("errors.permissionRequired")
    expect(mocks.folderUpdate).not.toHaveBeenCalled()
    expect(mocks.folderListTypes).toHaveBeenCalledWith({
      workspaceId: "123",
      ids: ["5"],
    })
  })

  test("deleting reads the types in one query and refuses the batch when one needs a missing key", async () => {
    mocks.folderListTypes.mockResolvedValue(["tag", "trigger"])
    mockMember({ webhooks: true })

    const result = await remove("123", { ids: ["1", "2"] })

    expect(result.serverError).toBe("errors.permissionRequired")
    expect(mocks.folderListTypes).toHaveBeenCalledTimes(1)
    expect(mocks.folderBulkDelete).not.toHaveBeenCalled()
  })

  test("deleting passes for a member holding the key", async () => {
    mocks.folderListTypes.mockResolvedValue(["trigger"])
    mockMember({ triggers: true })

    const result = await remove("123", { ids: ["2", "9"] })

    expect(result.serverError).toBeUndefined()
    expect(mocks.folderBulkDelete).toHaveBeenCalledWith({
      workspaceId: "123",
      ids: ["2", "9"],
    })
  })
})
