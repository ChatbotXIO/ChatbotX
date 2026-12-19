/**
 * MANUAL, NOT CI: calls each AI Platform provider for real, through the same
 * credit middleware the worker uses, and prints the token counts the provider
 * reported and the credits the run would charge.
 *
 * Nothing is written anywhere: no database, no `UserQuota`, no
 * `PlatformAiUsageDaily`. Billing is a recorder that prices every charge with
 * the real pricing code (`costPicoUsd` → `toMilliCredits`) at SAMPLE cost
 * prices (below, not the admin's prices) and a 30% markup. The point is to
 * see that every provider reports usable token counts and that each call is
 * charged exactly once (and a failed one never).
 *
 * Keys come from the environment only (never from `.env`); a provider without
 * a key is skipped:
 *   OPENAI_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY),
 *   ANTHROPIC_API_KEY, DEEPSEEK_API_KEY
 *
 * Usage (from the repo root):
 *   OPENAI_API_KEY=… GEMINI_API_KEY=… ANTHROPIC_API_KEY=… DEEPSEEK_API_KEY=… \
 *     pnpm tsx scripts/platform-ai/smoke-real-providers.mts [--only openai,gemini] [--skip-media]
 *
 * Per provider: 1 generate, 1 stream, 1 agent run with a tool (several steps,
 * each charged). OpenAI adds 1 image, 1 text-to-speech, 1 speech-to-text (of
 * that audio) and 1 embedding; Gemini adds 1 embedding (checks 1536 dims).
 * `--skip-media` leaves out image and speech (the costly calls).
 * Exit code 1 when any check fails.
 */
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

// The platform modules import the database client; its pool never connects
// here, and the env check would otherwise demand DATABASE_URL.
process.env.SKIP_ENV_CHECK = "true"

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    "skip-media": { type: "boolean", default: false },
  },
})

// `ai` is a dependency of packages/ai, not of the repo root: load that copy.
const requireFromAi = createRequire(
  new URL("../../packages/ai/package.json", import.meta.url),
)
const ai = (await import(
  pathToFileURL(requireFromAi.resolve("ai")).href
)) as typeof import("ai")
const { z } = (await import(
  pathToFileURL(requireFromAi.resolve("zod")).href
)) as typeof import("zod")

const { providerSdkFactories } = await import(
  "../../packages/ai/src/core/factory.ts"
)
const { normalizeAIModelId } = await import(
  "../../packages/ai/src/server/factory.ts"
)
const { platformAiSuggestedModels } = await import(
  "../../packages/ai/src/models/platform-ai-suggested-models.ts"
)
type SmokeCapability =
  | "chat"
  | "embedding"
  | "imageGenerate"
  | "speechToText"
  | "textToSpeech"
/** The first suggested model of a capability: what the admin adds by default. */
const suggestedModel = (
  provider: keyof typeof platformAiSuggestedModels,
  capability: SmokeCapability,
): string | undefined =>
  platformAiSuggestedModels[provider].find((suggestion) =>
    suggestion.capabilities.includes(capability),
  )?.model
const {
  createPlatformLanguageMiddleware,
  createPlatformEmbeddingMiddleware,
  createPlatformImageMiddleware,
  withPlatformSpeechBilling,
  withPlatformTranscriptionBilling,
  PLATFORM_EMBEDDING_DIMENSIONS,
} = await import("../../packages/ai/src/server/platform/index.ts")
const { costPicoUsd, toMilliCredits, milliCreditsToString } = await import(
  "../../packages/business/src/ai-platform/pricing.ts"
)

type Provider = "openai" | "gemini" | "claude" | "deepseek"
type Pricing = Parameters<typeof costPicoUsd>[0]
type Usage = Parameters<typeof costPicoUsd>[1]

/** SAMPLE cost prices (micro-USD), for the printout only. */
const SAMPLE_PRICES = {
  token: {
    type: "token",
    inputMicroUsdPer1M: 1_000_000,
    outputMicroUsdPer1M: 4_000_000,
  },
  embedding: { type: "embedding", inputMicroUsdPer1M: 100_000 },
  image: { type: "perCall", microUsdPerCall: 40_000 },
  speech: { type: "perCall", microUsdPerCall: 15_000 },
} as const satisfies Record<string, Pricing>
const MARKUP_BPS = 3000

const keys: Record<Provider, string | undefined> = {
  openai: process.env.OPENAI_API_KEY,
  gemini:
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? process.env.GEMINI_API_KEY,
  claude: process.env.ANTHROPIC_API_KEY,
  deepseek: process.env.DEEPSEEK_API_KEY,
}

const only = values.only
  ?.split(",")
  .map((name) => name.trim())
  .filter(Boolean)

type Charge = {
  inputTokens?: number
  outputTokens?: number
  credits: string
  usageMissing: boolean
}

/** A `PlatformBilling` that records and prices charges instead of writing them. */
const recordingBilling = (pricing: Pricing) => {
  const charges: Charge[] = []
  let starts = 0
  return {
    charges,
    starts: () => starts,
    billing: {
      assertCanStart: () => {
        starts += 1
        return Promise.resolve()
      },
      charge: (usage: Usage) => {
        const cost = costPicoUsd(pricing, usage)
        charges.push({
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          credits: milliCreditsToString(
            toMilliCredits(cost.costPico, MARKUP_BPS),
          ),
          usageMissing: cost.usageMissing,
        })
        return Promise.resolve()
      },
    },
  }
}

const results: Array<{ check: string; ok: boolean; detail: string }> = []

const describeCharges = (charges: Charge[]) =>
  charges
    .map(
      (charge) =>
        `in=${charge.inputTokens ?? "?"} out=${charge.outputTokens ?? "-"} → ${charge.credits} credits${charge.usageMissing ? " (USAGE MISSING)" : ""}`,
    )
    .join("; ")

/**
 * Runs one call with a fresh recorder and checks the charges: at least
 * `minCharges` (exactly 1 unless a range is given), and every token-priced
 * charge has its token counts.
 */
const check = async (
  name: string,
  pricing: Pricing,
  run: (
    billing: ReturnType<typeof recordingBilling>["billing"],
  ) => Promise<string>,
  expected: { minCharges: number; maxCharges?: number } = {
    minCharges: 1,
    maxCharges: 1,
  },
) => {
  const recorder = recordingBilling(pricing)
  const startedAt = Date.now()
  try {
    const output = await run(recorder.billing)
    const count = recorder.charges.length
    const countOk =
      count >= expected.minCharges &&
      (expected.maxCharges === undefined || count <= expected.maxCharges)
    const usageOk = recorder.charges.every((charge) => !charge.usageMissing)
    const ok = countOk && usageOk && recorder.starts() === 1
    results.push({
      check: name,
      ok,
      detail: `${count} charge(s) [${describeCharges(recorder.charges)}], credit check ${recorder.starts()}×, ${Date.now() - startedAt} ms — ${output}`,
    })
  } catch (error) {
    results.push({
      check: name,
      ok: false,
      detail: `failed (charged ${recorder.charges.length}×): ${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

const context = (provider: Provider, model: string) => ({
  provider,
  model,
  workspaceId: "smoke",
  ownerId: "smoke",
})

const chatModel = (
  provider: Provider,
  sdk: ReturnType<(typeof providerSdkFactories)[Provider]>,
  billing: ReturnType<typeof recordingBilling>["billing"],
) => {
  const modelId = suggestedModel(provider, "chat")
  if (!modelId) {
    throw new Error(`${provider} has no suggested chat model`)
  }
  return {
    modelId,
    model: ai.wrapLanguageModel({
      model: sdk.languageModel(normalizeAIModelId(provider, modelId)),
      middleware: createPlatformLanguageMiddleware({
        billing,
        context: context(provider, modelId),
      }),
    }),
  }
}

const smokeChat = async (provider: Provider, apiKey: string) => {
  const sdk = providerSdkFactories[provider]({ apiKey })

  await check(`${provider} generate`, SAMPLE_PRICES.token, async (billing) => {
    const { model, modelId } = chatModel(provider, sdk, billing)
    const result = await ai.generateText({
      model,
      prompt: "Reply with the single word: pong",
    })
    return `${modelId}: ${JSON.stringify(result.text.trim().slice(0, 40))}`
  })

  await check(`${provider} stream`, SAMPLE_PRICES.token, async (billing) => {
    const { model, modelId } = chatModel(provider, sdk, billing)
    // streamText reports a failure through onError, not by throwing.
    let streamError: unknown
    const result = ai.streamText({
      model,
      prompt: "Count from 1 to 5, separated by spaces.",
      onError: ({ error }) => {
        streamError = error
      },
    })
    let text = ""
    for await (const part of result.textStream) {
      text += part
    }
    if (streamError) {
      throw streamError
    }
    return `${modelId}: ${JSON.stringify(text.trim().slice(0, 40))}`
  })

  await check(
    `${provider} agent with a tool`,
    SAMPLE_PRICES.token,
    async (billing) => {
      const { model, modelId } = chatModel(provider, sdk, billing)
      let toolCalls = 0
      const result = await ai.generateText({
        model,
        prompt:
          "What is the order status of order 1042? Use the tool, then answer in one short sentence.",
        tools: {
          getOrderStatus: ai.tool({
            description: "Returns the status of an order by its number.",
            inputSchema: z.object({ orderNumber: z.string() }),
            execute: ({ orderNumber }) => {
              toolCalls += 1
              return Promise.resolve({ orderNumber, status: "shipped" })
            },
          }),
        },
        stopWhen: ai.stepCountIs(4),
      })
      return `${modelId}: ${toolCalls} tool call(s), ${result.steps.length} step(s), ${JSON.stringify(result.text.trim().slice(0, 60))}`
    },
    // One charge per provider call (step): the tool step and the answer.
    { minCharges: 2 },
  )
}

const smokeEmbedding = async (
  provider: "openai" | "gemini",
  apiKey: string,
) => {
  const sdk = providerSdkFactories[provider]({ apiKey })
  const modelId = suggestedModel(provider, "embedding")
  if (!modelId) {
    results.push({
      check: `${provider} embedding`,
      ok: false,
      detail: "no embedding model in the catalog",
    })
    return
  }
  await check(
    `${provider} embedding`,
    SAMPLE_PRICES.embedding,
    async (billing) => {
      const model = ai.wrapEmbeddingModel({
        model: sdk.embedding(normalizeAIModelId(provider, modelId)),
        middleware: createPlatformEmbeddingMiddleware({
          billing,
          context: context(provider, modelId),
        }),
      })
      const { embedding } = await ai.embed({
        model,
        value: "Refunds are accepted within 30 days.",
        providerOptions: {
          google: { outputDimensionality: PLATFORM_EMBEDDING_DIMENSIONS },
        },
      })
      return `${modelId}: ${embedding.length} dims (need ${PLATFORM_EMBEDDING_DIMENSIONS})`
    },
  )
}

const smokeOpenAIMedia = async (apiKey: string) => {
  const sdk = providerSdkFactories.openai({ apiKey })
  const imageModelId = suggestedModel("openai", "imageGenerate")
  if (imageModelId) {
    await check("openai image", SAMPLE_PRICES.image, async (billing) => {
      const model = ai.wrapImageModel({
        model: sdk.image(normalizeAIModelId("openai", imageModelId)),
        middleware: createPlatformImageMiddleware({
          billing,
          context: context("openai", imageModelId),
        }),
      })
      const result = await ai.generateImage({
        model,
        prompt: "A small blue square on a white background, flat icon",
        size: "1024x1024",
      })
      return `${imageModelId}: ${result.images.length} image(s)`
    })
  }

  const ttsModelId = suggestedModel("openai", "textToSpeech")
  let audio: Uint8Array | undefined
  if (ttsModelId) {
    await check(
      "openai text-to-speech",
      SAMPLE_PRICES.speech,
      async (billing) => {
        const model = withPlatformSpeechBilling(
          sdk.speech(normalizeAIModelId("openai", ttsModelId)),
          { billing, context: context("openai", ttsModelId) },
        )
        const result = await ai.generateSpeech({
          model,
          text: "Your order has shipped.",
          voice: "alloy",
        })
        audio = result.audio.uint8Array
        return `${ttsModelId}: ${audio.byteLength} bytes of audio`
      },
    )
  }

  const sttModelId = suggestedModel("openai", "speechToText")
  if (sttModelId && audio) {
    const spoken = audio
    await check(
      "openai speech-to-text",
      SAMPLE_PRICES.speech,
      async (billing) => {
        const model = withPlatformTranscriptionBilling(
          sdk.transcription(normalizeAIModelId("openai", sttModelId)),
          { billing, context: context("openai", sttModelId) },
        )
        const result = await ai.transcribe({ model, audio: spoken })
        return `${sttModelId}: ${JSON.stringify(result.text.trim())}`
      },
    )
  }
}

const providers = (Object.keys(keys) as Provider[]).filter(
  (provider) => !only || only.includes(provider),
)
for (const provider of providers) {
  const apiKey = keys[provider]
  if (!apiKey) {
    results.push({
      check: provider,
      ok: true,
      detail: "skipped: no API key in the environment",
    })
    continue
  }
  await smokeChat(provider, apiKey)
  if (provider === "openai" || provider === "gemini") {
    await smokeEmbedding(provider, apiKey)
  }
  if (provider === "openai" && !values["skip-media"]) {
    await smokeOpenAIMedia(apiKey)
  }
}

for (const result of results) {
  process.stdout.write(
    `${result.ok ? "PASS" : "FAIL"}  ${result.check}: ${result.detail}\n`,
  )
}
const failed = results.filter((result) => !result.ok).length
process.stdout.write(
  `\n${results.length - failed}/${results.length} passed. Credits use SAMPLE cost prices and a ${MARKUP_BPS / 100}% markup; nothing was written.\n`,
)
process.exit(failed > 0 ? 1 : 0)
