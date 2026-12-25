import { afterEach, describe, expect, test, vi } from "vitest"
import {
  OPENAI_PRICING_SOURCE_URL,
  OPENAI_PRICING_URL,
  parseOpenAiPriceSuggestions,
} from "../src/ai-platform/openai-price-source"
import { aiPlatformPriceSuggestionService } from "../src/ai-platform/price-suggestion-service"
import type { PlatformAiCatalog } from "../src/ai-platform/types"
import { entriesFromCatalog } from "./helpers/ai-platform-entries"

vi.mock("../src/ai-platform/model-service", () => ({
  aiPlatformModelService: {
    listProvider: async ({ provider }: { provider: string }) =>
      entriesFromCatalog(catalog).filter(
        (entry) => entry.provider === provider,
      ),
  },
}))

const catalog: PlatformAiCatalog = {
  openai: {
    chat: ["gpt-fixture", "gpt-tiered", "gpt-unknown"],
    embedding: ["embed-fixture"],
    imageGenerate: ["image-fixture"],
    speechToText: ["whisper-1", "transcribe-fixture", "gpt-transcribe"],
    textToSpeech: ["tts-fixture", "audio-fixture"],
  },
  gemini: {},
  claude: {},
  deepseek: {},
}

// Deliberately synthetic models/rates. The document shape matches the official
// Markdown, including hidden "All models" rows and multiple service tiers.
const document = `# Pricing
<a id="text-tokens"></a>
### Standard pricing data
| Model | Short context input | Short context output | Long context input | Long context output |
| --- | --- | --- | --- | --- |
| gpt-tiered (<272K context length) | $3.00 | $12.00 | $6.00 | $18.00 |
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-fixture | $1.25 | $4.50 | $0.125 |
### Fast pricing data
| Model | Input | Output |
| --- | --- | --- |
| gpt-fixture | $2.50 | $9.00 |
### Batch pricing data
| Model | Input | Output |
| --- | --- | --- |
| gpt-fixture | $0.625 | $2.25 |
<a id="image-tokens"></a>
<a id="image-generation"></a>
Standard
### Grouped Pricing Table data
| Model | Modality | Input | Output |
| --- | --- | --- | --- |
| image-fixture | Image | $7.00 | $25.00 |
| image-fixture | Text | $4.00 | - |
Batch
### Grouped Pricing Table data
| Model | Modality | Input | Output |
| --- | --- | --- | --- |
| image-fixture | Image | $3.50 | $12.50 |
<a id="audio"></a>
<a id="transcription-and-speech"></a>
### Grouped Pricing Table data
| Model | Use case | Audio input | Text input | Text output | Estimated cost |
| --- | --- | --- | --- | --- | --- |
| gpt-transcribe | Transcription | - | - | - | $0.0045 / minute |
| Whisper | Transcription | - | - | - | $0.007 / minute |
| transcribe-fixture | Transcription | $3.00 | $1.50 | $5.00 | $0.004 / minute |
### Grouped Pricing Table data
| Model | Modality | Input | Output | Estimated cost |
| --- | --- | --- | --- | --- |
| tts-fixture | Text | $17.00 / 1M characters | - | - |
| audio-fixture | Audio | - | $13.00 | - |
| audio-fixture | Text | $0.70 | - | - |
<a id="audio-perception"></a>
<a id="specialized-models"></a>
Standard
### Grouped Pricing Table data
| Category | Model | Input | Output |
| --- | --- | --- | --- |
| Embedding | embed-fixture | $0.11 | - |
| Other | gpt-fixture | $999.00 | $999.00 |
Fast
### Grouped Pricing Table data
| Category | Model | Input | Output |
| --- | --- | --- | --- |
| Embedding | embed-fixture | $0.22 | - |
<a id="built-in-tools"></a>
`

const parse = (markdown = document) =>
  parseOpenAiPriceSuggestions(markdown, catalog)
const model = (id: string) => parse().find((entry) => entry.model === id)

afterEach(() => vi.unstubAllGlobals())

describe("OpenAI official pricing", () => {
  test("fetches the official Markdown directly, without a third-party fallback", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(document))
    vi.stubGlobal("fetch", fetcher)
    const result = await aiPlatformPriceSuggestionService.getPrices({
      scope: { kind: "platform" },
      provider: "openai",
    })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0]?.[0]).toMatchObject({
      url: OPENAI_PRICING_SOURCE_URL,
      cache: "no-store",
      redirect: "error",
    })
    expect(result).toMatchObject({
      sourceName: "OpenAI",
      sourceUrl: OPENAI_PRICING_URL,
      providerPricingUrl: OPENAI_PRICING_URL,
    })
  })

  test("uses Standard input/output, not cached input, Fast, Batch or specialized rates", () => {
    expect(model("gpt-fixture")?.pricing).toEqual({
      type: "token",
      inputMicroUsdPer1M: 1_250_000,
      outputMicroUsdPer1M: 4_500_000,
    })
    expect(model("gpt-tiered")).toMatchObject({
      tiered: true,
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 3_000_000,
        outputMicroUsdPer1M: 12_000_000,
      },
    })
    expect(model("embed-fixture")?.pricing).toEqual({
      type: "embedding",
      inputMicroUsdPer1M: 110_000,
    })
  })

  test("uses image input for all image-model input and preserves image output", () => {
    expect(model("image-fixture")).toMatchObject({
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 7_000_000,
        outputMicroUsdPer1M: 25_000_000,
      },
      referenceRates: [
        { kind: "imageInput", microUsd: 7_000_000 },
        { kind: "imageOutput", microUsd: 25_000_000 },
        { kind: "textInput", microUsd: 4_000_000 },
      ],
    })
  })

  test("does not offer token pricing for TTS even if both audio rates are published", () => {
    const prices = parse(
      document.replace(
        "| audio-fixture | Audio | - | $13.00 | - |",
        "| audio-fixture | Audio | $3.00 | $13.00 | - |",
      ),
    )
    expect(
      prices.find((entry) => entry.model === "audio-fixture"),
    ).toMatchObject({
      pricing: null,
      referenceRates: expect.arrayContaining([
        { kind: "audioInput", microUsd: 3_000_000 },
      ]),
    })
  })

  test("maps the published Whisper name and preserves minute/character/audio units", () => {
    expect(model("gpt-transcribe")?.pricing).toEqual({
      type: "perMinute",
      microUsdPerMinute: 4500,
    })
    expect(model("whisper-1")).toMatchObject({
      pricing: null,
      referenceRates: [{ kind: "perMinute", microUsd: 7000 }],
    })
    expect(model("tts-fixture")).toMatchObject({
      pricing: null,
      referenceRates: [{ kind: "per1MCharacters", microUsd: 17_000_000 }],
    })
    expect(model("audio-fixture")).toMatchObject({
      pricing: null,
      referenceRates: [
        { kind: "audioOutput", microUsd: 13_000_000 },
        { kind: "textInput", microUsd: 700_000 },
      ],
    })
    expect(model("transcribe-fixture")).toMatchObject({
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 3_000_000,
        outputMicroUsdPer1M: 5_000_000,
      },
      referenceRates: [
        { kind: "audioInput", microUsd: 3_000_000 },
        { kind: "textInput", microUsd: 1_500_000 },
        { kind: "textOutput", microUsd: 5_000_000 },
        { kind: "perMinute", microUsd: 4000 },
      ],
    })
  })

  test("keeps absent models unavailable and never infers aliases", () => {
    expect(model("gpt-unknown")).toMatchObject({
      pricing: null,
      referenceRates: [],
    })
    expect(
      parse(document.replaceAll("gpt-fixture", "gpt-fixture-latest"))[0]
        .pricing,
    ).toBeNull()
  })

  test.each([
    "<html>challenge</html>",
    document.replace("### Standard pricing data", "### New table"),
    document.replaceAll("| Model |", "| Product |"),
  ])("fails closed when the document layout changes", (markdown) => {
    expect(() => parse(markdown)).toThrow("OpenAI")
  })

  test.each([
    "-",
    "$1.0000001",
    "$10001.00",
    "$1.25 / minute",
    "$-1.25",
  ])("does not apply missing, incompatible or unsupported prices: %s", (price) => {
    expect(
      parse(document.replace("| $1.25 | $4.50 |", `| ${price} | $4.50 |`))[0]
        .pricing,
    ).toBeNull()
  })
})
