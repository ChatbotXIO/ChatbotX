// @vitest-environment node
import { expect, test, vi } from "vitest"
import AILayout from "@/app/space/[workspaceId]/(ai)/layout"
import { NoAIIntegrationFound } from "@/features/integrations/components/no-ai-integration-found"

const { hasIntegrationOfTypes, getStatus } = vi.hoisted(() => ({
  hasIntegrationOfTypes: vi.fn(),
  getStatus: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationService: { hasIntegrationOfTypes },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: { getStatus },
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  resolveGuardedWorkspaceId: async () => "ws-1",
}))
vi.mock("@/features/ai-tools/provider/ai-tools-store-context", () => ({
  AIToolsStoreProvider: vi.fn(),
}))

const renderLayout = () =>
  AILayout({
    params: Promise.resolve({ workspaceId: "ws-1" }),
    children: "AI Agents",
  })

test("shows AI Agents with AI Platform alone even when auto-reply is off", async () => {
  hasIntegrationOfTypes.mockResolvedValue(false)
  getStatus.mockResolvedValue({
    enabled: true,
    available: true,
    autoReply: false,
    defaultModels: { chat: "mini" },
  })

  const layout = await renderLayout()

  expect(layout.type).not.toBe(NoAIIntegrationFound)
  expect(layout.props).toMatchObject({ children: "AI Agents" })
  expect(getStatus).toHaveBeenCalledWith({ workspaceId: "ws-1" })
})

test.each([
  { enabled: false, available: true },
  { enabled: true, available: false },
])("shows Connect without a provider when AI Platform is %o", async (status) => {
  hasIntegrationOfTypes.mockResolvedValue(false)
  getStatus.mockResolvedValue(status)

  expect((await renderLayout()).type).toBe(NoAIIntegrationFound)
})

test("accepts a workspace's own AI integration with AI Platform off", async () => {
  hasIntegrationOfTypes.mockResolvedValue(true)
  getStatus.mockResolvedValue({ enabled: false, available: false })

  expect((await renderLayout()).props).toMatchObject({ children: "AI Agents" })
})
