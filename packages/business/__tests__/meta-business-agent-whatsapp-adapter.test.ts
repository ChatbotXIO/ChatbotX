import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ findIntegration: vi.fn() }))

vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))

const { whatsappMetaBusinessAgentAdapter } = await import(
  "../src/meta-business-agent/adapters/whatsapp"
)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("whatsappMetaBusinessAgentAdapter.resolveTarget", () => {
  test("is the number behind the inbox with its own token, looked up by workspace and inbox", async () => {
    mocks.findIntegration.mockResolvedValue({
      id: "iw-1",
      phoneNumberId: "phone-1",
      auth: { tokens: { accessToken: "own-token" } },
    })

    await expect(
      whatsappMetaBusinessAgentAdapter.resolveTarget({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toEqual({
      channel: "whatsapp",
      inboxId: "inbox-1",
      integrationId: "iw-1",
      entityId: "phone-1",
      accessToken: "own-token",
    })
    expect(mocks.findIntegration).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
  })

  test("is null when the inbox has no WhatsApp number; there is no fallback token", async () => {
    mocks.findIntegration.mockResolvedValue(null)

    await expect(
      whatsappMetaBusinessAgentAdapter.resolveTarget({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).resolves.toBeNull()
  })
})
