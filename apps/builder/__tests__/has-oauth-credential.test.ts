// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveForOwner: vi.fn(),
  resolveEffectiveCredentialId: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: {
    resolveForOwner: mocks.resolveForOwner,
    resolveEffectiveCredentialId: mocks.resolveEffectiveCredentialId,
  },
  instagramIntegrationService: {},
}))
vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    instagram: { credentialType: "instagram" },
    messenger: { credentialType: "messenger" },
    telegram: {},
  },
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(async () => "https://app.test/callback"),
}))

const { hasOAuthCredential, resolveOAuthCredential } = await import(
  "@/features/connections/lib/resolve-connect-credential"
)

const owner = { ownerId: "owner-1" }
const BASE = { clientId: "app", clientSecret: "secret", version: "v25.0" }

beforeEach(() => {
  vi.clearAllMocks()
})

describe("hasOAuthCredential", () => {
  test("is true when a credential row is in effect, without decrypting it", async () => {
    mocks.resolveEffectiveCredentialId.mockResolvedValue("cred-1")

    await expect(
      hasOAuthCredential({ provider: "messenger", ...owner }),
    ).resolves.toBe(true)
    expect(mocks.resolveEffectiveCredentialId).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "messenger",
    })
    expect(mocks.resolveForOwner).not.toHaveBeenCalled()
  })

  test("is false when no credential exists, and for a provider with no credential type", async () => {
    mocks.resolveEffectiveCredentialId.mockResolvedValue(null)
    await expect(
      hasOAuthCredential({ provider: "messenger", ...owner }),
    ).resolves.toBe(false)

    await expect(
      hasOAuthCredential({ provider: "telegram", ...owner }),
    ).resolves.toBe(false)
  })

  test("an infrastructure failure is thrown, never read as 'not configured'", async () => {
    mocks.resolveEffectiveCredentialId.mockRejectedValue(new Error("db down"))

    await expect(
      hasOAuthCredential({ provider: "messenger", ...owner }),
    ).rejects.toThrow("db down")
  })

  test.each([
    ["Unified Login only", { ...BASE, unifiedLoginConfigId: "cfg" }],
    ["Instagram Login only", { ...BASE }],
    [
      "both logins",
      {
        ...BASE,
        unifiedLoginConfigId: "cfg",
        legacyClientId: "ig",
        legacyClientSecret: "ig-secret",
      },
    ],
  ])("agrees with resolveOAuthCredential for an Instagram credential with %s", async (_name, config) => {
    mocks.resolveEffectiveCredentialId.mockResolvedValue("cred-1")
    mocks.resolveForOwner.mockResolvedValue({ config })

    const resolved = await resolveOAuthCredential({
      provider: "instagram",
      ...owner,
    })

    expect(resolved).not.toBeNull()
    await expect(
      hasOAuthCredential({ provider: "instagram", ...owner }),
    ).resolves.toBe(true)
  })
})
