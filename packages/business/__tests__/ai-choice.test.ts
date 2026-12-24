import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claude: vi.fn(),
  compatible: vi.fn(),
  deepseek: vi.fn(),
  elevenlabs: vi.fn(),
  elevenlabsVoices: vi.fn(),
  gemini: vi.fn(),
  muse: vi.fn(),
  openai: vi.fn(),
  openrouter: vi.fn(),
  savedChoices: vi.fn(),
  seedance: vi.fn(),
  platform: vi.fn(),
  translation: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiSettingsRepository: { findChoices: mocks.savedChoices },
}))

vi.mock("../src/integration-gemini/service", () => ({
  integrationGeminiService: { findByWorkspaceId: mocks.gemini },
}))
vi.mock("../src/integration-openai/service", () => ({
  integrationOpenAIService: { findByWorkspaceId: mocks.openai },
}))
vi.mock("../src/integration-claude/service", () => ({
  integrationClaudeService: { findByWorkspaceId: mocks.claude },
}))
vi.mock("../src/integration-deepseek/service", () => ({
  integrationDeepSeekService: { findByWorkspaceId: mocks.deepseek },
}))
vi.mock("../src/integration-openrouter/service", () => ({
  integrationOpenRouterService: { findByWorkspaceId: mocks.openrouter },
}))
vi.mock("../src/integration-elevenlabs/service", () => ({
  integrationElevenLabsService: {
    findByWorkspaceId: mocks.elevenlabs,
    hasVoice: async (_workspaceId: string, voiceId: string) =>
      (await mocks.elevenlabsVoices()).some(
        (voice: { voiceId: string }) => voice.voiceId === voiceId,
      ),
    listVoices: mocks.elevenlabsVoices,
  },
}))
vi.mock("../src/integration-seedance/service", () => ({
  integrationSeedanceService: { findByWorkspaceId: mocks.seedance },
}))
vi.mock("../src/integration-muse/service", () => ({
  integrationMuseService: { findByWorkspaceId: mocks.muse },
}))
vi.mock("../src/integration-openai-compatible/service", () => ({
  integrationOpenaiCompatibleService: { listByWorkspaceId: mocks.compatible },
}))
vi.mock("../src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: { getStatus: mocks.platform },
}))
vi.mock("../src/translation/settings-service", () => ({
  inboxTranslationSettingsService: { get: mocks.translation },
}))

const { POST_AI_IMAGE_MODELS, resolvePostAiImageModel, resolvePostAiModel } =
  await import("../src/social-post-ai/ai-choice.service")

const W = "w1"

beforeEach(() => {
  vi.resetAllMocks()
  for (const mock of [
    mocks.claude,
    mocks.deepseek,
    mocks.gemini,
    mocks.muse,
    mocks.openai,
    mocks.openrouter,
  ]) {
    mock.mockResolvedValue(undefined)
  }
  mocks.compatible.mockResolvedValue([])
  mocks.elevenlabs.mockResolvedValue(undefined)
  mocks.seedance.mockResolvedValue(undefined)
  mocks.elevenlabsVoices.mockResolvedValue([])
  mocks.translation.mockResolvedValue(null)
  mocks.platform.mockResolvedValue({ enabled: false, available: false })
  mocks.savedChoices.mockResolvedValue({})
})

describe("resolvePostAiModel", () => {
  test("a model the caller sent wins, for a provider and for an OpenAI-compatible integration", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "openai" },
    })
    mocks.compatible.mockResolvedValue([{ enabled: true, id: "123" }])
    mocks.claude.mockResolvedValue({ model: "c" })

    expect(
      await resolvePostAiModel({
        integrationId: "claude",
        model: "m",
        workspaceId: W,
      }),
    ).toEqual({ model: "m", provider: "claude" })
    expect(
      await resolvePostAiModel({
        integrationId: "123",
        model: "m",
        workspaceId: W,
      }),
    ).toEqual({ integrationId: "123", kind: "openaiCompatible", model: "m" })
  })

  test("an OpenAI-compatible integration of another workspace is 404, never its key", async () => {
    mocks.compatible.mockResolvedValue([{ enabled: true, id: "999" }])

    await expect(
      resolvePostAiModel({ integrationId: "123", model: "m", workspaceId: W }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
    expect(mocks.compatible).toHaveBeenCalledWith(W)
  })

  test("a model the caller sent for an integration that is not connected is 404", async () => {
    await expect(
      resolvePostAiModel({
        integrationId: "claude",
        model: "m",
        workspaceId: W,
      }),
    ).rejects.toMatchObject({
      code: "notFound",
      httpStatusCode: 404,
      message: "AI integration is not connected",
    })
  })

  test("half a choice (an id without a model) is no choice", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "openai" },
    })
    mocks.openai.mockResolvedValue({ model: "o" })

    expect(
      await resolvePostAiModel({ integrationId: "claude", workspaceId: W }),
    ).toEqual({ model: "o", provider: "openai" })
  })

  test("an id that is neither a provider nor an integration id is no choice", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "openai" },
    })
    mocks.openai.mockResolvedValue({ model: "o" })

    expect(
      await resolvePostAiModel({
        integrationId: "nope",
        model: "m",
        workspaceId: W,
      }),
    ).toEqual({ model: "o", provider: "openai" })
  })

  test("writing ignores the Inbox translation model", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "gemini" },
    })
    mocks.gemini.mockResolvedValue({ model: "g" })
    mocks.claude.mockResolvedValue({ model: "c" })

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      model: "g",
      provider: "gemini",
    })
  })

  test("a stale Inbox translation model (integration removed) is skipped for another connected AI", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "gemini" },
    })
    mocks.claude.mockResolvedValue({ model: "c" })

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      model: "c",
      provider: "claude",
    })
  })

  test("a translation model on a disabled OpenAI-compatible integration is skipped too", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { integrationId: "7", kind: "openaiCompatible", model: "t" },
    })
    mocks.compatible.mockResolvedValue([{ enabled: false, id: "7" }])
    mocks.claude.mockResolvedValue({ model: "c" })

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      model: "c",
      provider: "claude",
    })
  })

  test("a stale translation model and nothing else connected is aiNotConnected", async () => {
    mocks.translation.mockResolvedValue({
      modelConfig: { model: "t", provider: "gemini" },
    })

    await expect(resolvePostAiModel({ workspaceId: W })).rejects.toMatchObject({
      code: "aiNotConnected",
    })
  })

  test("with nothing chosen, the connected integration is used with the model its owner set", async () => {
    mocks.claude.mockResolvedValue({ model: "claude-sonnet" })

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      model: "claude-sonnet",
      provider: "claude",
    })
    expect(mocks.claude).toHaveBeenCalledWith(W)
  })

  test("several connected: the first in the AI agent runtime's order", async () => {
    mocks.claude.mockResolvedValue({ model: "c" })
    mocks.openai.mockResolvedValue({ model: "o" })

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      model: "o",
      provider: "openai",
    })
  })

  test("an enabled OpenAI-compatible integration counts after the providers; a disabled one does not", async () => {
    mocks.compatible.mockResolvedValue([
      { enabled: false, id: "1", defaultModel: "off" },
      { enabled: true, id: "2", defaultModel: "on" },
    ])

    expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
      integrationId: "2",
      kind: "openaiCompatible",
      model: "on",
    })
  })

  test("nothing connected is aiNotConnected", async () => {
    await expect(resolvePostAiModel({ workspaceId: W })).rejects.toMatchObject({
      code: "aiNotConnected",
      data: {
        fix: expect.stringContaining("Settings > Integrations"),
        url: "/space/w1/settings/integrations",
      },
      httpStatusCode: 409,
    })
  })
})

describe("resolvePostAiImageModel", () => {
  test("only Claude connected (it cannot create images) is null", async () => {
    mocks.claude.mockResolvedValue({ model: "c" })

    expect(await resolvePostAiImageModel({ workspaceId: W })).toBeNull()
  })

  test("an OpenAI-compatible integration is not an image AI", async () => {
    mocks.compatible.mockResolvedValue([{ enabled: true, id: "2" }])

    expect(await resolvePostAiImageModel({ workspaceId: W })).toBeNull()
  })

  test("with nothing remembered, the first connected image AI in the runtime's order, with its default image model", async () => {
    mocks.openai.mockResolvedValue({ model: "o" })
    mocks.gemini.mockResolvedValue({ model: "g" })

    expect(await resolvePostAiImageModel({ workspaceId: W })).toEqual({
      modelId: POST_AI_IMAGE_MODELS.gemini,
      provider: "gemini",
    })
  })
})

test("Platform writing requires an explicit choice and never inherits translation billing", async () => {
  mocks.platform.mockResolvedValue({
    enabled: true,
    available: true,
    defaultModels: { chat: "writer" },
    models: [{ model: "writer", capabilities: ["chat"] }],
  })
  mocks.translation.mockResolvedValue({
    modelConfig: { kind: "aiPlatform", model: "" },
  })
  await expect(resolvePostAiModel({ workspaceId: W })).rejects.toMatchObject({
    code: "aiNotConnected",
  })
  expect(mocks.translation).not.toHaveBeenCalled()
  mocks.savedChoices.mockResolvedValue({
    write: { integrationId: "aiPlatform", model: "@default" },
  })
  expect(await resolvePostAiModel({ workspaceId: W })).toEqual({
    kind: "aiPlatform",
    model: "",
  })
  mocks.openai.mockResolvedValue({ model: "own" })
  mocks.platform.mockResolvedValue({
    enabled: false,
    defaultModels: {},
    models: [],
  })
  await expect(resolvePostAiModel({ workspaceId: W })).rejects.toMatchObject({
    code: "aiNotConnected",
  })
})
