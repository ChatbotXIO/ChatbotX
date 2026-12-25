import { stepTypes } from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import { performActionMenus } from "@/features/flows/react-flow/nodes/perform-action/menu"

const t = ((key: string) => key) as Parameters<typeof performActionMenus>[0]

const aiPlatformSteps = (capabilities: string[], provider = "openai") =>
  performActionMenus(t, null, {
    provider,
    capabilities: capabilities as never,
  })
    .find((menu) => menu.label === "aiProviders.aiPlatform")
    ?.children?.map((item) => ({ stepType: item.stepType, props: item.props }))

describe("AI Platform step menu", () => {
  test("OpenAI with every capability lists the image and speech steps with the default model", () => {
    const steps = aiPlatformSteps([
      "chat",
      "imageInput",
      "fileInput",
      "imageGenerate",
      "imageEdit",
      "speechToText",
      "textToSpeech",
    ])

    for (const stepType of [
      stepTypes.enum.aiGenerateImage,
      stepTypes.enum.aiEditImage,
      stepTypes.enum.aiSpeechToText,
      stepTypes.enum.aiTextToSpeech,
    ]) {
      expect(steps).toContainEqual({
        stepType,
        props: { provider: "aiPlatform", model: "" },
      })
    }
  })

  test("Claude (chat and reading only) hides the image and speech steps", () => {
    const stepTypesListed = aiPlatformSteps(
      ["chat", "imageInput", "fileInput"],
      "claude",
    )?.map((step) => step.stepType)

    expect(stepTypesListed).toContain(stepTypes.enum.aiGenerateText)
    expect(stepTypesListed).toContain(stepTypes.enum.aiAnalyzeImage)
    expect(stepTypesListed).not.toContain(stepTypes.enum.aiGenerateImage)
    expect(stepTypesListed).not.toContain(stepTypes.enum.aiEditImage)
    expect(stepTypesListed).not.toContain(stepTypes.enum.aiSpeechToText)
    expect(stepTypesListed).not.toContain(stepTypes.enum.aiTextToSpeech)
  })

  test("DeepSeek (chat only) hides Analyze Image too", () => {
    const stepTypesListed = aiPlatformSteps(["chat"], "deepseek")?.map(
      (step) => step.stepType,
    )

    expect(stepTypesListed).not.toContain(stepTypes.enum.aiAnalyzeImage)
    expect(stepTypesListed).toContain(stepTypes.enum.aiExtractData)
  })

  test("Gemini with a speech capability still hides the OpenAI-only TTS step", () => {
    expect(
      aiPlatformSteps(["chat", "textToSpeech"], "gemini")?.map(
        (item) => item.stepType,
      ),
    ).not.toContain(stepTypes.enum.aiTextToSpeech)
  })

  test("no AI Platform group when it is off", () => {
    expect(
      performActionMenus(t, null, null).some(
        (menu) => menu.label === "aiProviders.aiPlatform",
      ),
    ).toBe(false)
  })
})
