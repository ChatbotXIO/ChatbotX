import {
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_MODEL_IDS,
} from "@chatbotx.io/utils/elevenlabs"
import {
  AI_VIDEO_DEFAULT_RESOLUTION,
  AI_VIDEO_DEFAULT_WATERMARK,
  SEEDANCE_DEFAULT_MODELS,
  seedanceModelsOf,
} from "@chatbotx.io/utils/video-models"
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
  seedance: vi.fn(),
  platform: vi.fn(),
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
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiSettingsRepository: {
    findChoices: mocks.savedChoices,
    saveChoice: mocks.saveChoice,
  },
}))

const {
  assertVoiceName,
  POST_AI_IMAGE_MODELS,
  postAiChoiceService,
  resolvePostAiSearchModel,
} = await import("../src/social-post-ai/ai-choice.service")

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
  mocks.seedance.mockResolvedValue(undefined)
  mocks.elevenlabsVoices.mockResolvedValue([])
  mocks.platform.mockResolvedValue({ enabled: false, available: false })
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

  test.each([
    ["byteplus", { id: "s1" }],
    ["evolink", { auth: { vendor: "evolink" }, id: "s1" }],
  ] as const)("Seedance connected with a %s key: the video task offers that vendor's models only", async (vendor, row) => {
    mocks.seedance.mockResolvedValue(row)

    const { video } = await optionsOf()

    expect(video).toHaveLength(1)
    expect(video[0]).toMatchObject({ integrationId: "seedance" })
    expect(video[0]?.models.map((model) => model.value)).toEqual(
      seedanceModelsOf(vendor),
    )
  })

  test("a video model saved for the other vendor's key gives this key's default, and says it was replaced", async () => {
    mocks.seedance.mockResolvedValue({
      auth: { vendor: "evolink" },
      id: "s1",
    })
    const saved = {
      integrationId: "seedance",
      model: SEEDANCE_DEFAULT_MODELS.byteplus,
    }
    mocks.savedChoices.mockResolvedValue({ video: saved })

    expect(
      await postAiChoiceService.resolve({ task: "video", workspaceId: W }),
    ).toMatchObject({
      choice: { model: SEEDANCE_DEFAULT_MODELS.evolink },
      replaced: saved,
      source: "default",
    })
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
  test("a Platform image choice does not load credits for writing or web search", async () => {
    mocks.openai.mockResolvedValue({ model: "own" })
    mocks.savedChoices.mockResolvedValue({
      image: { integrationId: "aiPlatform", model: "@default" },
    })

    await postAiChoiceService.resolve({ task: "write", workspaceId: W })
    await postAiChoiceService.resolveSearch(W)
    expect(mocks.platform).not.toHaveBeenCalled()
  })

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

  test("nothing can do the task: null (no Seedance for video)", async () => {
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

describe("video", () => {
  const save = (choice: {
    integrationId?: string
    model: string
    resolution?: string
    watermark?: boolean
  }) =>
    postAiChoiceService.update({
      catalog,
      choice: { integrationId: "seedance", ...choice },
      task: "video",
      workspaceId: W,
    })

  beforeEach(() => {
    mocks.seedance.mockResolvedValue({ id: "s1" })
  })

  test("a connected Seedance makes the video task available, with the default choice", async () => {
    const resolved = await postAiChoiceService.resolve({
      task: "video",
      workspaceId: W,
    })

    expect(resolved).toEqual({
      choice: {
        integrationId: "seedance",
        model: SEEDANCE_DEFAULT_MODELS.byteplus,
        resolution: AI_VIDEO_DEFAULT_RESOLUTION,
        watermark: AI_VIDEO_DEFAULT_WATERMARK,
      },
      source: "default",
    })
    const { video } = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })
    expect(video.current).toMatchObject({
      integrationId: "seedance",
      label: "Seedance",
      resolution: AI_VIDEO_DEFAULT_RESOLUTION,
      watermark: AI_VIDEO_DEFAULT_WATERMARK,
    })
  })

  test("a saved video choice is the one used", async () => {
    mocks.savedChoices.mockResolvedValue({
      video: {
        integrationId: "seedance",
        model: "dreamina-seedance-2-5-260628",
        resolution: "1080p",
        watermark: true,
      },
    })

    const resolved = await postAiChoiceService.resolve({
      task: "video",
      workspaceId: W,
    })

    expect(resolved).toMatchObject({
      choice: { resolution: "1080p", watermark: true },
      source: "saved",
    })
  })

  test("saves the model, resolution and watermark; the BytePlus defaults fill what is missing", async () => {
    await save({
      model: "dreamina-seedance-2-5-260628",
      resolution: "1080p",
      watermark: true,
    })
    await save({ model: SEEDANCE_DEFAULT_MODELS.byteplus })

    expect(mocks.saveChoice.mock.calls[0]?.[0].choice).toEqual({
      integrationId: "seedance",
      model: "dreamina-seedance-2-5-260628",
      resolution: "1080p",
      watermark: true,
    })
    expect(mocks.saveChoice.mock.calls[1]?.[0].choice).toEqual({
      integrationId: "seedance",
      model: SEEDANCE_DEFAULT_MODELS.byteplus,
      resolution: AI_VIDEO_DEFAULT_RESOLUTION,
      watermark: AI_VIDEO_DEFAULT_WATERMARK,
    })
  })

  test("a resolution the model lacks is 422, also when only the model changes", async () => {
    await expect(
      save({
        model: "dreamina-seedance-2-5-flash-261115",
        resolution: "1080p",
      }),
    ).rejects.toMatchObject({ field: "resolution", httpStatusCode: 422 })
    await expect(
      save({ model: SEEDANCE_DEFAULT_MODELS.byteplus, resolution: "bogus" }),
    ).rejects.toMatchObject({ field: "resolution", httpStatusCode: 422 })
    expect(mocks.saveChoice).not.toHaveBeenCalled()
  })

  test("an unknown video model is 422", async () => {
    await expect(save({ model: "nope" })).rejects.toMatchObject({
      field: "model",
      httpStatusCode: 422,
    })
  })

  test("resolution and watermark belong to the video task only", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    for (const extra of [{ resolution: "720p" }, { watermark: false }]) {
      await expect(
        postAiChoiceService.update({
          catalog,
          choice: { integrationId: "openai", model: "o-mini", ...extra },
          task: "write",
          workspaceId: W,
        }),
      ).rejects.toMatchObject({ field: "resolution", httpStatusCode: 422 })
    }
    expect(mocks.saveChoice).not.toHaveBeenCalled()
  })

  test("Seedance that is not connected is 404", async () => {
    mocks.seedance.mockResolvedValue(undefined)

    await expect(
      save({ model: SEEDANCE_DEFAULT_MODELS.byteplus }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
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
    mocks.elevenlabs.mockResolvedValue({ id: "e1" })
    mocks.elevenlabsVoices.mockResolvedValue(voices)
  })

  test("offers ElevenLabs next to OpenAI, with its speech models and no voice list (those come from the account)", async () => {
    mocks.openai.mockResolvedValue({ model: "o-mini" })

    const { voice } = await postAiChoiceService.choices({
      catalog,
      workspaceId: W,
    })

    expect(voice.options.map((group) => group.integrationId)).toEqual([
      "openai",
      "elevenlabs",
    ])
    expect(voice.options[1]?.models.map((model) => model.value)).toEqual(
      ELEVENLABS_MODEL_IDS,
    )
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

  test("with only ElevenLabs connected the default is its default model and the first voice of the account", async () => {
    const resolved = await postAiChoiceService.resolve({
      task: "voice",
      workspaceId: W,
    })

    expect(resolved?.choice).toEqual({
      integrationId: "elevenlabs",
      model: ELEVENLABS_DEFAULT_MODEL,
      voice: "en-voice",
    })
  })

  test("a saved ElevenLabs choice keeps its own model", async () => {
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
      choice: { model: "eleven_flash_v2_5", voice: "vi-voice" },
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

  test("a model ElevenLabs does not offer is 422, and an OpenAI voice name is not an ElevenLabs voice", async () => {
    await expect(
      save({
        integrationId: "elevenlabs",
        model: "eleven_multilingual_v2",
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

describe("the AI that searches the web", () => {
  const savedWriter = (integrationId: string) =>
    mocks.savedChoices.mockResolvedValue({
      write: { integrationId, model: "writer" },
    })

  test("is the writing AI when it can search", async () => {
    mocks.gemini.mockResolvedValue({ model: "gemini-m" })
    mocks.claude.mockResolvedValue({ model: "claude-m" })
    savedWriter("claude")

    expect(await resolvePostAiSearchModel({ workspaceId: W })).toEqual({
      model: "writer",
      provider: "claude",
    })
  })

  test("is another connected AI when the writing one cannot search; writing keeps its AI", async () => {
    mocks.deepseek.mockResolvedValue({ model: "deepseek-m" })
    mocks.openai.mockResolvedValue({ model: "gpt-m" })
    savedWriter("deepseek")

    expect(await resolvePostAiSearchModel({ workspaceId: W })).toEqual({
      model: "gpt-m",
      provider: "openai",
    })
    const inUse = await postAiChoiceService.inUse(W)
    expect(inUse.write?.choice.integrationId).toBe("deepseek")
    expect(inUse.search?.integrationId).toBe("openai")
  })

  test("is none when nothing connected can search", async () => {
    mocks.deepseek.mockResolvedValue({ model: "deepseek-m" })
    savedWriter("deepseek")

    expect((await postAiChoiceService.inUse(W)).search).toBeNull()
  })

  test("is the one the call names, whatever else is connected", async () => {
    mocks.deepseek.mockResolvedValue({ model: "deepseek-m" })
    mocks.openai.mockResolvedValue({ model: "gpt-m" })

    expect(
      await resolvePostAiSearchModel({
        integrationId: "deepseek",
        model: "deepseek-m",
        workspaceId: W,
      }),
    ).toEqual({ model: "deepseek-m", provider: "deepseek" })
  })
})

test("Platform lists only usable tasks and tracks the real speech model on a stable alias", async () => {
  mocks.platform.mockResolvedValue({
    enabled: true,
    available: true,
    provider: "openai",
    defaultModels: { textToSpeech: "voice-vn", imageGenerate: "art" },
    models: [
      {
        model: "voice-vn",
        providerModel: "tts-1",
        capabilities: ["textToSpeech"],
        creditPrice: { type: "perCall", perCall: 4 },
      },
      {
        model: "art",
        capabilities: ["imageGenerate"],
        creditPrice: { type: "perCall", perCall: 10 },
      },
    ],
  })
  const choices = await postAiChoiceService.choices({ workspaceId: W, catalog })
  expect(choices.voice.current).toBeNull()
  expect(choices.voice.options[0]?.models[0]).toMatchObject({
    value: "@default",
    creditsPerCall: 4,
  })
  expect(choices.voice.options[0]?.models[0]?.voices).not.toContain("marin")
  expect(choices.image.options[0]?.integrationId).toBe("aiPlatform")
  expect(choices.write.options).toHaveLength(0)
  await expect(
    postAiChoiceService.update({
      workspaceId: W,
      catalog,
      task: "voice",
      choice: {
        integrationId: "aiPlatform",
        model: "voice-vn",
        voice: "marin",
      },
    }),
  ).rejects.toMatchObject({ field: "voice" })
  mocks.savedChoices.mockResolvedValue({
    image: { integrationId: "aiPlatform", model: "@default" },
    voice: { integrationId: "aiPlatform", model: "voice-vn", voice: "alloy" },
  })
  const { image, voice } = await postAiChoiceService.inUse(W)
  expect(image?.platformModel?.model).toBe("art")
  if (!voice) {
    throw new Error("Expected the saved Platform voice")
  }
  mocks.platform.mockClear()
  await expect(
    assertVoiceName({ workspaceId: W, resolved: voice, voiceName: "marin" }),
  ).rejects.toMatchObject({ field: "voiceName" })
  expect(mocks.platform).not.toHaveBeenCalled()
})
