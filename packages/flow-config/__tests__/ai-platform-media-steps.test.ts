import { describe, expect, test } from "vitest"
import {
  aiEditImageDefaultFn,
  aiEditImageSchema,
} from "../src/steps/ai-edit-image"
import {
  aiGenerateImageDefaultFn,
  aiGenerateImageSchema,
} from "../src/steps/ai-generate-image"
import {
  AISpeechToTextDefaultFn,
  aiSpeechToTextSchema,
} from "../src/steps/ai-speech-to-text"
import {
  AITextToSpeechDefaultFn,
  aiTextToSpeechSchema,
} from "../src/steps/ai-text-to-speech"

describe("AI Platform image and speech steps", () => {
  test("Generate Image: aiPlatform defaults to the default model and auto size", () => {
    const step = aiGenerateImageDefaultFn({
      provider: "aiPlatform",
      prompt: "A cat",
      outputFieldId: "field-1",
    })

    expect(step.model).toBe("")
    expect(step.size).toBe("auto")
    expect(aiGenerateImageSchema.safeParse(step).success).toBe(true)
  })

  test("Generate Image: aiPlatform takes only provider-neutral sizes", () => {
    const step = aiGenerateImageDefaultFn({
      provider: "aiPlatform",
      prompt: "A cat",
      outputFieldId: "field-1",
    })

    for (const size of ["1:1", "3:2", "2:3"]) {
      expect(aiGenerateImageSchema.safeParse({ ...step, size }).success).toBe(
        true,
      )
    }
    expect(
      aiGenerateImageSchema.safeParse({ ...step, size: "1024x1024" }).success,
    ).toBe(false)
    expect(
      aiGenerateImageSchema.safeParse({ ...step, size: "16:9" }).success,
    ).toBe(false)
  })

  test("Generate Image: a BYOK provider still requires a model and keeps its sizes", () => {
    const step = aiGenerateImageDefaultFn({
      provider: "openai",
      prompt: "A cat",
      outputFieldId: "field-1",
      size: "1024x1536",
    })

    expect(aiGenerateImageSchema.safeParse(step).success).toBe(true)
    expect(
      aiGenerateImageSchema.safeParse({ ...step, model: "" }).success,
    ).toBe(false)
  })

  test("Edit Image: aiPlatform parses with the default model, auto size", () => {
    const step = aiEditImageDefaultFn({
      provider: "aiPlatform",
      prompt: "Make it blue",
      inputFieldId: "field-in",
      outputFieldId: "field-1",
    })

    expect(step).toMatchObject({ model: "", size: "auto", quality: "low" })
    expect(aiEditImageSchema.safeParse(step).success).toBe(true)
    expect(aiEditImageSchema.safeParse({ ...step, size: "4:3" }).success).toBe(
      false,
    )
    expect(
      aiEditImageSchema.safeParse({ ...step, provider: "gemini" }).success,
    ).toBe(false)
  })

  test("Speech to Text: aiPlatform parses with the default model and no Muse fields", () => {
    const step = AISpeechToTextDefaultFn({
      provider: "aiPlatform",
      inputFieldId: "audio",
      outputFieldId: "text",
    })

    expect(step).toMatchObject({ provider: "aiPlatform", model: "" })
    expect(aiSpeechToTextSchema.safeParse(step).success).toBe(true)
    expect(
      aiSpeechToTextSchema.safeParse({ ...step, keywords: ["ChatbotX"] })
        .success,
    ).toBe(false)
  })

  test("Text to Speech: aiPlatform may leave the model empty, OpenAI may not", () => {
    const step = AITextToSpeechDefaultFn({
      provider: "aiPlatform",
      model: "",
      message: "Hello",
      outputFieldId: "audio",
    })

    expect(aiTextToSpeechSchema.safeParse(step).success).toBe(true)
    expect(
      aiTextToSpeechSchema.safeParse({ ...step, model: "voice-vn" }).success,
    ).toBe(true)
    expect(
      aiTextToSpeechSchema.safeParse({
        ...step,
        model: "voice-vn",
        provider: "openai",
      }).success,
    ).toBe(false)
    expect(
      aiTextToSpeechSchema.safeParse({ ...step, model: "bad id" }).success,
    ).toBe(false)
    expect(
      aiTextToSpeechSchema.safeParse({ ...step, provider: "openai" }).success,
    ).toBe(false)
    expect(
      aiTextToSpeechSchema.safeParse({
        ...step,
        provider: "openai",
        model: "tts-1",
      }).success,
    ).toBe(true)
  })
})
