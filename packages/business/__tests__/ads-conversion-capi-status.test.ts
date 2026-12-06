import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWorkspaceEvent: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionEventRepository: {
    findWorkspaceEvent: mocks.findWorkspaceEvent,
  },
  adsConversionRuleRepository: {},
  integrationFacebookAdsRepository: {},
  integrationWhatsappRepository: {},
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendConversionEvent: "sendConversionEvent" },
  enqueueIntegrationJob: vi.fn(),
}))

const { adsConversionService } = await import("../src/ads-conversion/service")

describe("AdsConversionService.findWorkspaceEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("delegates straight to the repository", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({ id: "event-1" })

    const result = await adsConversionService.findWorkspaceEvent({
      id: "event-1",
      workspaceId: "ws-1",
    })

    expect(result).toEqual({ id: "event-1" })
    expect(mocks.findWorkspaceEvent).toHaveBeenCalledWith(
      { id: "event-1", workspaceId: "ws-1" },
      undefined,
    )
  })
})
