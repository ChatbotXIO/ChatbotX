// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { syncWhatsappRoutingRoles } = vi.hoisted(() => ({
  syncWhatsappRoutingRoles: vi.fn(),
}))

vi.mock("@/features/integration-whatsapp/lib/routing-roles", () => ({
  syncWhatsappRoutingRoles,
}))

const { findWaba } = vi.hoisted(() => ({ findWaba: vi.fn() }))

vi.mock("@chatbotx.io/integration-whatsapp/api/waba", () => ({ findWaba }))

const { createMetaBusinessAgentGateway } = await import(
  "../src/features/meta-business-agent/lib/gateway"
)

const TARGET = {
  channel: "whatsapp" as const,
  inboxId: "11",
  integrationId: "22",
  entityId: "33",
  accessToken: "token",
  accountId: "44",
  budgetOwner: null,
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createMetaBusinessAgentGateway", () => {
  test("after a rollout change a WhatsApp number re-reads its routing roles", async () => {
    const gateway = createMetaBusinessAgentGateway({ workspaceId: "1" })

    await gateway.afterRolloutChanged(TARGET)

    expect(syncWhatsappRoutingRoles).toHaveBeenCalledWith({
      workspaceId: "1",
      integrationWhatsappId: "22",
    })
  })

  test("the portfolio behind a WhatsApp account is read from its WABA, with its name", async () => {
    findWaba.mockResolvedValue({
      owner_business_info: { id: "627", name: "Banana Agency" },
    })
    const gateway = createMetaBusinessAgentGateway({ workspaceId: "1" })

    await expect(
      gateway.findBudgetOwner({ accessToken: "token", accountId: "44" }),
    ).resolves.toEqual({ portfolioId: "627", portfolioName: "Banana Agency" })
    expect(findWaba).toHaveBeenCalledWith({
      wabaId: "44",
      accessToken: "token",
      fields: "owner_business_info",
    })
  })

  test("a WABA that names no owner has no portfolio", async () => {
    findWaba.mockResolvedValue({})
    const gateway = createMetaBusinessAgentGateway({ workspaceId: "1" })

    await expect(
      gateway.findBudgetOwner({ accessToken: "token", accountId: "44" }),
    ).resolves.toBeNull()
  })

  test("a failed sync is thrown for the service to log, not swallowed here", async () => {
    syncWhatsappRoutingRoles.mockRejectedValue(new Error("Meta down"))
    const gateway = createMetaBusinessAgentGateway({ workspaceId: "1" })

    await expect(gateway.afterRolloutChanged(TARGET)).rejects.toThrow(
      "Meta down",
    )
  })
})
