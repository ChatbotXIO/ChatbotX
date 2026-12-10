// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const { findDecryptedSpy, removeSpy, resolveSpy, upsertSpy } = vi.hoisted(
  () => ({
    findDecryptedSpy: vi.fn(),
    removeSpy: vi.fn(),
    resolveSpy: vi.fn(),
    upsertSpy: vi.fn(),
  }),
)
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
    remove: removeSpy,
    upsert: upsertSpy,
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("../src/features/platform-credentials/scope", () => ({
  credentialScopeSchema: {},
  resolveCredentialScopedUserId: resolveSpy,
}))
const { instagramCredentialUpdateSchema } = await import(
  "@chatbotx.io/database/partials"
)
const { deleteInstagramSettingsAction } = await import(
  "../src/features/platform-credentials/instagram/delete-instagram-settings.action"
)
const { updateInstagramSettingAction } = await import(
  "../src/features/platform-credentials/instagram/update-instagram-settings.action"
)
const call = (action: unknown) => action as (args: any) => Promise<unknown>
describe("Instagram credential actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveSpy.mockReturnValue("user-1")
  })
  test("upserts all fields", async () => {
    await call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: {
        clientId: "id",
        version: "v1",
        verifyToken: "verify",
        clientSecret: "secret",
      },
    })
    expect(upsertSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "instagram",
      config: {
        clientId: "id",
        version: "v1",
        verifyToken: "verify",
        clientSecret: "secret",
      },
    })
  })
  const unifiedInput = {
    clientId: "meta-app",
    version: "v25.0",
    verifyToken: "verify",
    clientSecret: "meta-secret",
    unifiedLoginConfigId: "config-1",
  }
  const saveUnified = (legacyClientSecret: string) =>
    call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: { ...unifiedInput, legacyClientSecret },
    })
  const savedConfig = () => upsertSpy.mock.calls[0][0].config

  test("a typed old Instagram app secret is saved", async () => {
    await saveUnified("old-secret")
    expect(savedConfig()).toEqual({
      ...unifiedInput,
      legacyClientSecret: "old-secret",
    })
    expect(findDecryptedSpy).not.toHaveBeenCalled()
  })
  test("a blank old Instagram app secret keeps the stored one", async () => {
    findDecryptedSpy.mockResolvedValue({
      config: { legacyClientSecret: "stored-secret" },
    })
    await saveUnified("")
    expect(findDecryptedSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "instagram",
    })
    expect(savedConfig().legacyClientSecret).toBe("stored-secret")
  })
  test("the old Instagram app secret is dropped without a Unified Login configuration", async () => {
    await call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: {
        ...unifiedInput,
        unifiedLoginConfigId: "",
        legacyClientSecret: "old-secret",
      },
    })
    expect(savedConfig()).not.toHaveProperty("legacyClientSecret")
  })
  test("the Instagram Login app ID is saved next to its secret", async () => {
    await call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: {
        ...unifiedInput,
        legacyClientId: "ig-app",
        legacyClientSecret: "ig-secret",
      },
    })
    expect(savedConfig()).toEqual({
      ...unifiedInput,
      legacyClientId: "ig-app",
      legacyClientSecret: "ig-secret",
    })
  })
  test("a blank Instagram Login app ID removes it but keeps the stored secret for webhooks", async () => {
    findDecryptedSpy.mockResolvedValue({
      config: { legacyClientId: "ig-app", legacyClientSecret: "stored-secret" },
    })
    await call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: { ...unifiedInput, legacyClientId: "" },
    })
    expect(savedConfig()).not.toHaveProperty("legacyClientId")
    expect(savedConfig().legacyClientSecret).toBe("stored-secret")
  })
  const saveInstagramLoginApp = (legacyClientId: string) =>
    call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: { ...unifiedInput, legacyClientId, legacyClientSecret: "" },
    })
  test("a blank secret keeps the stored one while the App ID stays the same", async () => {
    findDecryptedSpy.mockResolvedValue({
      config: { legacyClientId: "ig-app", legacyClientSecret: "stored-secret" },
    })
    await saveInstagramLoginApp("ig-app")
    expect(savedConfig()).toMatchObject({
      legacyClientId: "ig-app",
      legacyClientSecret: "stored-secret",
    })
  })
  test("a new App ID with a blank secret is refused, never saved with the old app's secret", async () => {
    findDecryptedSpy.mockResolvedValue({
      config: { legacyClientId: "ig-app", legacyClientSecret: "stored-secret" },
    })
    await expect(saveInstagramLoginApp("other-app")).rejects.toThrow()
    expect(upsertSpy).not.toHaveBeenCalled()
  })
  test("an App ID without any secret is refused", async () => {
    findDecryptedSpy.mockResolvedValue(null)
    await expect(saveInstagramLoginApp("ig-app")).rejects.toThrow()
    expect(upsertSpy).not.toHaveBeenCalled()
  })
  test("the Instagram Login app is dropped without a Unified Login configuration", async () => {
    await call(updateInstagramSettingAction)({
      ctx: { user: { id: "user-1" } },
      bindArgsParsedInputs: ["user"],
      parsedInput: {
        ...unifiedInput,
        unifiedLoginConfigId: "",
        legacyClientId: "ig-app",
        legacyClientSecret: "ig-secret",
      },
    })
    expect(savedConfig()).not.toHaveProperty("legacyClientId")
    expect(savedConfig()).not.toHaveProperty("legacyClientSecret")
  })
  test.each([
    "clientId",
    "version",
    "verifyToken",
    "clientSecret",
  ])("rejects empty %s", (field) => {
    expect(
      instagramCredentialUpdateSchema.safeParse({
        clientId: "id",
        version: "v1",
        verifyToken: "verify",
        clientSecret: "secret",
        [field]: "",
      }).success,
    ).toBe(false)
  })
  test("deletes user and platform credentials", async () => {
    await call(deleteInstagramSettingsAction)({
      ctx: { user: { id: "u" } },
      bindArgsParsedInputs: ["user"],
    })
    expect(removeSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "instagram",
    })
    resolveSpy.mockReturnValue(undefined)
    await call(deleteInstagramSettingsAction)({
      ctx: { user: { id: "a" } },
      bindArgsParsedInputs: ["platform"],
    })
    expect(removeSpy).toHaveBeenCalledWith({
      userId: undefined,
      type: "instagram",
    })
  })
})
