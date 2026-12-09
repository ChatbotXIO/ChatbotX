import { expect, test, vi } from "vitest"

const m = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock("@/features/integration-whatsapp/libs/session-result", () => ({
  loadWhatsappSessionResult: m.load,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireConversionsReadAccess: vi.fn(),
}))
vi.mock("@/features/conversions/queries/whatsapp-connect-data", () => ({
  getWhatsappConnectData: vi.fn().mockResolvedValue({}),
}))
vi.mock("@/features/conversions/components/destinations-view", () => ({
  DestinationsView: () => null,
}))

import Page from "@/app/space/[workspaceId]/conversions/destinations/page"
import { whatsappCapiResultSchema } from "@/features/integration-whatsapp/schema"

test("passes the restored CAPI session to the Destinations page", async () => {
  const restored = { status: "completed", result: null, returnUrl: "/back" }
  m.load.mockResolvedValue(restored)
  const page = await Page({
    params: Promise.resolve({ workspaceId: "1" }),
    searchParams: Promise.resolve({
      connectSession: "42",
      connectError: "trialExpired",
    }),
  })
  expect(m.load).toHaveBeenCalledWith({
    sessionId: "42",
    startError: "trialExpired",
    workspaceId: "1",
    purpose: "capi",
    schema: whatsappCapiResultSchema,
  })
  expect(page.props.whatsappCapiResult).toBe(restored)
})
