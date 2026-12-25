import {
  AiPlatformError,
  normalizePlatformUsage,
  type PlatformAiTokenUsage,
} from "@chatbotx.io/business/ai-platform/client"
import type { PlatformCallResult } from "@chatbotx.io/business/ai-platform/runtime"
import { PLATFORM_AI_CALL_TIMEOUT_MS } from "@chatbotx.io/database/partials"
import type { LanguageModelMiddleware } from "ai"
import { z } from "zod"
import { findApiCallError } from "../../core/provider-errors"
import { logger } from "../../logger"
import { maskPlatformError, type PlatformErrorContext } from "./error-mask"

export type PlatformBilling = {
  begin: (signal: AbortSignal) => Promise<{
    callId: string
    complete: (result: PlatformCallResult) => Promise<void>
  }>
}

type WrapStream = NonNullable<LanguageModelMiddleware["wrapStream"]>
type StreamResult = Awaited<ReturnType<WrapStream>>
type StreamPart =
  StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never

type ProviderUsage = {
  inputTokens: {
    total: number | undefined
    cacheRead?: number | undefined
    cacheWrite?: number | undefined
  }
  raw?: unknown
  outputTokens: { total: number | undefined }
}

const cacheDetail = z.object({
  cache_creation: z.object({
    ephemeral_5m_input_tokens: z.number().int().nonnegative(),
    ephemeral_1h_input_tokens: z.number().int().nonnegative(),
  }),
})
const tokenUsage = (
  usage: ProviderUsage,
  responseModel?: string,
): PlatformAiTokenUsage => {
  const detail = cacheDetail.safeParse(usage?.raw)
  const { cacheRead, cacheWrite } = usage?.inputTokens ?? {}
  return {
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(responseModel ? { responseModel } : {}),
    ...(detail.success
      ? {
          cacheWrite5m: detail.data.cache_creation.ephemeral_5m_input_tokens,
          cacheWrite1h: detail.data.cache_creation.ephemeral_1h_input_tokens,
        }
      : {}),
    inputTokens: usage?.inputTokens?.total,
    outputTokens: usage?.outputTokens?.total,
  }
}

const countSchema = z.number().int().nonnegative().optional().catch(undefined)
const mediaUsageSchema = z.object({
  inputTokens: countSchema,
  outputTokens: countSchema,
  input_tokens: countSchema,
  output_tokens: countSchema,
})

/** Image SDK totals include text and image; speech providers may return native snake_case. */
export const mediaTokenUsage = (usage: unknown): PlatformAiTokenUsage => {
  const parsed = mediaUsageSchema.safeParse(usage)
  if (!parsed.success) {
    return {}
  }
  const inputTokens = parsed.data.inputTokens ?? parsed.data.input_tokens
  const outputTokens = parsed.data.outputTokens ?? parsed.data.output_tokens
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  }
}

export const boundedSignal = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(PLATFORM_AI_CALL_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
export function requireWithinLimit(ok: boolean) {
  if (!ok) {
    throw new AiPlatformError("requestTooLarge")
  }
}

export function createPlatformCallGuard({
  billing,
  context,
}: {
  billing: PlatformBilling
  context: PlatformErrorContext
}) {
  return {
    mask: (error: unknown) => maskPlatformError(error, context),
    async begin(signal: AbortSignal) {
      signal.throwIfAborted()
      const call = await billing.begin(signal)
      let terminal: Promise<void> | undefined
      const finish = (result: PlatformCallResult) => {
        terminal ??= call.complete(result).catch(() => {
          logger.error(
            {
              ...context,
              callId: call.callId,
              ...normalizePlatformUsage(result.usage).usage,
            },
            "AI Platform settlement failed",
          )
        })
        return terminal
      }
      signal.throwIfAborted()
      return finish
    },
  }
}

type Guard = ReturnType<typeof createPlatformCallGuard>
type ResponseMetadata = {
  id?: string
  modelId?: string
  headers?: Record<string, string>
}

// Google exposes modelVersion on the response body and SSE events even
// when its SDK only emits the response ID in normalized metadata.
const geminiVersionPattern = /^gemini-[a-zA-Z0-9._-]{1,153}$/
function geminiModelVersion(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("modelVersion" in raw)) {
    return
  }
  const version = raw.modelVersion
  return typeof version === "string" && geminiVersionPattern.test(version)
    ? version
    : undefined
}

export const responseEvidence = (response?: ResponseMetadata) => ({
  responseModel: response?.modelId,
  providerRequestId:
    response?.headers?.["x-request-id"] ??
    response?.headers?.["request-id"] ??
    response?.id,
})
const errorResult = (
  error: unknown,
  metadata?: ResponseMetadata,
): PlatformCallResult => {
  const api = findApiCallError(error)
  return {
    providerOutcome: "error",
    ...responseEvidence({
      ...metadata,
      headers: { ...metadata?.headers, ...api?.responseHeaders },
    }),
  }
}

export async function runPlatformCall<T>(
  guard: Guard,
  signal: AbortSignal,
  call: () => PromiseLike<T>,
  evidence: (result: T) => PlatformCallResult,
): Promise<T> {
  const finish = await guard.begin(signal)
  try {
    const result = await call()
    await finish(evidence(result))
    return result
  } catch (error) {
    await finish(errorResult(error))
    throw guard.mask(error)
  }
}

// Raw terminal reasons supplied by provider adapters. A synthesized unified
// finish reason without a corresponding native completion is insufficient
// after a stream error.
const confirmedFinish = new Map([
  ["openai", new Set(["stop", "length", "tool_calls", "completed"])],
  ["deepseek", new Set(["stop", "length", "tool_calls"])],
  ["gemini", new Set(["STOP", "MAX_TOKENS"])],
  ["claude", new Set(["end_turn", "tool_use", "max_tokens", "stop_sequence"])],
])
const successfulReasons = new Set(["stop", "length", "tool-calls"])
function languageResult(
  reason: string,
  usage: ProviderUsage,
  response?: ResponseMetadata,
): PlatformCallResult {
  let outcome: PlatformCallResult["providerOutcome"] = successfulReasons.has(
    reason,
  )
    ? "completed"
    : "interrupted"
  if (reason === "error") {
    outcome = "error"
  }
  if (reason === "content-filter") {
    outcome = "filtered"
  }
  return {
    providerOutcome: outcome,
    finishReason: reason,
    usage: tokenUsage(usage, response?.modelId),
    ...responseEvidence(response),
  }
}

type LanguageParams = Parameters<
  NonNullable<LanguageModelMiddleware["transformParams"]>
>[0]["params"]

function checkLanguageInput({ prompt, tools, responseFormat }: LanguageParams) {
  // Mark only SDK file envelopes. JSON.stringify calls Buffer.toJSON before
  // visiting its bytes, and arbitrary tool JSON can resemble inline file data.
  const binary = new WeakSet<object>()
  let bytes = 0
  let files = 0
  for (const message of prompt) {
    if (message.role === "system") {
      continue
    }
    for (const part of message.content) {
      const items =
        part.type === "tool-result" && part.output.type === "content"
          ? part.output.value
          : [part]
      for (const item of items) {
        if (
          (item.type === "file" || item.type === "reasoning-file") &&
          item.data.type === "data"
        ) {
          const data = item.data.data
          files++
          bytes +=
            typeof data === "string"
              ? Buffer.byteLength(data, "base64")
              : data.byteLength
          requireWithinLimit(files <= 16 && bytes <= 25 * 1024 * 1024)
          binary.add(item.data)
        }
      }
    }
  }
  const encoded = JSON.stringify([prompt, tools, responseFormat], (_, value) =>
    binary.has(value) ? null : value,
  )
  requireWithinLimit(Buffer.byteLength(encoded) <= 131_072)
}

export const createPlatformLanguageMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): LanguageModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  const isGemini = props.context.provider === "gemini"
  return {
    specificationVersion: "v4",
    transformParams: ({ params }) => {
      checkLanguageInput(params)
      const max = props.context.provider === "deepseek" ? 8192 : 16_384
      return Promise.resolve({
        ...params,
        maxOutputTokens: Math.min(params.maxOutputTokens ?? max, max),
        abortSignal: boundedSignal(params.abortSignal),
      })
    },
    wrapGenerate: ({ doGenerate, params }) =>
      runPlatformCall(
        guard,
        params.abortSignal ?? boundedSignal(),
        doGenerate,
        (result) => {
          const { response } = result
          const metadata =
            isGemini && !response?.modelId
              ? { ...response, modelId: geminiModelVersion(response?.body) }
              : response
          return languageResult(
            result.finishReason.unified,
            result.usage,
            metadata,
          )
        },
      ),
    wrapStream: async ({ doStream, model, params }) => {
      const signal = params.abortSignal ?? boundedSignal()
      const finish = await guard.begin(signal)
      const internalRawChunks = isGemini && !params.includeRawChunks
      let result: StreamResult
      try {
        result = internalRawChunks
          ? await model.doStream({ ...params, includeRawChunks: true })
          : await doStream()
      } catch (error) {
        await finish(errorResult(error))
        throw guard.mask(error)
      }
      const reader = result.stream.getReader()
      const metadata: ResponseMetadata = { headers: result.response?.headers }
      let failure: PlatformCallResult | undefined
      const stream = new ReadableStream<StreamPart>({
        async pull(controller) {
          let next: ReadableStreamReadResult<StreamPart>
          try {
            next = await reader.read()
            // Consume internal raw events in the same pull, without buffering
            // provider payloads or exposing them to downstream consumers.
            while (isGemini && !next.done && next.value.type === "raw") {
              metadata.modelId ??= geminiModelVersion(next.value.rawValue)
              if (!internalRawChunks) {
                break
              }
              next = await reader.read()
            }
          } catch (error) {
            await finish(errorResult(error, metadata))
            controller.error(guard.mask(error))
            return
          }
          if (next.done) {
            await finish(
              failure ?? {
                providerOutcome: "interrupted",
                ...responseEvidence(metadata),
              },
            )
            controller.close()
            return
          }
          const part = next.value
          if (part.type === "response-metadata") {
            metadata.id = part.id ?? metadata.id
            metadata.modelId = part.modelId ?? metadata.modelId
          }
          if (part.type === "error") {
            failure = errorResult(part.error, metadata)
            controller.enqueue({ ...part, error: guard.mask(part.error) })
            return
          }
          if (part.type === "finish") {
            const evidence = languageResult(
              part.finishReason.unified,
              part.usage,
              metadata,
            )
            await finish(
              failure
                ? {
                    ...evidence,
                    // A stream can carry an SDK error part and still receive
                    // the provider's own successful terminal response. Error
                    // counts without that confirmation never authorize debit.
                    providerOutcome: "interrupted",
                    verifiedBillable:
                      evidence.providerOutcome === "completed" &&
                      confirmedFinish
                        .get(props.context.provider)
                        ?.has(part.finishReason.raw ?? "") === true,
                    providerRequestId:
                      failure.providerRequestId ?? evidence.providerRequestId,
                  }
                : evidence,
            )
          }
          controller.enqueue(part)
        },
        async cancel(reason) {
          await Promise.all([
            finish(
              failure ?? {
                providerOutcome: "cancelled",
                ...responseEvidence(metadata),
              },
            ),
            reader.cancel(reason),
          ])
        },
      })
      return { ...result, stream }
    },
  }
}
