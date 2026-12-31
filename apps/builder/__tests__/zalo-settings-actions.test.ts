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
const { zaloCredentialUpdateSchema } = await import(
  "@chatbotx.io/database/partials"
)
const { deleteZaloSettingsAction } = await import(
  "../src/features/platform-credentials/zalo/delete-zalo-settings.action"
)
const { updateZaloSettingsAction } = await import(
  "../src/features/platform-credentials/zalo/update-zalo-settings.action"
)
const call = (action: unknown) => action as (args: any) => Promise<unknown>
describe("Zalo credential actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveSpy.mockReturnValue("user-1")
    findDecryptedSpy.mockResolvedValue(undefined)
  })
  test("upserts all fields", async () => {
    await call(updateZaloSettingsAction)({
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
      type: "zalo",
      config: {
        clientId: "id",
        version: "v1",
        verifyToken: "verify",
        clientSecret: "secret",
      },
    })
  })
  test.each(["clientId", "version"])("rejects empty %s", (field) => {
    expect(
      zaloCredentialUpdateSchema.safeParse({
        clientId: "id",
        version: "v1",
        verifyToken: "verify",
        clientSecret: "secret",
        [field]: "",
      }).success,
    ).toBe(false)
  })
  describe("with a stored credential", () => {
    const verifiedAt = new Date("2026-12-31T00:00:00Z")
    const stored = {
      config: {
        clientId: "id",
        version: "v1",
        verifyToken: "stored-key",
        clientSecret: "stored-secret",
      },
      publicConfig: { clientId: "id", version: "v1", hasVerifyToken: true },
      isVerified: true,
      verifiedAt,
    }
    const save = (parsedInput: object) =>
      call(updateZaloSettingsAction)({
        ctx: { user: { id: "user-1" } },
        bindArgsParsedInputs: ["user"],
        parsedInput: { clientId: "id", version: "v1", ...parsedInput },
      })

    beforeEach(() => {
      findDecryptedSpy.mockResolvedValue(stored)
    })

    test("blank secrets keep the stored ones and the verification", async () => {
      await save({ version: "v2", verifyToken: "", clientSecret: "" })

      expect(findDecryptedSpy).toHaveBeenCalledWith({
        userId: "user-1",
        type: "zalo",
        strict: true,
      })
      expect(upsertSpy).toHaveBeenCalledWith({
        userId: "user-1",
        type: "zalo",
        config: { ...stored.config, version: "v2" },
        isVerified: true,
        verifiedAt,
      })
    })

    test("a new key keeps the app secret and has to be verified again", async () => {
      await save({ verifyToken: "new-key" })

      expect(upsertSpy).toHaveBeenCalledWith({
        userId: "user-1",
        type: "zalo",
        config: { ...stored.config, verifyToken: "new-key" },
      })
    })

    test("a value saved before the form named the key is not kept", async () => {
      findDecryptedSpy.mockResolvedValue({
        ...stored,
        publicConfig: { ...stored.publicConfig, hasVerifyToken: undefined },
        isVerified: false,
      })

      await save({})

      expect(upsertSpy).toHaveBeenCalledWith({
        userId: "user-1",
        type: "zalo",
        config: { ...stored.config, verifyToken: "" },
      })
    })

    test("another App ID needs its own App Secret and drops the old key", async () => {
      await expect(save({ clientId: "other" })).rejects.toMatchObject({
        code: "zalo.appSecretRequired",
      })
      expect(upsertSpy).not.toHaveBeenCalled()

      await save({ clientId: "other", clientSecret: "other-secret" })

      expect(upsertSpy).toHaveBeenCalledWith({
        userId: "user-1",
        type: "zalo",
        config: {
          clientId: "other",
          version: "v1",
          verifyToken: "",
          clientSecret: "other-secret",
        },
      })
    })
  })
  test("deletes user and platform credentials", async () => {
    await call(deleteZaloSettingsAction)({
      ctx: { user: { id: "u" } },
      bindArgsParsedInputs: ["user"],
    })
    expect(removeSpy).toHaveBeenCalledWith({ userId: "user-1", type: "zalo" })
    resolveSpy.mockReturnValue(undefined)
    await call(deleteZaloSettingsAction)({
      ctx: { user: { id: "a" } },
      bindArgsParsedInputs: ["platform"],
    })
    expect(removeSpy).toHaveBeenCalledWith({ userId: undefined, type: "zalo" })
  })
})
