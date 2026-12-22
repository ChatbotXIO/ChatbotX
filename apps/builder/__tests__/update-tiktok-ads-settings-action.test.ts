// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const { findDecryptedSpy, upsertSpy } = vi.hoisted(() => ({
  findDecryptedSpy: vi.fn(),
  upsertSpy: vi.fn(),
}))
vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, any> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: unknown) => handler
  return { authActionClient: chain }
})
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: {
    findDecrypted: findDecryptedSpy,
    upsert: upsertSpy,
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("../src/features/platform-credentials/scope", () => ({
  credentialScopeSchema: {},
  resolveCredentialScopedUserId: () => "user-1",
}))
const { updateTiktokAdsSettingsAction } = await import(
  "../src/features/platform-credentials/tiktok-ads/update-tiktok-ads-settings.action"
)
const call = (input: Record<string, string>) =>
  (updateTiktokAdsSettingsAction as unknown as (args: any) => Promise<unknown>)(
    {
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: { authorizationUrl: "https://ads.test/auth", ...input },
    },
  )

describe("updateTiktokAdsSettingsAction blank secret", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findDecryptedSpy.mockResolvedValue({
      config: { appId: "app-1", secret: "stored-secret" },
    })
  })

  test("refuses a changed App ID without a new secret", async () => {
    await expect(call({ appId: "app-2", secret: "" })).rejects.toMatchObject({
      code: "tiktokAds.secretRequired",
    })
    expect(upsertSpy).not.toHaveBeenCalled()
  })

  test("keeps the stored secret for the same App ID", async () => {
    await call({ appId: "app-1", secret: "" })

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          appId: "app-1",
          secret: "stored-secret",
        }),
      }),
    )
  })
})
