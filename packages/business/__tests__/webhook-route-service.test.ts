import { beforeEach, describe, expect, test, vi } from "vitest"

const { findWorkspace, findTenant } = vi.hoisted(() => ({
  findWorkspace: vi.fn(),
  findTenant: vi.fn(),
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: findWorkspace },
}))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById: findTenant },
}))

const { webhookRouteService } = await import("../src/webhook-route/service")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolveBinding", () => {
  const page = {
    workspaceId: "ws-1",
    integrationId: "int-1",
    auth: { clientId: "app-1" },
  }

  test("a root-tenant workspace has no tenant owner and carries the Page's app id", async () => {
    findWorkspace.mockResolvedValue({ ownerId: "owner-1", tenantId: "1" })

    await expect(webhookRouteService.resolveBinding(page)).resolves.toEqual({
      workspaceId: "ws-1",
      integrationId: "int-1",
      pageAppId: "app-1",
      workspaceOwnerId: "owner-1",
      tenantOwnerId: null,
    })
    expect(findTenant).not.toHaveBeenCalled()
  })

  test("a reseller tenant's workspace carries the tenant owner; a legacy Page has no app id", async () => {
    findWorkspace.mockResolvedValue({ ownerId: "sub-1", tenantId: "7" })
    findTenant.mockResolvedValue({ ownerId: "reseller-1" })

    await expect(
      webhookRouteService.resolveBinding({ ...page, auth: {} }),
    ).resolves.toMatchObject({
      pageAppId: null,
      workspaceOwnerId: "sub-1",
      tenantOwnerId: "reseller-1",
    })
  })

  test("a workspace that is gone has no binding", async () => {
    findWorkspace.mockResolvedValue(undefined)

    await expect(webhookRouteService.resolveBinding(page)).resolves.toBeNull()
  })
})
