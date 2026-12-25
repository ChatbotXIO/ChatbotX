import { APICallError, NoImageGeneratedError, RetryError } from "ai"
import { z } from "zod"

const invalidApiKeyStatuses = new Set([401, 403])

/**
 * Gemini answers a bad key with `400 INVALID_ARGUMENT`, not 401, and names the
 * cause in the body's `reason`. A bare 400 is any malformed request, so the
 * reason is what tells the two apart.
 */
const geminiInvalidApiKeyReason = "API_KEY_INVALID"

/**
 * The provider rejected the workspace's API key: wrong, revoked, or without
 * access. Retrying never succeeds until the workspace changes its integration,
 * unlike a rate limit or an outage, so callers fail the work for good.
 */
export function isInvalidApiKeyError(error: unknown): error is Error {
  const apiError = findApiCallError(error)
  if (!apiError) {
    return false
  }
  const { statusCode } = apiError
  if (statusCode !== undefined && invalidApiKeyStatuses.has(statusCode)) {
    return true
  }
  // A 200 whose body is `{error: {...}}` can leave `responseBody` as a parsed object.
  return (
    statusCode === 400 &&
    typeof apiError.responseBody === "string" &&
    apiError.responseBody.includes(geminiInvalidApiKeyReason)
  )
}

/**
 * `error.code` values OpenAI sends with a 429 when the account has no credit
 * or hit a spend limit (https://developers.openai.com/api/docs/guides/error-codes:
 * "Retrying billing, spend, or quota errors won't restore API access"). A
 * plain rate limit is `rate_limit_error` / `slow_down`.
 */
export const BILLING_CODES = new Set([
  "api_key_spend_limit_exceeded",
  "credit_balance_exhausted",
  "insufficient_quota",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "project_spend_limit_exceeded",
])
const BILLING_TYPE = "insufficient_quota"

type ProviderErrorBody = { code?: string; type?: string }

/** The provider's own `error.code` and `error.type` (strings only), from the parsed data or the body text. */
const providerErrorBody = (error: APICallError): ProviderErrorBody => {
  let parsed: unknown = error.data
  if (parsed === undefined && error.responseBody) {
    try {
      parsed = JSON.parse(error.responseBody)
    } catch {
      return {}
    }
  }
  const inner =
    typeof parsed === "object" && parsed !== null && "error" in parsed
      ? parsed.error
      : null
  if (typeof inner !== "object" || inner === null) {
    return {}
  }
  return {
    ...("code" in inner && typeof inner.code === "string"
      ? { code: inner.code }
      : {}),
    ...("type" in inner && typeof inner.type === "string"
      ? { type: inner.type }
      : {}),
  }
}

/**
 * A 429 that is not a rate limit: the account has no credit or reached a
 * spend limit. Like a rejected key, retrying never helps until the owner
 * changes the account or the integration.
 */
export function isBillingError(error: unknown): boolean {
  const apiError = findApiCallError(error)
  if (apiError?.statusCode === 429) {
    const { code, type } = providerErrorBody(apiError)
    return (
      (code !== undefined && BILLING_CODES.has(code)) || type === BILLING_TYPE
    )
  }
  return false
}

/** A 429 (after the billing check): the provider is asking to slow down, and a retry may work. */
export function isRateLimitError(error: unknown): boolean {
  return findApiCallError(error)?.statusCode === 429
}

/**
 * What a model call returned when it gave no usable text: why it stopped, how
 * many tokens it spent and which model it was. Numbers and names only, never
 * the text (it can carry the post), the body or the headers.
 */
export type AnswerFacts = {
  finishReason?: string
  hadText: boolean
  inputTokens?: number
  modelId?: string
  outputTokens?: number
  provider?: string
  reasoningTokens?: number
}

const isAnswerFacts = (value: unknown): value is AnswerFacts =>
  typeof value === "object" &&
  value !== null &&
  "hadText" in value &&
  typeof value.hadText === "boolean"

/** The error and what it wraps, outermost first. */
const causeChain = (error: unknown): unknown[] => {
  const chain: unknown[] = []
  let current: unknown = error
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && current !== null && current !== undefined;
    depth += 1
  ) {
    chain.push(current)
    current = wrappedError(current)
  }
  return chain
}

/**
 * What a log may say about a provider failure: the HTTP status and the
 * provider's own code and type. Never the body, the message, the headers or
 * the request (they can carry text of the post or a key).
 */
export function providerErrorFacts(error: unknown): {
  providerCode?: string
  providerType?: string
  statusCode?: number
} {
  const apiError = findApiCallError(error)
  if (!apiError) {
    return {}
  }
  const { code, type } = providerErrorBody(apiError)
  return {
    ...(code === undefined ? {} : { providerCode: code }),
    ...(type === undefined ? {} : { providerType: type }),
    ...(apiError.statusCode === undefined
      ? {}
      : { statusCode: apiError.statusCode }),
  }
}

/**
 * {@link providerErrorFacts} plus what tells one model failure from the next:
 * the class names down the cause chain (a reset connection and a rejected
 * request otherwise log the same) and, when the model answered without usable
 * text, the {@link AnswerFacts} a studio error carries as `answer`. Names and
 * numbers only.
 */
export function modelFailureFacts(error: unknown): ReturnType<
  typeof providerErrorFacts
> & {
  errorChain?: string[]
} & Partial<AnswerFacts> {
  const chain = causeChain(error)
  const answer = chain
    .map((link) =>
      typeof link === "object" && link !== null && "answer" in link
        ? link.answer
        : null,
    )
    .find(isAnswerFacts)
  return {
    ...(chain.length === 0
      ? {}
      : {
          errorChain: chain.map((link) =>
            link instanceof Error ? link.name : typeof link,
          ),
        }),
    ...answer,
    ...providerErrorFacts(error),
  }
}

/** What a wrapper holds: the SDK's `RetryError` keeps the last attempt's error, any other wrapper keeps its `cause`. */
export const wrappedError = (error: unknown): unknown => {
  if (RetryError.isInstance(error)) {
    return error.lastError
  }
  return error instanceof Error ? error.cause : null
}

/** Wrappers (a retry, a writer or studio error) keep the provider error inside them. */
const MAX_CAUSE_DEPTH = 4

export const findApiCallError = (error: unknown): APICallError | null =>
  causeChain(error).find((link): link is APICallError =>
    APICallError.isInstance(link),
  ) ?? null

/**
 * `error.code` values an image endpoint answers with when its safety system
 * refuses the prompt or the picture: `moderation_blocked` for gpt-image
 * (https://developers.openai.com/api/docs/guides/error-codes) and
 * `content_policy_violation` for the older DALL-E models. They arrive as a 400,
 * a request retrying cannot change.
 */
const IMAGE_REFUSAL_CODES = new Set([
  "content_policy_violation",
  "moderation_blocked",
])

/**
 * Gemini answers a refused image with HTTP 200 and no picture; the reason is
 * the candidate's `finishReason` (https://ai.google.dev/api/generate-content#FinishReason)
 * or the prompt's `blockReason` (https://ai.google.dev/api/generate-content#BlockReason).
 */
const GEMINI_REFUSAL_FINISH_REASONS = new Set([
  "BLOCKLIST",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "SAFETY",
  "SPII",
])
const GEMINI_UNSPECIFIED_BLOCK_REASONS = new Set([
  "BLOCK_REASON_UNSPECIFIED",
  "BLOCKED_REASON_UNSPECIFIED",
])
const GEMINI_FLAGGED_PROBABILITIES = new Set(["HIGH", "MEDIUM"])

const geminiSafetyRatings = z.array(
  z.object({
    blocked: z.boolean().nullish(),
    category: z.string().nullish(),
    probability: z.string().nullish(),
  }),
)
/** What `@ai-sdk/google` keeps of the response in an image call's `providerMetadata.google`. */
const geminiImageMetadata = z.object({
  finishReason: z.string().nullish(),
  promptFeedback: z
    .object({
      blockReason: z.string().nullish(),
      safetyRatings: geminiSafetyRatings.nullish(),
    })
    .nullish(),
  safetyRatings: geminiSafetyRatings.nullish(),
})

/** The categories a safety system reported for a refusal (`[]` when it named none). */
export type ContentRejection = { categories: string[] }

const geminiRejectionOf = (metadata: unknown): ContentRejection | null => {
  const parsed = geminiImageMetadata.safeParse(metadata)
  if (!parsed.success) {
    return null
  }
  const { finishReason, promptFeedback, safetyRatings } = parsed.data
  const blockReason = promptFeedback?.blockReason
  const isRefused =
    (finishReason != null && GEMINI_REFUSAL_FINISH_REASONS.has(finishReason)) ||
    (blockReason != null &&
      blockReason !== "" &&
      !GEMINI_UNSPECIFIED_BLOCK_REASONS.has(blockReason))
  if (!isRefused) {
    return null
  }
  const categories = [
    ...(safetyRatings ?? []),
    ...(promptFeedback?.safetyRatings ?? []),
  ].flatMap((rating) =>
    rating.category &&
    (rating.blocked === true ||
      (rating.probability != null &&
        GEMINI_FLAGGED_PROBABILITIES.has(rating.probability)))
      ? [rating.category]
      : [],
  )
  return { categories: [...new Set(categories)] }
}

/**
 * The image provider refused the prompt or the picture on safety grounds, not
 * because of a fault: the seller has to change the prompt or the picture, and
 * asking again unchanged is refused again. `categories` are the provider's own
 * names when it sends them (Gemini does; OpenAI's documented error has only a
 * code). Looks through retry and cause wrappers; `null` for any other error.
 */
export function contentRejectionOf(error: unknown): ContentRejection | null {
  const apiError = findApiCallError(error)
  if (apiError) {
    const { code } = providerErrorBody(apiError)
    return code !== undefined && IMAGE_REFUSAL_CODES.has(code)
      ? { categories: [] }
      : null
  }
  for (const link of causeChain(error)) {
    if (NoImageGeneratedError.isInstance(link)) {
      for (const call of link.calls ?? []) {
        const rejection = geminiRejectionOf(call.providerMetadata?.google)
        if (rejection) {
          return rejection
        }
      }
    }
  }
  return null
}
