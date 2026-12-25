import { expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: {
    resolveForOwner: vi.fn().mockResolvedValue(null),
  },
}))
vi.mock("@/features/integration-whatsapp/libs/session-result", () => ({
  loadWhatsappSessionResult: m.load,
}))
vi.mock("@/lib/workspace/require-visible-channel", () => ({
  requireVisibleChannel: vi.fn().mockResolvedValue({ ownerId: "1" }),
}))
vi.mock("@/lib/workspace/resolve-channel-creatable", () => ({
  resolveChannelCreatable: vi.fn().mockResolvedValue(true),
}))
vi.mock("@/features/integration-whatsapp/queries", () => ({
  listIntegrationWhatsapps: vi.fn().mockResolvedValue({ data: [] }),
  listManualWhatsappWebhookSetups: vi.fn().mockResolvedValue({}),
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn().mockResolvedValue(null),
}))
vi.mock("@/features/integration-whatsapp/whatsapp-manage", () => ({
  WhatsappManage: () => null,
}))

import Page from "@/app/space/[workspaceId]/(settings)/settings/channels/whatsapp/page"
import { whatsappReconnectResultSchema } from "@/features/integration-whatsapp/schema"

test("passes the restored reconnect session to the settings page", async () => {
  const restored = { status: "completed", result: null, returnUrl: "/back" }
  m.load.mockResolvedValue(restored)
  const page = await Page({
    params: Promise.resolve({ workspaceId: "1" }),
    searchParams: Promise.resolve({ connectSession: "42" }),
  })
  expect(m.load).toHaveBeenCalledWith({
    sessionId: "42",
    workspaceId: "1",
    purpose: "whatsapp_reconnect",
    schema: whatsappReconnectResultSchema,
  })
  expect(page.props.initialReconnectResult).toBe(restored)
})
