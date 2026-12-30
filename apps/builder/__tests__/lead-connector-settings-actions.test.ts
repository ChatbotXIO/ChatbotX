// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const { findDecryptedSpy, removeSpy, scopeSpy, upsertSpy } = vi.hoisted(() => ({
  findDecryptedSpy: vi.fn(),
  removeSpy: vi.fn(),
  scopeSpy: vi.fn(),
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
    remove: removeSpy,
    upsert: upsertSpy,
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("../src/features/platform-credentials/scope", () => ({
  credentialScopeSchema: {},
  resolveCredentialScopedUserId: scopeSpy,
}))

const { leadConnectorCredentialUpdateSchema } = await import(
  "@chatbotx.io/database/partials"
)
const { deleteLeadConnectorSettingsAction } = await import(
  "../src/features/platform-credentials/lead-connector/delete-lead-connector-settings.action"
)
const { updateLeadConnectorSettingsAction } = await import(
  "../src/features/platform-credentials/lead-connector/update-lead-connector-settings.action"
)

const user = { id: "user-1" }
const run = (action: unknown, args: Record<string, unknown>) =>
  (action as (input: unknown) => Promise<unknown>)({
    ctx: { user },
    bindArgsParsedInputs: ["user"],
    ...args,
  })
const save = (parsedInput: { clientId: string; clientSecret?: string }) =>
  run(updateLeadConnectorSettingsAction, { parsedInput })

describe("LeadConnector app key actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    scopeSpy.mockResolvedValue("user-1")
    findDecryptedSpy.mockResolvedValue({
      config: { clientId: "app-1", clientSecret: "stored-secret" },
    })
  })

  test("saves through upsert, which encrypts, and returns nothing", async () => {
    const result = await save({ clientId: "app-1", clientSecret: "secret" })

    expect(upsertSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "leadConnector",
      config: { clientId: "app-1", clientSecret: "secret" },
    })
    expect(result).toBeUndefined()
    expect(findDecryptedSpy).not.toHaveBeenCalled()
    // Writing needs the entitlement: no `allowWithoutEntitlement`.
    expect(scopeSpy).toHaveBeenCalledWith(user, "user")
  })

  test("keeps the stored secret on a blank one for the same client id", async () => {
    await save({ clientId: "app-1", clientSecret: "" })

    expect(findDecryptedSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "leadConnector",
      strict: true,
    })
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { clientId: "app-1", clientSecret: "stored-secret" },
      }),
    )
  })

  test.each([
    [
      "a changed client id",
      { config: { clientId: "app-1", clientSecret: "s" } },
    ],
    ["no stored credential", undefined],
  ])("refuses a blank secret with %s", async (_name, stored) => {
    findDecryptedSpy.mockResolvedValue(stored)

    await expect(save({ clientId: "app-2" })).rejects.toMatchObject({
      code: "leadConnector.secretRequired",
    })
    expect(upsertSpy).not.toHaveBeenCalled()
  })

  test("writes nothing when the caller may not manage this scope", async () => {
    scopeSpy.mockRejectedValue(new Error("Unauthorized"))

    await expect(
      save({ clientId: "app-1", clientSecret: "secret" }),
    ).rejects.toThrow("Unauthorized")
    await expect(run(deleteLeadConnectorSettingsAction, {})).rejects.toThrow(
      "Unauthorized",
    )
    expect(upsertSpy).not.toHaveBeenCalled()
    expect(removeSpy).not.toHaveBeenCalled()
  })

  test("removes the caller's credential, also without the entitlement", async () => {
    await run(deleteLeadConnectorSettingsAction, {})

    expect(scopeSpy).toHaveBeenCalledWith(user, "user", {
      allowWithoutEntitlement: true,
    })
    expect(removeSpy).toHaveBeenCalledWith({
      userId: "user-1",
      type: "leadConnector",
    })
  })

  test("trims the input and requires a client id, not a secret", () => {
    expect(
      leadConnectorCredentialUpdateSchema.parse({
        clientId: " app-1 ",
        clientSecret: " secret ",
      }),
    ).toEqual({ clientId: "app-1", clientSecret: "secret" })
    expect(
      leadConnectorCredentialUpdateSchema.safeParse({ clientId: "app-1" })
        .success,
    ).toBe(true)
    expect(
      leadConnectorCredentialUpdateSchema.safeParse({ clientId: "  " }).success,
    ).toBe(false)
  })
})
