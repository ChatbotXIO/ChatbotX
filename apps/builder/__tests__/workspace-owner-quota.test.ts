// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  workspaceActionClient,
  workspaceActionClientAllowScheduledDeletion,
} from "@/lib/safe-action"
import { resolveWorkspaceBlockState } from "@/lib/workspace-quota"

const {
  getAccessState,
  hasReachedLimit,
  getForUser,
  isAtLimit,
  isCloud,
  checkWorkspaceOwnerAccess,
} = vi.hoisted(() => ({
  getAccessState: vi.fn(),
  hasReachedLimit: vi.fn(),
  getForUser: vi.fn(),
  isAtLimit: vi.fn(),
  isCloud: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => isCloud(),
  isPlatformAdmin: vi.fn(),
  isSuperAdmin: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn(() => false),
  quotaEnforcementService: { hasReachedLimit, isAtLimit },
  userQuotaService: { getAccessState, getForUser },
}))

vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException: (
    reason: "trialExpired" | "macLimitReached",
  ) =>
    new (class ChatbotXException extends Error {})(
      reason === "macLimitReached"
        ? "Monthly active contact limit reached"
        : "Trial expired",
    ),
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: vi.fn(),
  isDatabaseError: vi.fn(() => false),
}))

vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: vi.fn(),
  resolveRequestTenantId: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({ userModel: {} }))

vi.mock("@chatbotx.io/sdk", () => ({
  SdkException: class SdkException extends Error {},
}))

vi.mock("@chatbotx.io/utils", () => {
  // `@chatbotx.io/database/partials` re-exports every partial schema
  // (including ones unrelated to this test, e.g. minigame.ts) through one
  // barrel, and some of those call `zodBigintAsString().nullable()` /
  // `.optional()` at module-eval time. A stub with only `safeParse` breaks
  // that eval the moment any test pulls in the real partials barrel — this
  // proxy chains any further method call back to itself so it never breaks
  // regardless of which Zod methods a schema happens to chain.
  const chainable: Record<string, unknown> = {
    safeParse: () => ({ data: null }),
  }
  const proxy = new Proxy(chainable, {
    get(target, prop) {
      if (prop in target) {
        return target[prop as string]
      }
      return () => proxy
    },
  })
  return {
    zodBigintAsString: () => proxy,
    zodBigintIdAsString: () => proxy,
    zodUrlWithVariables: () => proxy,
  }
})

vi.mock("@/env", () => ({ isCloud }))
vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: vi.fn(),
}))
vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: vi.fn() }))
vi.mock("@/lib/log", () => ({ logger: { error: vi.fn() } }))

function createChain(middlewares: unknown[] = []) {
  return {
    middlewares,
    use(middleware: unknown) {
      return createChain([...middlewares, middleware])
    },
  }
}

vi.mock("next-safe-action", () => ({
  DEFAULT_SERVER_ERROR_MESSAGE: "Server error",
  createSafeActionClient: () => createChain(),
  // The `rejectSupportSession`/`requireContactsAccess` middlewares
  // are declared with `createMiddleware(...).define(fn)` — this test only
  // exercises `workspaceActionClient*`, so the mock just needs to make that
  // call site not throw; the returned middleware fn is never invoked here.
  createMiddleware: () => ({ define: (fn: unknown) => fn }),
}))

const activeQuota = {
  planStatus: "active",
  periodEnd: null,
}
const expiredQuota = {
  planStatus: "expired",
  periodEnd: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  isCloud.mockReturnValue(true)
  hasReachedLimit.mockResolvedValue(false)
  getForUser.mockResolvedValue(activeQuota)
  isAtLimit.mockResolvedValue(false)
  checkWorkspaceOwnerAccess.mockResolvedValue(null)
})

describe("resolveWorkspaceBlockState", () => {
  test("uses the active workspace owner quota when a member has an expired personal quota", async () => {
    const result = await resolveWorkspaceBlockState("owner-active")

    expect(result).toMatchObject({ blocked: false, blockReason: null })
    expect(getForUser).toHaveBeenCalledWith("owner-active")
    expect(hasReachedLimit).toHaveBeenCalledWith({
      userId: "owner-active",
      metric: "mac",
    })
  })

  test("blocks a member when the workspace owner quota is expired", async () => {
    getForUser.mockResolvedValue(expiredQuota)

    await expect(
      resolveWorkspaceBlockState("owner-expired"),
    ).resolves.toMatchObject({
      blocked: true,
      blockReason: "status",
    })
    expect(getForUser).toHaveBeenCalledWith("owner-expired")
  })

  test("blocks when the owner reaches the MAC limit", async () => {
    hasReachedLimit.mockResolvedValue(true)

    await expect(resolveWorkspaceBlockState("owner-id")).resolves.toMatchObject(
      {
        blocked: true,
        blockReason: "mac",
      },
    )
  })

  test("does not block an active owner when a non-MAC limit is full", async () => {
    getForUser.mockResolvedValue({
      ...activeQuota,
      contactsLimit: 0,
      contactsUsed: 1,
      macLimit: 10,
      macUsed: 0,
    })

    await expect(resolveWorkspaceBlockState("owner-id")).resolves.toMatchObject(
      {
        blocked: false,
        blockReason: null,
      },
    )
  })

  test("never blocks a self-hosted workspace", async () => {
    isCloud.mockReturnValue(false)

    await expect(resolveWorkspaceBlockState("owner-id")).resolves.toEqual({
      blocked: false,
      blockReason: null,
      quota: null,
      trialEndsAt: null,
    })
    expect(getForUser).not.toHaveBeenCalled()
    expect(hasReachedLimit).not.toHaveBeenCalled()
  })
})

describe("workspace action quota gates", () => {
  const workspace = { id: "workspace-id", ownerId: "owner-id" }
  const user = { id: "member-with-an-expired-personal-quota" }

  test("allows an action when checkWorkspaceOwnerAccess reports no denial", async () => {
    checkWorkspaceOwnerAccess.mockResolvedValue(null)
    const next = vi.fn()
    const actionGate = (
      workspaceActionClient as unknown as {
        middlewares: Array<(args: unknown) => Promise<unknown>>
      }
    ).middlewares.at(-1)

    await actionGate?.({ ctx: { user, workspace }, next })

    expect(checkWorkspaceOwnerAccess).toHaveBeenCalledWith({
      ownerId: "owner-id",
    })
    expect(next).toHaveBeenCalledWith({ ctx: { user, workspace } })
  })

  test("rejects an action when the owner is trial-expired", async () => {
    checkWorkspaceOwnerAccess.mockResolvedValue("trialExpired")
    const actionGate = (
      workspaceActionClient as unknown as {
        middlewares: Array<(args: unknown) => Promise<unknown>>
      }
    ).middlewares.at(-1)

    await expect(
      actionGate?.({ ctx: { user, workspace }, next: vi.fn() }),
    ).rejects.toThrow("Trial expired")
    expect(checkWorkspaceOwnerAccess).toHaveBeenCalledWith({
      ownerId: "owner-id",
    })
  })

  test("rejects a direct action when the owner's reseller pool reaches its MAC limit", async () => {
    checkWorkspaceOwnerAccess.mockResolvedValue("macLimitReached")
    const actionGate = (
      workspaceActionClient as unknown as {
        middlewares: Array<(args: unknown) => Promise<unknown>>
      }
    ).middlewares.at(-1)

    await expect(
      actionGate?.({ ctx: { user, workspace }, next: vi.fn() }),
    ).rejects.toThrow("Monthly active contact limit reached")
    expect(checkWorkspaceOwnerAccess).toHaveBeenCalledWith({
      ownerId: "owner-id",
    })
  })

  test("uses the owner quota for actions allowed during scheduled deletion", async () => {
    checkWorkspaceOwnerAccess.mockResolvedValue(null)
    const next = vi.fn()
    const actionGate = (
      workspaceActionClientAllowScheduledDeletion as unknown as {
        middlewares: Array<(args: unknown) => Promise<unknown>>
      }
    ).middlewares.at(-1)

    await actionGate?.({ ctx: { user, workspace }, next })

    expect(checkWorkspaceOwnerAccess).toHaveBeenCalledWith({
      ownerId: "owner-id",
    })
    expect(next).toHaveBeenCalledWith({ ctx: { user, workspace } })
  })
})
