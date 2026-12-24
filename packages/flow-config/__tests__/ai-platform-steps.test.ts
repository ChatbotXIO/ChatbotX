import { describe, expect, test } from "vitest"
import {
  AIAnalyzeImageDefaultFn,
  aiAnalyzeImageSchema,
} from "../src/steps/ai-analyze-image"
import {
  aiDeleteMessageHistoryDefaultFn,
  aiDeleteMessageHistorySchema,
} from "../src/steps/ai-delete-message-history"
import {
  aiExtractDataDefaultFn,
  aiExtractDataSchema,
} from "../src/steps/ai-extract-data"
import {
  aiGenerateTextDefaultFn,
  aiGenerateTextSchema,
} from "../src/steps/ai-generate-text"
import {
  aiGenerateTextAgentDefaultFn,
  aiGenerateTextAgentSchema,
} from "../src/steps/ai-generate-text-agent"

describe("AI Platform flow steps", () => {
  test("Generate Text: provider aiPlatform with an empty model (= default) parses", () => {
    const step = aiGenerateTextDefaultFn({
      provider: "aiPlatform",
      outputFieldId: "field-1",
      text: "Summarize this",
    })

    expect(step.model).toBe("")
    expect(aiGenerateTextSchema.safeParse(step).success).toBe(true)
  })

  test("Generate Text: a BYOK provider still requires a model", () => {
    const step = aiGenerateTextDefaultFn({
      provider: "openai",
      model: "",
      outputFieldId: "field-1",
      text: "Summarize this",
    })

    expect(aiGenerateTextSchema.safeParse(step).success).toBe(false)
  })

  test("Text Agent: aiPlatform with or without a model parses", () => {
    const step = aiGenerateTextAgentDefaultFn({
      provider: "aiPlatform",
      aiAgentId: "1",
      message: "Hi",
      outputFieldId: "field-1",
    })

    expect(step.model).toBe("")
    expect(aiGenerateTextAgentSchema.safeParse(step).success).toBe(true)
    expect(
      aiGenerateTextAgentSchema.safeParse({ ...step, model: undefined })
        .success,
    ).toBe(true)
    expect(aiGenerateTextAgentSchema.parse(step).provider).toBe("aiPlatform")
  })

  test("Extract Data: aiPlatform with an empty model parses for every input type", () => {
    for (const inputType of ["text", "image", "file"] as const) {
      const step = aiExtractDataDefaultFn({
        provider: "aiPlatform",
        inputType,
        inputFieldId: "field-1",
      })

      expect(step.model).toBe("")
      expect(aiExtractDataSchema.safeParse(step).success).toBe(true)
    }
  })

  test("Analyze Image: aiPlatform with an empty model parses", () => {
    const step = AIAnalyzeImageDefaultFn({
      provider: "aiPlatform",
      prompt: "Describe",
      inputFieldId: "field-1",
      outputFieldId: "field-2",
    })

    expect(step.model).toBe("")
    expect(aiAnalyzeImageSchema.safeParse(step).success).toBe(true)
  })

  test("Delete History: aiPlatform is kept, not caught back to openai", () => {
    const step = aiDeleteMessageHistoryDefaultFn({ provider: "aiPlatform" })

    expect(aiDeleteMessageHistorySchema.parse(step).provider).toBe("aiPlatform")
  })
})
