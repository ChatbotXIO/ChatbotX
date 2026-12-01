import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  openai: vi.fn(),
  gemini: vi.fn(),
  getAvailability: vi.fn(),
  admit: vi.fn(),
}))

vi.mock("../src/integration-openai/service", () => ({
  integrationOpenAIService: { findByWorkspaceId: mocks.openai },
}))
vi.mock("../src/integration-gemini/service", () => ({
  integrationGeminiService: { findByWorkspaceId: mocks.gemini },
}))
vi.mock("../src/ai-platform-credential/service", () => ({
  aiPlatformCredentialService: { getAvailability: mocks.getAvailability },
}))
vi.mock("../src/ai-platform-credential/admission", () => ({
  admitPlatformCall: mocks.admit,
}))

const { aiFileService } = await import("../src/ai-file/service")

const platformRow = { id: "o", auth: { authType: "platformManaged" } }
const byokRow = { id: "g", auth: { authType: "secretText", secretText: "k" } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.openai.mockResolvedValue(undefined)
  mocks.gemini.mockResolvedValue(undefined)
})

describe("assertEmbeddingProviderConfigured with platform keys", () => {
  test("rejects a platform OpenAI row whose provider is disabled", async () => {
    mocks.openai.mockResolvedValue(platformRow)
    mocks.gemini.mockResolvedValue(byokRow)
    mocks.getAvailability.mockResolvedValue({
      provider: "openai",
      available: false,
      reason: "disabled",
    })
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).rejects.toMatchObject({
      code: "noEmbeddingProvider",
      data: { reason: "disabled" },
    })
    expect(mocks.getAvailability).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(mocks.admit).not.toHaveBeenCalled()
  })

  test("accepts an available platform row", async () => {
    mocks.gemini.mockResolvedValue(platformRow)
    mocks.getAvailability.mockResolvedValue({
      provider: "gemini",
      available: true,
      models: [
        {
          model: "gemini-embedding-001",
          capability: "embedding",
          deductionMessages: 0,
        },
      ],
    })
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).resolves.toBeUndefined()
  })

  test("rejects an available platform row whose embedding model is not enabled", async () => {
    mocks.openai.mockResolvedValue(platformRow)
    mocks.getAvailability.mockResolvedValue({
      provider: "openai",
      available: true,
      models: [
        { model: "gpt-6.2-sol", capability: "chat", deductionMessages: 1 },
      ],
    })
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).rejects.toMatchObject({
      code: "noEmbeddingProvider",
      data: { reason: "modelNotEnabled", model: "text-embedding-ada-002" },
    })
  })

  test("a different embedding model enabled does not satisfy the pinned one", async () => {
    mocks.openai.mockResolvedValue(platformRow)
    mocks.getAvailability.mockResolvedValue({
      provider: "openai",
      available: true,
      models: [
        {
          model: "text-embedding-3-large",
          capability: "embedding",
          deductionMessages: 0,
        },
      ],
    })
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).rejects.toMatchObject({ data: { reason: "modelNotEnabled" } })
  })

  test("BYOK rows skip the platform check", async () => {
    mocks.openai.mockResolvedValue(byokRow)
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).resolves.toBeUndefined()
    expect(mocks.getAvailability).not.toHaveBeenCalled()
  })

  test("no row at all is still noEmbeddingProvider", async () => {
    await expect(
      aiFileService.assertEmbeddingProviderConfigured("ws-1"),
    ).rejects.toMatchObject({ code: "noEmbeddingProvider" })
  })
})
