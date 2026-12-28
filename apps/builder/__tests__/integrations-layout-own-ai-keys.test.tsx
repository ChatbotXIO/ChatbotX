import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isOwnAiKeyBlockedInWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business/user-quota", () => ({
  userQuotaService: {
    isOwnAiKeyBlockedInWorkspace: mocks.isOwnAiKeyBlockedInWorkspace,
  },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: { isAvailable: vi.fn(async () => true) },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock(
  "@/app/space/[workspaceId]/(settings)/settings/integrations/integrations-accordion-shell",
  () => ({ IntegrationsAccordionShell: () => <div>integration rows</div> }),
)

const { default: SettingIntegrationLayout } = await import(
  "@/app/space/[workspaceId]/(settings)/settings/integrations/layout"
)

const renderLayout = async () =>
  renderToStaticMarkup(
    await SettingIntegrationLayout({
      params: Promise.resolve({ workspaceId: "123" }),
    }),
  )

describe("integrations settings layout", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test.each([
    [true, true],
    [false, false],
  ])("plan blocking own AI keys: %s, notice shown: %s", async (blocked, shown) => {
    mocks.isOwnAiKeyBlockedInWorkspace.mockResolvedValue(blocked)
    const html = await renderLayout()
    expect(html.includes("integrations.ownAiKeysBlocked")).toBe(shown)
    expect(html).toContain("integration rows")
    expect(mocks.isOwnAiKeyBlockedInWorkspace).toHaveBeenCalledWith("123")
  })
})
