import { describe, expect, test } from "vitest"
import {
  capabilitiesOf,
  capabilityOfStep,
  defaultModelFor,
  defaultModelsFor,
  isCatalogModel,
  modelsOf,
} from "../src/ai-platform/catalog"
import type { PlatformAiCatalog } from "../src/ai-platform/types"

// A small stand-in for `platformAiCatalog` (packages/ai), same shape.
const catalog: PlatformAiCatalog = {
  openai: {
    chat: ["gpt-mini", "gpt-big"],
    imageInput: ["gpt-big"],
    fileInput: ["gpt-big"],
    imageGenerate: ["gpt-image"],
    embedding: ["ada"],
  },
  gemini: {
    chat: ["flash", "pro"],
    imageInput: ["pro"],
    embedding: ["gemini-embedding"],
  },
  claude: { chat: ["sonnet", "haiku"], imageInput: ["sonnet"] },
  deepseek: { chat: ["ds-flash"] },
}

describe("capabilitiesOf", () => {
  test("lists every capability of a model, none when not in the catalog", () => {
    expect(capabilitiesOf(catalog, "openai", "gpt-big")).toEqual([
      "chat",
      "imageInput",
      "fileInput",
    ])
    expect(capabilitiesOf(catalog, "openai", "ada")).toEqual(["embedding"])
    expect(capabilitiesOf(catalog, "openai", "sonnet")).toEqual([])
    expect(isCatalogModel(catalog, "claude", "sonnet")).toBe(true)
    expect(isCatalogModel(catalog, "deepseek", "gpt-mini")).toBe(false)
  })

  test("modelsOf lists each model once, in catalog order", () => {
    expect(modelsOf(catalog, "openai")).toEqual([
      "gpt-mini",
      "gpt-big",
      "gpt-image",
      "ada",
    ])
  })
})

describe("defaultModelFor", () => {
  test("is the first enabled model in catalog order, not in enabled order", () => {
    expect(
      defaultModelFor({
        catalog,
        provider: "openai",
        capability: "chat",
        enabledModels: ["gpt-big", "gpt-mini"],
      }),
    ).toBe("gpt-mini")
    expect(
      defaultModelFor({
        catalog,
        provider: "openai",
        capability: "chat",
        enabledModels: ["gpt-big"],
      }),
    ).toBe("gpt-big")
  })

  test("the admin's choice wins while it is enabled and offers the capability", () => {
    const props = {
      catalog,
      provider: "openai",
      capability: "chat",
      enabledModels: ["gpt-mini", "gpt-big"],
    } as const
    expect(defaultModelFor({ ...props, preferred: { chat: "gpt-big" } })).toBe(
      "gpt-big",
    )
    // Chosen model switched off, or not a chat model: back to catalog order.
    expect(
      defaultModelFor({
        ...props,
        enabledModels: ["gpt-mini"],
        preferred: { chat: "gpt-big" },
      }),
    ).toBe("gpt-mini")
    expect(defaultModelFor({ ...props, preferred: { chat: "ada" } })).toBe(
      "gpt-mini",
    )
  })

  test("changing the provider changes the default", () => {
    const enabledModels = ["gpt-mini", "flash", "pro"]
    expect(
      defaultModelFor({
        catalog,
        provider: "openai",
        capability: "chat",
        enabledModels,
      }),
    ).toBe("gpt-mini")
    expect(
      defaultModelFor({
        catalog,
        provider: "gemini",
        capability: "chat",
        enabledModels,
      }),
    ).toBe("flash")
  })

  test("Claude and DeepSeek have no embedding; DeepSeek no image or file input", () => {
    for (const capability of ["embedding"] as const) {
      expect(
        defaultModelFor({
          catalog,
          provider: "claude",
          capability,
          enabledModels: ["sonnet"],
        }),
      ).toBeUndefined()
    }
    for (const capability of [
      "embedding",
      "imageInput",
      "fileInput",
    ] as const) {
      expect(
        defaultModelFor({
          catalog,
          provider: "deepseek",
          capability,
          enabledModels: ["ds-flash"],
        }),
      ).toBeUndefined()
    }
  })

  test("defaultModelsFor maps only capabilities with an enabled model", () => {
    expect(
      defaultModelsFor({
        catalog,
        provider: "openai",
        enabledModels: ["gpt-big", "ada"],
      }),
    ).toEqual({
      chat: "gpt-big",
      imageInput: "gpt-big",
      fileInput: "gpt-big",
      embedding: "ada",
    })
  })
})

describe("capabilityOfStep", () => {
  test("aiExtractData depends on its input type", () => {
    expect(
      capabilityOfStep({ stepType: "aiExtractData", inputType: "text" }),
    ).toBe("chat")
    expect(
      capabilityOfStep({ stepType: "aiExtractData", inputType: "image" }),
    ).toBe("imageInput")
    expect(
      capabilityOfStep({ stepType: "aiExtractData", inputType: "file" }),
    ).toBe("fileInput")
  })

  test("other steps map by type", () => {
    expect(capabilityOfStep({ stepType: "aiGenerateText" })).toBe("chat")
    expect(capabilityOfStep({ stepType: "aiGenerateTextAgent" })).toBe("chat")
    expect(capabilityOfStep({ stepType: "aiAnalyzeImage" })).toBe("imageInput")
    expect(capabilityOfStep({ stepType: "aiGenerateImage" })).toBe(
      "imageGenerate",
    )
    expect(capabilityOfStep({ stepType: "aiEditImage" })).toBe("imageEdit")
    expect(capabilityOfStep({ stepType: "aiSpeechToText" })).toBe(
      "speechToText",
    )
    expect(capabilityOfStep({ stepType: "aiTextToSpeech" })).toBe(
      "textToSpeech",
    )
  })
})
