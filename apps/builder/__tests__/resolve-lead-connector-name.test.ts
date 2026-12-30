// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  resolveLeadConnectorName: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: mocks.findById },
  tenantService: {
    resolveLeadConnectorName: mocks.resolveLeadConnectorName,
  },
}))

const { resolveLeadConnectorName } = await import(
  "../src/lib/workspace/resolve-lead-connector-name"
)

describe("resolveLeadConnectorName", () => {
  test("uses the workspace's tenant, not its owner or the viewer", async () => {
    mocks.findById.mockResolvedValue({
      id: "ws-1",
      tenantId: "tenant-1",
      ownerId: "owner-1",
    })
    mocks.resolveLeadConnectorName.mockResolvedValue("Acme CRM")

    await expect(resolveLeadConnectorName("ws-1")).resolves.toBe("Acme CRM")
    expect(mocks.findById).toHaveBeenCalledWith({ id: "ws-1" })
    expect(mocks.resolveLeadConnectorName).toHaveBeenCalledWith({
      tenantId: "tenant-1",
    })
  })
})
