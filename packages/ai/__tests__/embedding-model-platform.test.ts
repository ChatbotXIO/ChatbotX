import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admissionOpen: true,
  resolutions: {} as Record<string, unknown>,
}))

vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => {
  const actual =
    await original<
      typeof import("@chatbotx.io/business/ai-platform-credential")
    >()
  return {
    ...actual,
    admitPlatformCall: () => {
      if (!state.admissionOpen) {
        throw new actual.AiPlatformAdmissionError("notConfigured")
      }
    },
  }
})

const platformOpenai = {
  id: "int-openai",
  workspaceId: "ws-1",
  auth: { authType: "platformManaged" },
  credentialSource: "platform",
  platformGrant: {
    credentialKind: "agent",
    admissionKind: "llm",
    workspaceId: "ws-1",
    ownerId: "owner-1",
    provider: "openai",
    apiKey: "platform-openai",
  },
}
const byokGemini = {
  id: "int-gemini",
  workspaceId: "ws-1",
  auth: { authType: "secretText", secretText: "gemini-own" },
  credentialSource: "workspace",
}

vi.mock("../src/server/runtime-integration", () => ({
  resolveRuntimeAIIntegration: async ({ provider }: { provider: string }) =>
    state.resolutions[provider] ?? { status: "missing" },
}))

const { embed } = await import("ai")
const { resolveEmbeddingModel, EmbeddingProviderNotConfiguredError } =
  await import("../src/server/embedding-model")
const { findAiPlatformError } = await import("../src/server/platform-model")

const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }))

beforeEach(() => {
  state.admissionOpen = true
  state.resolutions = {
    openai: { status: "ok", integration: platformOpenai },
    gemini: { status: "ok", integration: byokGemini },
  }
  fetchMock.mockClear()
  vi.stubGlobal("fetch", fetchMock)
})

describe("resolveEmbeddingModel with a platform OpenAI row", () => {
  test("keeps OpenAI even when the workspace also has Gemini", async () => {
    const resolved = await resolveEmbeddingModel("ws-1")
    expect(resolved.provider).toBe("openai")
  })

  test("admission rejected: no Gemini fallback, no request sent", async () => {
    state.admissionOpen = false
    const resolved = await resolveEmbeddingModel("ws-1")
    expect(resolved.provider).toBe("openai")
    const error = await embed({
      model: resolved.model,
      value: "x",
      maxRetries: 0,
    }).catch((caught: unknown) => caught)
    expect(findAiPlatformError(error)?.reason).toBe("notConfigured")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("platform OpenAI disabled: hard error with the reason, not Gemini", async () => {
    state.resolutions.openai = { status: "unavailable", reason: "disabled" }
    const error = await resolveEmbeddingModel("ws-1").catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(EmbeddingProviderNotConfiguredError)
    expect(error).toMatchObject({ reason: "disabled" })
  })

  test("no OpenAI row at all still uses Gemini", async () => {
    state.resolutions.openai = { status: "missing" }
    await expect(resolveEmbeddingModel("ws-1")).resolves.toMatchObject({
      provider: "gemini",
    })
  })
})
