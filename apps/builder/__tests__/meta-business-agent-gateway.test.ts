// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { syncWhatsappRoutingRoles } = vi.hoisted(() => ({
  syncWhatsappRoutingRoles: vi.fn(),
}))

vi.mock("@/features/integration-whatsapp/lib/routing-roles", () => ({
  syncWhatsappRoutingRoles,
}))

const { createMetaBusinessAgentGateway } = await import(
  "../src/features/meta-business-agent/lib/gateway"
)

const TARGET = {
  channel: "whatsapp" as const,
  inboxId: "11",
  integrationId: "22",
  entityId: "33",
  accessToken: "token",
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

  test("a failed sync is thrown for the service to log, not swallowed here", async () => {
    syncWhatsappRoutingRoles.mockRejectedValue(new Error("Meta down"))
    const gateway = createMetaBusinessAgentGateway({ workspaceId: "1" })

    await expect(gateway.afterRolloutChanged(TARGET)).rejects.toThrow(
      "Meta down",
    )
  })
})
