import type { HTTPMethod } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const NUMERIC_ID = /^\d{1,20}$/

const mocks = vi.hoisted(() => ({
  findWorkspace: vi.fn(),
  hostTenantId: vi.fn(async () => "tenant-root"),
  findToken: vi.fn(),
  findUser: vi.fn(),
  touch: vi.fn(async () => undefined),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { find: mocks.findWorkspace },
  accountApiTokenService: {
    findByTokenHash: mocks.findToken,
    touchLastUsed: mocks.touch,
  },
  userService: { findById: mocks.findUser },
}))
vi.mock("@chatbotx.io/business/workspace-api-token/credentials", () => ({
  hashToken: async (token: string) => `hash:${token}`,
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: mocks.hostTenantId,
  isWorkspaceVisibleOnHost: (workspaceTenantId: string, host: string) =>
    workspaceTenantId === host,
}))
vi.mock("@/lib/mobile-auth/resolve-mobile-principal", () => ({
  isValidWorkspaceId: (value: string) => NUMERIC_ID.test(value),
}))

const { authenticateAccountBearer, isAccountTokenCandidate } = await import(
  "../src/lib/account-token/account-token-credential"
)
const { isConnectLinksRoute, resolveAccountWorkspacePrincipal } = await import(
  "../src/lib/account-token/resolve-account-workspace-principal"
)

const user = { id: "u1", deletionRequestedAt: null }
const tokenRow = (scopes: string[], overrides = {}) => ({
  id: "t1",
  userId: "u1",
  permission: "full",
  scopes,
  expiresAt: null,
  ...overrides,
})
const principal = (scopes: string[]) => ({
  user: user as never,
  accountToken: tokenRow(scopes) as never,
})
const workspace = (overrides = {}) => ({
  id: "100",
  ownerId: "u1",
  tenantId: "tenant-root",
  ...overrides,
})
const resolve = (
  scopes: string[],
  options: {
    workspaceId?: string
    method?: HTTPMethod
    path?: string
  } = {},
) =>
  resolveAccountWorkspacePrincipal({
    principal: principal(scopes),
    requestedWorkspaceId:
      "workspaceId" in options ? options.workspaceId : "100",
    method: options.method ?? "POST",
    path: options.path ?? "/v1/connect-links",
  })

describe("isAccountTokenCandidate", () => {
  test("matches only the cbx_acc_ prefix", () => {
    expect(isAccountTokenCandidate("cbx_acc_abc")).toBe(true)
    expect(isAccountTokenCandidate("cbx_ws_abc")).toBe(false)
    expect(isAccountTokenCandidate("eyJhbGciOi.a.b")).toBe(false)
  })
})

describe("authenticateAccountBearer", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue(user)
  })

  test("accepts a live token", async () => {
    mocks.findToken.mockResolvedValue(tokenRow(["connect_links"]))
    const result = await authenticateAccountBearer("cbx_acc_good")
    expect(result.user.id).toBe("u1")
    expect(mocks.findToken).toHaveBeenCalledWith({
      tokenHash: "hash:cbx_acc_good",
    })
  })

  test("rejects a non-account bearer without a lookup", async () => {
    await expect(authenticateAccountBearer("cbx_ws_x")).rejects.toMatchObject({
      status: 401,
    })
    expect(mocks.findToken).not.toHaveBeenCalled()
  })

  test("rejects unknown, expired, and deleted-account tokens identically", async () => {
    mocks.findToken.mockResolvedValue(undefined)
    await expect(authenticateAccountBearer("cbx_acc_x")).rejects.toMatchObject({
      status: 401,
    })
    mocks.findToken.mockResolvedValue(
      tokenRow(["connect_links"], { expiresAt: new Date(Date.now() - 1000) }),
    )
    await expect(authenticateAccountBearer("cbx_acc_x")).rejects.toMatchObject({
      status: 401,
    })
    mocks.findToken.mockResolvedValue(tokenRow(["connect_links"]))
    mocks.findUser.mockResolvedValue({
      ...user,
      deletionRequestedAt: new Date(),
    })
    await expect(authenticateAccountBearer("cbx_acc_x")).rejects.toMatchObject({
      status: 401,
    })
  })
})

describe("isConnectLinksRoute", () => {
  test("link routes are open for every method", () => {
    expect(isConnectLinksRoute("POST", "/v1/connect-links")).toBe(true)
    expect(isConnectLinksRoute("DELETE", "/v1/connect-links/{id}")).toBe(true)
  })
  test("standing link routes are open for every method, sibling prefixes stay closed", () => {
    expect(isConnectLinksRoute("POST", "/v1/connect-link-bundles")).toBe(true)
    expect(isConnectLinksRoute("PUT", "/v1/connect-link-bundles/{id}")).toBe(
      true,
    )
    expect(
      isConnectLinksRoute("POST", "/v1/connect-link-bundles/{id}/rotate"),
    ).toBe(true)
    expect(isConnectLinksRoute("POST", "/v1/connect-link-bundlesX")).toBe(false)
  })
  test("connection surfaces are read-only", () => {
    expect(isConnectLinksRoute("GET", "/v1/connections")).toBe(true)
    expect(isConnectLinksRoute("DELETE", "/v1/connections/{id}")).toBe(false)
    expect(isConnectLinksRoute("POST", "/v1/connections")).toBe(false)
    expect(isConnectLinksRoute("GET", "/v1/connection-providers")).toBe(true)
  })
  test("everything else is closed", () => {
    expect(isConnectLinksRoute("GET", "/v1/contacts")).toBe(false)
    expect(isConnectLinksRoute("GET", undefined)).toBe(false)
  })
})

describe("resolveAccountWorkspacePrincipal", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hostTenantId.mockResolvedValue("tenant-root")
    mocks.findWorkspace.mockResolvedValue(workspace())
  })

  test("requires a numeric x-workspace-id", async () => {
    await expect(
      resolve(["connect_links"], { workspaceId: undefined }),
    ).rejects.toMatchObject({
      code: "WORKSPACE_SELECTION_REQUIRED",
    })
    await expect(
      resolve(["connect_links"], { workspaceId: "abc" }),
    ).rejects.toMatchObject({
      code: "WORKSPACE_SELECTION_REQUIRED",
    })
  })

  test("a connect-only token reaches link routes with channel scopes", async () => {
    const result = await resolve(["connect_links"])
    expect(result.apiToken.scopes).toEqual(["channels", "integrations"])
    expect(result.apiToken.id).toBe("account:t1")
    expect(result.credentialId).toBe("account:t1:ws:100")
  })

  test("a connect-only token is refused outside link routes before any lookup", async () => {
    await expect(
      resolve(["connect_links"], { method: "GET", path: "/v1/contacts" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(mocks.findWorkspace).not.toHaveBeenCalled()
  })

  test("workspace_data is unrestricted on the workspace scope axis", async () => {
    const result = await resolve(["workspace_data"], {
      method: "GET",
      path: "/v1/contacts",
    })
    expect(result.apiToken.scopes).toBeNull()
  })

  test("a token with only provisioning reaches no workspace route", async () => {
    await expect(resolve(["workspaces:provision"])).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  test("a workspace the user does not own is refused", async () => {
    mocks.findWorkspace.mockResolvedValue(
      workspace({ ownerId: "someone-else" }),
    )
    await expect(resolve(["connect_links"])).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  test("a missing workspace is indistinguishable from a foreign one", async () => {
    mocks.findWorkspace.mockResolvedValue(undefined)
    await expect(resolve(["connect_links"])).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  test("a workspace hidden on this host's tenant is refused", async () => {
    mocks.hostTenantId.mockResolvedValue("tenant-reseller")
    await expect(resolve(["connect_links"])).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})
