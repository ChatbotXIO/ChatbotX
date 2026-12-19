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
  setEnabled: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )),
  isPlatformAdmin: mocks.isPlatformAdmin,
  isSuperAdmin: mocks.isSuperAdmin,
  isWorkspaceScheduledForDeletion: mocks.isWorkspaceScheduledForDeletion,
  resolveWorkspaceAccess: mocks.resolveWorkspaceAccess,
}))

vi.mock("@chatbotx.io/business/ai-platform", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business/ai-platform")>(
    "@chatbotx.io/business/ai-platform",
  )),
  aiPlatformWorkspaceService: { setEnabled: mocks.setEnabled },
}))

vi.mock("@chatbotx.io/business/audit", async () =>
  (await import("./helpers/workspace-action-mocks")).auditMock(),
)
vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: mocks.findOrFail,
  isDatabaseError: mocks.isDatabaseError,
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
vi.mock("@/lib/tenant/request-tenant", async () =>
  (await import("./helpers/workspace-action-mocks")).requestTenantMock(),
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

const { FULL_WORKSPACE_MEMBER_PERMISSIONS } = await import(
  "@chatbotx.io/business/workspace-member/permissions"
)
const { AiPlatformError } = await import(
  "@chatbotx.io/business/ai-platform/client"
)
const { updateAiPlatformAction } = await import(
  "@/features/ai-platform/actions/update-ai-platform.action"
)

const WORKSPACE_ID = "123"

function mockMember(permissions: Record<string, boolean>) {
  mocks.resolveWorkspaceAccess.mockResolvedValue({
    workspace: { id: WORKSPACE_ID, ownerId: "owner-1", tenantId: "1" },
    member: { userId: "user-1", permissions },
    isSupportSession: false,
  })
}

const turnOn = () => updateAiPlatformAction(WORKSPACE_ID, { enabled: true })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isWorkspaceScheduledForDeletion.mockReturnValue(false)
  mocks.getCurrentUserId.mockResolvedValue("user-1")
  mocks.findOrFail.mockResolvedValue({
    id: "user-1",
    mustChangePassword: false,
  })
  mocks.getAllWorkspaceMembers.mockResolvedValue({
    workspaceMembers: [],
    workspaces: [],
  })
  mocks.checkWorkspaceOwnerAccess.mockResolvedValue(null)
  mocks.setEnabled.mockResolvedValue({ enabled: true })
})

describe("updateAiPlatformAction", () => {
  test("the owner (full permissions) turns it on through the shared service method", async () => {
    mockMember({ ...FULL_WORKSPACE_MEMBER_PERMISSIONS })

    const result = await turnOn()

    expect(result?.serverError).toBeUndefined()
    expect(mocks.setEnabled).toHaveBeenCalledExactlyOnceWith({
      workspaceId: WORKSPACE_ID,
      enabled: true,
    })
  })

  test("a super-admin member may turn it off", async () => {
    mockMember({ superAdmin: true })

    const result = await updateAiPlatformAction(WORKSPACE_ID, {
      enabled: false,
    })

    expect(result?.serverError).toBeUndefined()
    expect(mocks.setEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    )
  })

  test("a member without superAdmin is refused before any write", async () => {
    mockMember({
      flows: true,
      contacts: true,
      analytics: true,
      broadcast: true,
      webhooks: true,
    })

    const result = await turnOn()

    expect(result?.serverError).toBe("errors.permissionRequired")
    expect(mocks.setEnabled).not.toHaveBeenCalled()
  })

  test("an expired trial blocks the switch", async () => {
    mockMember({ superAdmin: true })
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue("trialExpired")

    const result = await turnOn()

    expect(result?.serverError).toBeDefined()
    expect(mocks.setEnabled).not.toHaveBeenCalled()
  })

  test("not configured reaches the screen as a translated message", async () => {
    mockMember({ superAdmin: true })
    mocks.setEnabled.mockRejectedValue(new AiPlatformError("notConfigured"))

    const result = await turnOn()

    expect(result?.serverError).toBe("aiPlatform.errors.notConfigured")
  })
})
