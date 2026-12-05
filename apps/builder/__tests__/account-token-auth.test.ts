// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const NUMERIC_ID = /^\d{1,20}$/

const mocks = vi.hoisted(() => ({
  findAccountToken: vi.fn(),
  touchLastUsed: vi.fn(async () => undefined),
  findUser: vi.fn(),
  findWorkspaceByTokenHash: vi.fn(),
  withAuditContext: vi.fn(
    async (
      _context: Record<string, unknown>,
      callback: () => Promise<unknown>,
    ) => await callback(),
  ),
  assertApiNotRateLimited: vi.fn(async () => undefined),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  accountApiTokenService: {
    findByTokenHash: mocks.findAccountToken,
    touchLastUsed: mocks.touchLastUsed,
  },
  userService: { findById: mocks.findUser },
  workspaceApiTokenService: {
    findWorkspaceByTokenHash: mocks.findWorkspaceByTokenHash,
  },
  workspaceService: { find: vi.fn() },
  mcpOAuthService: {
    resolvePrincipal: vi.fn(async () => ({ kind: "invalidToken" })),
  },
  isWorkspaceScheduledForDeletion: () => false,
  userQuotaService: { getAccessState: async () => ({ blocked: false }) },
  quotaEnforcementService: { isAtLimit: async () => false },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  withAuditContext: mocks.withAuditContext,
}))
vi.mock("@chatbotx.io/business/workspace-api-token/credentials", () => ({
  hashToken: async (token: string) => `hash:${token}`,
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: mocks.assertApiNotRateLimited,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/lib/auth/auth", () => ({ auth: {} }))
vi.mock("@chatbotx.io/auth/mcp-resource", () => ({
  McpTokenVerificationUnavailableError: class extends Error {},
  verifyMcpAccessToken: vi.fn(async () => null),
}))
vi.mock("@/lib/mobile-auth/resolve-mobile-principal", () => ({
  toSessionUser: (user: unknown) => user,
  isValidWorkspaceId: (value: string) => NUMERIC_ID.test(value),
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: async () => "tenant-root",
  isWorkspaceVisibleOnHost: () => true,
}))

const { accountTokenAuthMiddleware } = await import(
  "@/middlewares/account-token-auth"
)
const { workspaceTokenAuthMidddleware } = await import(
  "@/middlewares/workspace-token-auth"
)

const next = vi.fn(async (opts?: { context: Record<string, unknown> }) => ({
  output: "ok",
  context: opts?.context,
}))

const call = (
  middleware: unknown,
  token: string,
  method = "GET",
  path = "/workspaces",
) =>
  (
    middleware as (opts: {
      context: { headers: Headers; resHeaders: Headers }
      next: typeof next
      procedure: { "~orpc": { route: { method: string; path: string } } }
    }) => Promise<unknown>
  )({
    context: {
      headers: new Headers({ Authorization: `Bearer ${token}` }),
      resHeaders: new Headers(),
    },
    next,
    procedure: { "~orpc": { route: { method, path } } },
  })

const accountToken = (permission: "full" | "read_only" = "full") => ({
  id: "tok-1",
  userId: "u1",
  permission,
  scopes: ["workspaces:provision"],
  expiresAt: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findUser.mockResolvedValue({ id: "u1", deletionRequestedAt: null })
  mocks.findAccountToken.mockResolvedValue(accountToken())
})

describe("accountTokenAuthMiddleware", () => {
  test("a cbx_acc_ token authenticates and records an account-token audit source", async () => {
    await call(accountTokenAuthMiddleware, "cbx_acc_good", "POST")

    expect(mocks.findAccountToken).toHaveBeenCalledWith({
      tokenHash: "hash:cbx_acc_good",
    })
    expect(mocks.withAuditContext).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        source: "account-token:tok-1",
      }),
      expect.any(Function),
    )
    expect(next).toHaveBeenCalled()
  })

  test("a read_only token is refused for a data-writing method", async () => {
    mocks.findAccountToken.mockResolvedValue(accountToken("read_only"))

    await expect(
      call(accountTokenAuthMiddleware, "cbx_acc_ro", "POST"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(next).not.toHaveBeenCalled()
  })

  test("a read_only token may still read", async () => {
    mocks.findAccountToken.mockResolvedValue(accountToken("read_only"))

    await call(accountTokenAuthMiddleware, "cbx_acc_ro", "GET")

    expect(next).toHaveBeenCalled()
  })

  test.each([
    ["workspace token", "cbx_ws_abc"],
    ["legacy api token", "cbx_api_abc"],
    ["mobile JWT", "eyJhbGciOiJIUzI1NiJ9.e30.sig"],
  ])("the account route refuses a %s without any lookup", async (_name, token) => {
    await expect(call(accountTokenAuthMiddleware, token)).rejects.toMatchObject(
      { code: "INVALID_CHATBOT_TOKEN", status: 401 },
    )
    expect(mocks.findAccountToken).not.toHaveBeenCalled()
    expect(mocks.findWorkspaceByTokenHash).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })
})

describe("workspaceTokenAuthMidddleware token routing", () => {
  test.each([
    "cbx_ws_abc",
    "cbx_api_abc",
  ])("%s never reaches accountApiTokenService", async (token) => {
    mocks.findWorkspaceByTokenHash.mockResolvedValue({
      workspace: { id: "ws-1", ownerId: "owner-1" },
      apiToken: { id: "t", permission: "full" },
    })

    await call(workspaceTokenAuthMidddleware, token)

    expect(mocks.findAccountToken).not.toHaveBeenCalled()
    expect(mocks.findWorkspaceByTokenHash).toHaveBeenCalledTimes(1)
  })
})
