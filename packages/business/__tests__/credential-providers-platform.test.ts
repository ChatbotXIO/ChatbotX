import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  verifyAiProviderApiKey: vi.fn(async () => "valid"),
}))

vi.mock("../src/integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verifyAiProviderApiKey,
}))
vi.mock("../src/keys", () => ({ isCloud: () => false }))

const providers = await import("../src/connection/credential-providers")

const cases = [
  ["claude", providers.claudeConnectionProvider],
  ["deepseek", providers.deepseekConnectionProvider],
  ["gemini", providers.geminiConnectionProvider],
  ["muse", providers.museConnectionProvider],
  ["openai", providers.openaiConnectionProvider],
  ["openrouter", providers.openrouterConnectionProvider],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyAiProviderApiKey.mockResolvedValue("valid")
})

describe.each(
  cases,
)("%s connection provider with the platform key", (_name, provider) => {
  const fromCredentials = provider.fromCredentials
  if (!fromCredentials) {
    throw new Error("missing fromCredentials")
  }

  it("declares credentialSource, optional apiKey and the notice version", () => {
    expect(provider.configFields).toEqual([
      expect.objectContaining({
        name: "credentialSource",
        type: "enum",
        enumValues: ["own", "platform"],
        required: false,
      }),
      expect.objectContaining({
        name: "apiKey",
        type: "secret",
        required: false,
      }),
      expect.objectContaining({
        name: "acceptedPlatformKey",
        type: "boolean",
        required: false,
      }),
    ])
  })

  it("platform: stores only the pointer and probes nothing", async () => {
    await expect(
      fromCredentials({ credentialSource: "platform" }),
    ).resolves.toEqual({ authType: "platformManaged" })
    expect(mocks.verifyAiProviderApiKey).not.toHaveBeenCalled()
  })

  it("own / default: BYOK secretText as before", async () => {
    await expect(fromCredentials({ apiKey: "sk-own" })).resolves.toEqual({
      authType: "secretText",
      secretText: "sk-own",
    })
    await expect(
      fromCredentials({ credentialSource: "own", apiKey: "sk-own" }),
    ).resolves.toMatchObject({ authType: "secretText" })
    expect(mocks.verifyAiProviderApiKey).toHaveBeenCalledTimes(2)
  })

  it("a missing apiKey is rejected only for own", async () => {
    await expect(fromCredentials({ credentialSource: "own" })).rejects.toThrow()
    await expect(fromCredentials({})).rejects.toThrow()
    await expect(
      fromCredentials({ credentialSource: "platform" }),
    ).resolves.toBeDefined()
  })

  it("health check never calls the provider for a platform-managed row", async () => {
    await expect(
      provider.verify({ auth: { authType: "platformManaged" } }),
    ).resolves.toEqual({ ok: true })
    expect(mocks.verifyAiProviderApiKey).not.toHaveBeenCalled()
  })
})
