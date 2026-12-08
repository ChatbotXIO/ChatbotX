// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  resolveOwner: vi.fn(),
  resolveForOwner: vi.fn(),
}))

// Only what the Destinations page may use exists: no list of integration rows
// (Messenger, Instagram or WhatsApp) can be read through this mock.
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: mocks.findById },
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: mocks.resolveOwner,
}))

const { getWhatsappConnectData } = await import(
  "@/features/conversions/queries/whatsapp-connect-data"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findById.mockResolvedValue({ id: "100", ownerId: "workspace-owner" })
  mocks.resolveOwner.mockResolvedValue("credential-owner")
})

describe("getWhatsappConnectData", () => {
  test("returns the public settings of the tenant-aware credential owner", async () => {
    const publicConfig = { clientId: "app-1", capiConfigId: "capi" }
    mocks.resolveForOwner.mockResolvedValue({ publicConfig })

    expect(await getWhatsappConnectData("100")).toEqual({
      settings: publicConfig,
    })
    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "credential-owner",
      type: "whatsapp",
    })
  })

  test("still answers when the platform has no WhatsApp app: the button explains it on click", async () => {
    mocks.resolveForOwner.mockResolvedValue(null)

    expect((await getWhatsappConnectData("100")).settings).toBeNull()
  })
})
