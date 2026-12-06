// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  resolveOwner: vi.fn(),
  resolveForOwner: vi.fn(),
  listCoexistIds: vi.fn(),
  origin: vi.fn(),
}))

// Only what the Destinations page may use exists: no list of integration rows
// (Messenger, Instagram or WhatsApp) can be read through this mock.
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: mocks.findById },
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  integrationWhatsappService: { listCoexistIds: mocks.listCoexistIds },
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: mocks.resolveOwner,
}))
vi.mock("@/lib/provider-origin", () => ({
  resolveProviderOriginForCredential: mocks.origin,
}))

const { getWhatsappConnectData } = await import(
  "@/features/conversions/queries/whatsapp-connect-data"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findById.mockResolvedValue({ id: "100", ownerId: "workspace-owner" })
  mocks.resolveOwner.mockResolvedValue("credential-owner")
  mocks.listCoexistIds.mockResolvedValue(["3"])
  mocks.origin.mockResolvedValue("https://broker.example.test")
})

describe("getWhatsappConnectData", () => {
  test("returns the popup inputs from the tenant-aware credential owner and the coexistence ids", async () => {
    const publicConfig = { clientId: "app-1", capiConfigId: "capi" }
    mocks.resolveForOwner.mockResolvedValue({ publicConfig })

    expect(await getWhatsappConnectData("100")).toEqual({
      settings: publicConfig,
      oauthCallbackUrl:
        "https://broker.example.test/integrations/whatsapp/callback",
      coexistIntegrationIds: ["3"],
    })
    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "credential-owner",
      type: "whatsapp",
    })
    expect(mocks.listCoexistIds).toHaveBeenCalledWith("100")
  })

  test("still answers when the platform has no WhatsApp app: the button explains it on click", async () => {
    mocks.resolveForOwner.mockResolvedValue(null)

    expect((await getWhatsappConnectData("100")).settings).toBeNull()
  })
})
