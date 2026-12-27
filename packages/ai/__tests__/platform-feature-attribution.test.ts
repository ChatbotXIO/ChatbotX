import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { grantFor, resolvePlatformGrant } from "./fixtures/platform-runtime"

const { aiPlatformChargeService } = await import(
  "@chatbotx.io/business/ai-platform/runtime"
)
const { createPlatformLanguageModel } = await import(
  "../src/server/platform/language-model"
)
const { createPlatformImageModel } = await import(
  "../src/server/platform/image"
)
const { createPlatformEmbeddingModel } = await import(
  "../src/server/platform/embedding"
)
const { createPlatformSpeechModel, createPlatformTranscriptionModel } =
  await import("../src/server/platform/speech")

const grant = grantFor(
  {
    openai: {
      chat: ["gpt-mini"],
      imageInput: ["gpt-mini"],
      fileInput: ["gpt-mini"],
      imageGenerate: ["gpt-image-2"],
      imageEdit: ["gpt-image-2"],
      embedding: ["text-embedding-ada-002"],
      speechToText: ["whisper-1"],
      textToSpeech: ["tts-1"],
    },
    claude: {},
    gemini: {},
    deepseek: {},
  },
  { type: "perCall", microUsdPerCall: 1000 },
)("openai", [
  "gpt-mini",
  "gpt-image-2",
  "text-embedding-ada-002",
  "whisper-1",
  "tts-1",
])

beforeEach(() => {
  resolvePlatformGrant.mockResolvedValue({ ok: true, grant })
})
afterEach(() => vi.restoreAllMocks())

const workspaceId = "ws-1"

// Real factories and SDK model construction; no request is sent to a provider.
test.each([
  "chat",
  "embedding",
  "aiGenerateText",
  "aiGenerateTextAgent",
  "aiGenerateImage",
  "aiEditImage",
  "aiAnalyzeImage",
  "aiSpeechToText",
  "aiTextToSpeech",
  "aiExtractData",
] as const)("the %s adapter sends its specific feature to charge admission", async (feature) => {
  const admit = vi.spyOn(aiPlatformChargeService, "forModel")
  switch (feature) {
    case "chat":
      await createPlatformLanguageModel({ workspaceId, capability: "chat" })
      break
    case "embedding":
      await createPlatformEmbeddingModel({ workspaceId })
      break
    case "aiGenerateImage":
    case "aiEditImage":
      await createPlatformImageModel({
        workspaceId,
        step: { stepType: feature },
      })
      break
    case "aiSpeechToText":
      await createPlatformTranscriptionModel({ workspaceId })
      break
    case "aiTextToSpeech":
      await createPlatformSpeechModel({ workspaceId })
      break
    case "aiExtractData":
      for (const inputType of ["text", "image", "file"] as const) {
        await createPlatformLanguageModel({
          workspaceId,
          step: { stepType: feature, inputType },
        })
      }
      break
    default:
      await createPlatformLanguageModel({
        workspaceId,
        step: { stepType: feature },
      })
  }
  expect(admit).toHaveBeenCalledTimes(feature === "aiExtractData" ? 3 : 1)
  for (const args of admit.mock.calls) {
    expect(args).toEqual([
      grant,
      expect.any(String),
      expect.any(String),
      feature,
    ])
  }
})

test("an explicit product feature is retained instead of the chat capability", async () => {
  const admit = vi.spyOn(aiPlatformChargeService, "forModel")
  await createPlatformLanguageModel({
    workspaceId,
    capability: "chat",
    feature: "feedPostWriter",
  })
  expect(admit).toHaveBeenCalledWith(
    grant,
    "gpt-mini",
    "gpt-mini",
    "feedPostWriter",
  )
})
