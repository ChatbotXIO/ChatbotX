import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  createElevenLabs: vi.fn(),
  elevenlabsRow: vi.fn(),
  getAIModel: vi.fn(),
  openaiConfig: vi.fn(),
  speech: vi.fn(),
}))

vi.mock("@ai-sdk/elevenlabs", () => ({
  createElevenLabs: state.createElevenLabs,
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationElevenLabsService: { findByWorkspaceId: state.elevenlabsRow },
}))
vi.mock("../src/server/cache", () => ({
  getCachedAIIntegration: state.openaiConfig,
}))
vi.mock("../src/server/factory", () => ({ getAIModel: state.getAIModel }))

const { speechProviders } = await import("../src/server/speech")

beforeEach(() => {
  vi.resetAllMocks()
  state.createElevenLabs.mockReturnValue({ speech: state.speech })
  state.speech.mockReturnValue({ modelId: "built" })
})

describe("speechProviders.elevenlabs", () => {
  test("reads with the model the job saved, even after the settings card changed", async () => {
    state.elevenlabsRow.mockResolvedValue({
      auth: { authType: "secretText", secretText: "xi-key" },
      model: "eleven_v3",
    })

    await speechProviders.elevenlabs?.({
      model: "eleven_flash_v2_5",
      workspaceId: "w1",
    })

    expect(state.speech).toHaveBeenCalledWith("eleven_flash_v2_5")
  })

  test("falls back to the model of its settings when the saved one is unknown", async () => {
    state.elevenlabsRow.mockResolvedValue({
      auth: { authType: "secretText", secretText: "xi-key" },
      model: "eleven_v3",
    })

    const model = await speechProviders.elevenlabs?.({
      model: "ignored",
      workspaceId: "w1",
    })

    expect(state.createElevenLabs).toHaveBeenCalledWith({ apiKey: "xi-key" })
    expect(state.speech).toHaveBeenCalledWith("eleven_v3")
    expect(model).toEqual({ modelId: "built" })
  })

  test("is null without an account or with an unreadable key", async () => {
    state.elevenlabsRow.mockResolvedValue(undefined)
    expect(
      await speechProviders.elevenlabs?.({ model: "m", workspaceId: "w1" }),
    ).toBeNull()

    state.elevenlabsRow.mockResolvedValue({ auth: {}, model: "eleven_v3" })
    expect(
      await speechProviders.elevenlabs?.({ model: "m", workspaceId: "w1" }),
    ).toBeNull()
    expect(state.createElevenLabs).not.toHaveBeenCalled()
  })
})

describe("speechProviders.openai", () => {
  test("uses the speech model of the choice, and is null without an account", async () => {
    state.openaiConfig.mockResolvedValue({ id: "cfg" })
    state.getAIModel.mockReturnValue({ speech: state.speech })

    expect(
      await speechProviders.openai?.({ model: "tts-1-hd", workspaceId: "w1" }),
    ).toEqual({ modelId: "built" })
    expect(state.speech).toHaveBeenCalledWith("tts-1-hd")

    state.openaiConfig.mockResolvedValue(undefined)
    expect(
      await speechProviders.openai?.({ model: "tts-1", workspaceId: "w1" }),
    ).toBeNull()
  })

  test("is null when the provider has no speech model", async () => {
    state.openaiConfig.mockResolvedValue({ id: "cfg" })
    state.getAIModel.mockReturnValue({})

    expect(
      await speechProviders.openai?.({ model: "tts-1", workspaceId: "w1" }),
    ).toBeNull()
  })
})
