import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirstGemini: vi.fn(),
  findFirstOpenai: vi.fn(),
  geminiEmbedding: vi.fn(),
  openaiEmbedding: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      integrationGeminiModel: { findFirst: mocks.findFirstGemini },
      integrationOpenaiModel: { findFirst: mocks.findFirstOpenai },
    },
  },
}))

vi.mock("@ai-sdk/google", () => ({
  createGoogle: () => ({ embedding: mocks.geminiEmbedding }),
}))

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => ({ embedding: mocks.openaiEmbedding }),
}))

const { resolveEmbeddingModel } = await import("../src/server/embedding-model")

describe("resolveEmbeddingModel", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findFirstOpenai.mockResolvedValue(undefined)
    mocks.findFirstGemini.mockResolvedValue({
      auth: { authType: "secretText", secretText: "gemini-key" },
    })
    mocks.geminiEmbedding.mockReturnValue("gemini-embedding-model")
  })

  test("resolves Gemini when it is the only configured provider", async () => {
    await expect(resolveEmbeddingModel("workspace-1")).resolves.toEqual({
      model: "gemini-embedding-model",
      modelId: "gemini-embedding-001",
      provider: "gemini",
    })

    expect(mocks.geminiEmbedding).toHaveBeenCalledWith("gemini-embedding-001")
    expect(mocks.openaiEmbedding).not.toHaveBeenCalled()
  })

  test("keeps OpenAI embeddings on ada-002 after expanding the catalog", async () => {
    mocks.findFirstOpenai.mockResolvedValue({
      auth: { authType: "secretText", secretText: "openai-key" },
    })
    mocks.openaiEmbedding.mockReturnValue("openai-embedding-model")

    await expect(resolveEmbeddingModel("workspace-1")).resolves.toEqual({
      model: "openai-embedding-model",
      modelId: "text-embedding-ada-002",
      provider: "openai",
    })
    expect(mocks.openaiEmbedding).toHaveBeenCalledWith("text-embedding-ada-002")
    expect(mocks.geminiEmbedding).not.toHaveBeenCalled()
  })
})
