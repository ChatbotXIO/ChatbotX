import {
  isAiPlatformError,
  type PlatformAiTokenUsage,
} from "@chatbotx.io/business/ai-platform/client"
import type { LanguageModelMiddleware } from "ai"
import { z } from "zod"
import { logger } from "../../logger"
import { maskPlatformError, type PlatformErrorContext } from "./error-mask"

/**
 * How one AI Platform model is billed. The factory wires it to
 * `aiPlatformCreditService` for the run's grant; tests pass fakes.
 */
export type PlatformBilling = {
  /** Throws `AiPlatformError("creditsExhausted")` when the owner has no credits. */
  assertCanStart: () => Promise<void>
  /** Charges one successful provider call by its reported usage. */
  charge: (usage: PlatformAiTokenUsage) => Promise<unknown>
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
  const detail = cacheDetail.safeParse(usage.raw)
  const { cacheRead, cacheWrite } = usage.inputTokens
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
    inputTokens: usage.inputTokens.total,
    outputTokens: usage.outputTokens.total,
  }
}

const countSchema = z.number().finite().nonnegative().optional()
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

/**
 * The credit rules of one AI Platform run, shared by every model kind: once
 * per run (one model instance is made per reply / step run) it checks there
 * are credits left, before the first provider call; every provider call that
 * succeeds is charged; a failed call is never charged. A charge that fails
 * (database) is logged and the AI result is still returned.
 */
export type PlatformCallGuard = {
  /** The first call checks credits; later calls of the same run reuse it. */
  ensureCanStart: () => Promise<void>
  /** Charges one successful call; never throws. */
  charge: (usage: PlatformAiTokenUsage) => Promise<void>
  /** `maskPlatformError` with the run's context. */
  mask: (error: unknown) => unknown
}

export const createPlatformCallGuard = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): PlatformCallGuard => {
  const { billing, context } = props
  let started: Promise<void> | undefined

  const ensureCanStart = (): Promise<void> => {
    if (!started) {
      started = billing.assertCanStart().catch((error: unknown) => {
        // A refusal stands for the whole run; anything else (a database
        // blip) is asked again on the next call.
        if (!isAiPlatformError(error)) {
          started = undefined
        }
        throw error
      })
    }
    return started
  }

  const charge = async (usage: PlatformAiTokenUsage): Promise<void> => {
    try {
      await billing.charge(usage)
    } catch (err) {
      logger.error(
        {
          err,
          action: "aiPlatform.charge",
          ...context,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        },
        "AI Platform charge failed; the AI result is kept",
      )
    }
  }

  return {
    ensureCanStart,
    charge,
    mask: (error) => maskPlatformError(error, context),
  }
}

/**
 * One non-streaming provider call under the run's credit rules: credits are
 * checked first, a provider error is masked and never charged, a success is
 * charged with `usageOf(result)`. Token prices use reported input/output
 * totals; a configured `perCall` price ignores token usage.
 */
export const runPlatformCall = async <T>(
  guard: PlatformCallGuard,
  call: () => PromiseLike<T>,
  usageOf: (result: T) => PlatformAiTokenUsage = () => ({}),
): Promise<T> => {
  await guard.ensureCanStart()
  let result: T
  try {
    result = await call()
  } catch (error) {
    throw guard.mask(error)
  }
  await guard.charge(usageOf(result))
  return result
}

/**
 * Charges an AI Platform language model (`createPlatformCallGuard`): a
 * multi-step tool run is charged per step by the usage the provider reported;
 * a failed, errored or cancelled call is never charged. Provider errors are
 * masked (`maskPlatformError`).
 */
export const createPlatformLanguageMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): LanguageModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  const { ensureCanStart, mask } = guard
  const safeCharge = (usage: ProviderUsage, model?: string): Promise<void> =>
    guard.charge(tokenUsage(usage, model))

  return {
    specificationVersion: "v4",

    wrapGenerate: async ({ doGenerate }) => {
      await ensureCanStart()
      let result: Awaited<ReturnType<typeof doGenerate>>
      try {
        result = await doGenerate()
      } catch (error) {
        throw mask(error)
      }
      await safeCharge(result.usage, result.response?.modelId)
      return result
    },

    wrapStream: async ({ doStream }) => {
      await ensureCanStart()
      let result: StreamResult
      try {
        result = await doStream()
      } catch (error) {
        throw mask(error)
      }

      // Read the provider stream ourselves (not a TransformStream) so all
      // three ways a stream fails are seen: an `error` part (the SDK still
      // sends `finish` after it, with usage and finishReason "error"), a
      // throw while reading, and a cancel by the consumer.
      const reader = result.stream.getReader()
      let failed = false
      let charged = false
      let responseModel: string | undefined
      const stream = new ReadableStream<StreamPart>({
        pull: async (controller) => {
          let next: ReadableStreamReadResult<StreamPart>
          try {
            next = await reader.read()
          } catch (error) {
            failed = true
            controller.error(mask(error))
            return
          }
          if (next.done) {
            controller.close()
            return
          }
          const part = next.value
          if (part.type === "response-metadata") {
            responseModel = part.modelId
          }
          if (part.type === "error") {
            failed = true
            controller.enqueue({ ...part, error: mask(part.error) })
            return
          }
          if (
            part.type === "finish" &&
            !failed &&
            !charged &&
            part.finishReason.unified !== "error"
          ) {
            charged = true
            await safeCharge(part.usage, responseModel)
          }
          controller.enqueue(part)
        },
        cancel: async (reason) => {
          // Not charged: the consumer gave up before `finish`.
          await reader.cancel(reason)
        },
      })

      return { ...result, stream }
    },
  }
}
