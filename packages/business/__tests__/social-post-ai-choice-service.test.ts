import { beforeEach, describe, expect, test, vi } from "vitest"
import type { PostAiCatalog } from "../src/social-post-ai/model-choice"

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
  saveChoice: vi.fn(),
  savedChoices: vi.fn(),
  translation: vi.fn(),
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
vi.mock("../src/integration-muse/service", () => ({
  integrationMuseService: { findByWorkspaceId: mocks.muse },
}))
vi.mock("../src/integration-openai-compatible/service", () => ({
  integrationOpenaiCompatibleService: { listByWorkspaceId: mocks.compatible },
}))
vi.mock("../src/translation/settings-service", () => ({
  inboxTranslationSettingsService: { get: mocks.translation },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiSettingsRepository: {
    findChoices: mocks.savedChoices,
    saveChoice: mocks.saveChoice,
  },
}))

const { POST_AI_IMAGE_MODELS, postAiChoiceService } = await import(
  "../src/social-post-ai/ai-choice.service"
)

const W = "w1"
const option = (value: string) => ({ label: value.toUpperCase(), value })
const provider = (label: string, ...models: string[]) => ({
  label,
  models: models.map(option),
})
const catalog: PostAiCatalog = {
  chat: {
    claude: provider("Claude", "sonnet"),
    deepseek: provider("DeepSeek", "flash"),
    gemini: provider("Gemini", "g-fast", "g-pro"),
    muse: provider("Muse", "spark"),
    openai: provider("OpenAI", "o-mini", "o-big"),
    openrouter: provider("OpenRouter", "router"),
  },
  image: {
    gemini: [option("g-image")],
    muse: [option("m-image")],
    openai: [option("o-image")],
  },
  voiceModels: [option("tts-a"), option("tts-b")],
}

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
  mocks.elevenlabsVoices.mockResolvedValue([])
  mocks.translation.mockResolvedValue(null)
  mocks.savedChoices.mockResolvedValue({})
  mocks.saveChoice.mockResolvedValue(true)
})

/** The options of each task, as `choices` reports them. */
const optionsOf = async () => {
  const state = await postAiChoiceService.choices({ catalog, workspaceId: W })
  return {
    image: state.image.options,
    video: state.video.options,
    voice: state.voice.options,
    write: state.write.options,
  }
}

describe("options", () => {
  test("lists only what is connected and can do each task, with the catalog's models", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })
    mocks.claude.mockResolvedValue({ model: "sonnet" })
    mocks.compatible.mockResolvedValue([
      { defaultModel: "llama", enabled: true, id: "7", name: "Local" },
      { defaultModel: "off", enabled: false, id: "8", name: "Off" },
    ])

    const options = await optionsOf()

    expect(options.write.map((group) => group.integrationId)).toEqual([
      "openai",
      "claude",
      "7",
    ])
    expect(options.write[0]?.models.map((model) => model.value)).toEqual([
      "o-mini",
      "o-big",
    ])
    expect(options.write[2]).toMatchObject({ label: "Local" })
    expect(options.image.map((group) => group.integrationId)).toEqual([
      "openai",
    ])
    expect(options.voice).toHaveLength(1)
    expect(options.voice[0]?.voices).toHaveLength(13)
    expect(options.video).toEqual([])
  })

  test("only Claude connected: it writes, but cannot draw or speak", async () => {
    mocks.claude.mockResolvedValue({ model: "sonnet" })

    const options = await optionsOf()

    expect(options.write).toHaveLength(1)
    expect(options.image).toEqual([])
    expect(options.voice).toEqual([])
  })
})

describe("resolve", () => {
  test("the order is override, then saved, then default", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })
    mocks.gemini.mockResolvedValue({ model: "g-fast" })
    mocks.savedChoices.mockResolvedValue({
      write: { integrationId: "gemini", model: "g-pro" },
    })

    const override = await postAiChoiceService.resolve({
      override: { integrationId: "openai", model: "o-big" },
      task: "write",
      workspaceId: W,
    })
    const saved = await postAiChoiceService.resolve({
      task: "write",
      workspaceId: W,
    })
    mocks.savedChoices.mockResolvedValue({})
    const fallback = await postAiChoiceService.resolve({
      task: "write",
      workspaceId: W,
    })

    expect(override).toEqual({
      choice: { integrationId: "openai", model: "o-big" },
      source: "override",
    })
    expect(saved).toEqual({
      choice: { integrationId: "gemini", model: "g-pro" },
      source: "saved",
    })
    expect(fallback).toEqual({
      choice: { integrationId: "gemini", model: "g-fast" },
      source: "default",
    })
  })

  test("a saved choice whose integration was disconnected gives the default with `replaced`", async () => {
    const gone = { integrationId: "claude", model: "sonnet" }
    mocks.savedChoices.mockResolvedValue({ write: gone })
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    const resolved = await postAiChoiceService.resolve({
      task: "write",
      workspaceId: W,
    })

    expect(resolved).toEqual({
      choice: { integrationId: "openai", model: "o-mini" },
      replaced: gone,
      source: "default",
    })
  })

  test("a saved choice on a disabled OpenAI-compatible integration is replaced too", async () => {
    mocks.savedChoices.mockResolvedValue({
      write: { integrationId: "7", model: "llama" },
    })
    mocks.compatible.mockResolvedValue([
      { defaultModel: "llama", enabled: false, id: "7", name: "Local" },
    ])
    mocks.claude.mockResolvedValue({ model: "sonnet" })

    const resolved = await postAiChoiceService.resolve({
      task: "write",
      workspaceId: W,
    })

    expect(resolved?.choice).toEqual({
      integrationId: "claude",
      model: "sonnet",
    })
    expect(resolved?.replaced).toEqual({ integrationId: "7", model: "llama" })
  })

  test("images default to the first connected provider that draws, with its default image model", async () => {
    mocks.claude.mockResolvedValue({ model: "sonnet" })
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    const resolved = await postAiChoiceService.resolve({
      task: "image",
      workspaceId: W,
    })

    expect(resolved?.choice).toEqual({
      integrationId: "openai",
      model: POST_AI_IMAGE_MODELS.openai,
    })
  })

  test("voice defaults to OpenAI's text-to-speech default; without OpenAI it is null", async () => {
    expect(
      await postAiChoiceService.resolve({ task: "voice", workspaceId: W }),
    ).toBeNull()

    mocks.openai.mockResolvedValue({ model: "o-mini" })

    expect(
      (await postAiChoiceService.resolve({ task: "voice", workspaceId: W }))
        ?.choice,
    ).toEqual({
      integrationId: "openai",
      model: "gpt-4o-mini-tts",
      voice: "alloy",
    })
  })

  test("nothing can do the task: null (video has no integration yet)", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    expect(
      await postAiChoiceService.resolve({ task: "video", workspaceId: W }),
    ).toBeNull()
    expect(
      await postAiChoiceService.resolve({ task: "write", workspaceId: "w2" }),
    ).not.toBeNull()
  })

  test("an override that is not connected is 404, as when it is saved", async () => {
    await expect(
      postAiChoiceService.resolve({
        override: { integrationId: "claude", model: "m" },
        task: "write",
        workspaceId: W,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("an override that cannot do the task is 422; another workspace's integration is 404", async () => {
    mocks.claude.mockResolvedValue({ model: "sonnet" })
    await expect(
      postAiChoiceService.resolve({
        override: { integrationId: "claude", model: "m" },
        task: "image",
        workspaceId: W,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    await expect(
      postAiChoiceService.resolve({
        override: { integrationId: "123", model: "m" },
        task: "write",
        workspaceId: W,
      }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
  })
})

describe("inUse and choices", () => {
  test("choices names the AI each task uses and lists what it can change to", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })
    mocks.savedChoices.mockResolvedValue({
      voice: { integrationId: "openai", model: "tts-b", voice: "nova" },
    })

    const choices = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })

    expect(choices.write).toMatchObject({
      current: { label: "OpenAI", model: "o-mini", modelLabel: "O-MINI" },
      source: "default",
    })
    expect(choices.voice).toMatchObject({
      current: { model: "tts-b", voice: "nova" },
      source: "saved",
    })
    expect(choices.video).toMatchObject({
      current: null,
      options: [],
      source: null,
    })
  })

  test("a replaced choice is returned with its provider's name", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })
    mocks.savedChoices.mockResolvedValue({
      write: { integrationId: "claude", model: "sonnet" },
    })

    const { write } = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })

    expect(write.replaced).toMatchObject({ label: "Claude", model: "sonnet" })
    expect(write.current?.label).toBe("OpenAI")
  })
})

describe("update", () => {
  const save = (
    task: "image" | "voice" | "write",
    choice: { integrationId: string; model: string; voice?: string },
    onlyIfUnset?: boolean,
  ) =>
    postAiChoiceService.update({
      catalog,
      choice,
      onlyIfUnset,
      task,
      workspaceId: W,
    })

  beforeEach(() => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })
    mocks.gemini.mockResolvedValue({ model: "g-fast" })
  })

  test("saves one task's choice for the workspace", async () => {
    await save("write", { integrationId: "gemini", model: "g-pro" })

    expect(mocks.saveChoice).toHaveBeenCalledWith({
      choice: { integrationId: "gemini", model: "g-pro" },
      onlyIfUnset: undefined,
      task: "write",
      workspaceId: W,
    })
  })

  test("an integration of another workspace is 404, and one that is not connected is 404", async () => {
    mocks.compatible.mockResolvedValue([
      { defaultModel: "m", enabled: true, id: "999", name: "Theirs" },
    ])

    await expect(
      save("write", { integrationId: "123", model: "m" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    await expect(
      save("write", { integrationId: "claude", model: "sonnet" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(mocks.saveChoice).not.toHaveBeenCalled()
  })

  test("a model that does not belong to the provider is 422", async () => {
    await expect(
      save("write", { integrationId: "openai", model: "g-pro" }),
    ).rejects.toMatchObject({ field: "model", httpStatusCode: 422 })
    await expect(
      save("image", { integrationId: "openai", model: "o-mini" }),
    ).rejects.toMatchObject({ field: "model", httpStatusCode: 422 })
    expect(mocks.saveChoice).not.toHaveBeenCalled()
  })

  test("a provider that cannot do the task is 422", async () => {
    mocks.claude.mockResolvedValue({ model: "sonnet" })

    await expect(
      save("image", { integrationId: "claude", model: "sonnet" }),
    ).rejects.toMatchObject({ field: "integrationId", httpStatusCode: 422 })
    await expect(
      save("voice", { integrationId: "gemini", model: "tts-a" }),
    ).rejects.toMatchObject({ field: "integrationId", httpStatusCode: 422 })
  })

  test("a voice outside the list is 422; the voice task keeps the default voice when none is sent", async () => {
    await expect(
      save("voice", {
        integrationId: "openai",
        model: "tts-a",
        voice: "robot",
      }),
    ).rejects.toMatchObject({ field: "voice", httpStatusCode: 422 })

    await save("voice", { integrationId: "openai", model: "tts-a" })

    expect(mocks.saveChoice).toHaveBeenCalledWith(
      expect.objectContaining({
        choice: { integrationId: "openai", model: "tts-a", voice: "alloy" },
      }),
    )
  })

  test("a voice on another task is 422", async () => {
    await expect(
      save("write", {
        integrationId: "openai",
        model: "o-mini",
        voice: "nova",
      }),
    ).rejects.toMatchObject({ field: "voice", httpStatusCode: 422 })
  })

  test("an OpenAI-compatible integration takes the model its owner types", async () => {
    mocks.compatible.mockResolvedValue([
      { defaultModel: "llama", enabled: true, id: "7", name: "Local" },
    ])

    await save("write", { integrationId: "7", model: "llama-70b" })

    expect(mocks.saveChoice).toHaveBeenCalledWith(
      expect.objectContaining({
        choice: { integrationId: "7", model: "llama-70b" },
      }),
    )
  })

  test("onlyIfUnset is handed to the single conditional write, and its answer is returned", async () => {
    mocks.saveChoice.mockResolvedValue(false)

    const written = await save(
      "write",
      { integrationId: "openai", model: "o-mini" },
      true,
    )

    expect(written).toBe(false)
    expect(mocks.saveChoice).toHaveBeenCalledWith(
      expect.objectContaining({ onlyIfUnset: true }),
    )
  })
})

describe("voice with ElevenLabs", () => {
  const voices = [
    { languages: ["en"], name: "Sam", voiceId: "en-voice" },
    { languages: ["en", "vi"], name: "Linh", voiceId: "vi-voice" },
  ]
  const save = (choice: {
    integrationId: string
    model: string
    voice?: string
  }) =>
    postAiChoiceService.update({
      catalog,
      choice,
      task: "voice",
      workspaceId: W,
    })

  beforeEach(() => {
    mocks.elevenlabs.mockResolvedValue({ model: "eleven_v3" })
    mocks.elevenlabsVoices.mockResolvedValue(voices)
  })

  test("offers ElevenLabs next to OpenAI, with the model of its settings card and no voice list (those come from the account)", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    const { voice } = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })

    expect(voice.options.map((group) => group.integrationId)).toEqual([
      "openai",
      "elevenlabs",
    ])
    expect(voice.options[1]).toMatchObject({
      models: [{ value: "eleven_v3" }],
    })
    expect(voice.options[1]?.voices).toBeUndefined()
  })

  test("with nothing saved OpenAI is the default, so ElevenLabs credits are never spent unasked", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    const resolved = await postAiChoiceService.resolve({
      task: "voice",
      workspaceId: W,
    })

    expect(resolved?.choice.integrationId).toBe("openai")
  })

  test("with only ElevenLabs connected the default is its model and the first voice of the account", async () => {
    const resolved = await postAiChoiceService.resolve({
      task: "voice",
      workspaceId: W,
    })

    expect(resolved?.choice).toEqual({
      integrationId: "elevenlabs",
      model: "eleven_v3",
      voice: "en-voice",
    })
  })

  test("a saved ElevenLabs choice follows the model of its settings card", async () => {
    mocks.savedChoices.mockResolvedValue({
      voice: {
        integrationId: "elevenlabs",
        model: "eleven_flash_v2_5",
        voice: "vi-voice",
      },
    })

    const resolved = await postAiChoiceService.resolve({
      task: "voice",
      workspaceId: W,
    })

    expect(resolved).toMatchObject({
      choice: { model: "eleven_v3", voice: "vi-voice" },
      source: "saved",
    })
  })

  test("shows the name of the ElevenLabs voice for its id", async () => {
    const { voice } = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })

    expect(voice.current).toMatchObject({
      voice: "en-voice",
      voiceName: "Sam",
    })
  })

  test("saves a voice of the account, and refuses an id that is not in it or none at all", async () => {
    await save({
      integrationId: "elevenlabs",
      model: "eleven_v3",
      voice: "en-voice",
    })
    expect(mocks.saveChoice).toHaveBeenCalledWith(
      expect.objectContaining({
        choice: {
          integrationId: "elevenlabs",
          model: "eleven_v3",
          voice: "en-voice",
        },
      }),
    )

    for (const voice of ["not-mine", undefined, "x".repeat(65)]) {
      await expect(
        save({ integrationId: "elevenlabs", model: "eleven_v3", voice }),
      ).rejects.toMatchObject({ field: "voice", httpStatusCode: 422 })
    }
    expect(mocks.saveChoice).toHaveBeenCalledTimes(1)
  })

  test("a model that is not the connected one is 422, and an OpenAI voice name is not an ElevenLabs voice", async () => {
    await expect(
      save({
        integrationId: "elevenlabs",
        model: "eleven_flash_v2_5",
        voice: "vi-voice",
      }),
    ).rejects.toMatchObject({ field: "model", httpStatusCode: 422 })
    await expect(
      save({ integrationId: "elevenlabs", model: "eleven_v3", voice: "alloy" }),
    ).rejects.toMatchObject({ field: "voice" })
  })

  test("an OpenAI voice is still checked against the OpenAI list", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    await expect(
      save({ integrationId: "openai", model: "tts-a", voice: "vi-voice" }),
    ).rejects.toMatchObject({ field: "voice", httpStatusCode: 422 })
    await save({ integrationId: "openai", model: "tts-a", voice: "nova" })
    expect(mocks.saveChoice).toHaveBeenCalledTimes(1)
  })

  test("ElevenLabs that is not connected is 404", async () => {
    mocks.elevenlabs.mockResolvedValue(undefined)

    await expect(
      save({
        integrationId: "elevenlabs",
        model: "eleven_v3",
        voice: "vi-voice",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})
