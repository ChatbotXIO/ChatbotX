import type { VoiceFailureReason } from "@chatbotx.io/database/partials"

/**
 * The ElevenLabs error body: `{detail:{type, code, message, status, ...}}`.
 * Older bodies put the reason in `detail.status`, or send `detail` as plain
 * text. Returns the lowercase reason words found, or an empty string.
 */
const reasonOf = (body: unknown): string => {
  const parsed = typeof body === "string" ? safeParse(body) : body
  if (typeof parsed === "string") {
    return parsed.toLowerCase()
  }
  const detail = (parsed as { detail?: unknown } | null)?.detail
  if (typeof detail === "string") {
    return detail.toLowerCase()
  }
  if (detail && typeof detail === "object") {
    const { code, message, status } = detail as Record<string, unknown>
    return [code, status, message]
      .filter((part): part is string => typeof part === "string")
      .join(" ")
      .toLowerCase()
  }
  return ""
}

const safeParse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const RATE_LIMIT_REASONS = [
  "rate_limit_exceeded",
  "concurrent_limit_exceeded",
  "system_busy",
]

/**
 * What an ElevenLabs failure means for a seller, by status and reason code
 * (https://elevenlabs.io/docs/developers/resources/errors). A 401 whose reason
 * is `quota_exceeded` is a quota problem, not a bad key.
 */
export const elevenLabsFailureOf = (props: {
  body?: unknown
  status?: number
}): VoiceFailureReason => {
  const { body, status } = props
  const reason = reasonOf(body)
  if (
    status === 402 ||
    reason.includes("quota_exceeded") ||
    reason.includes("insufficient_credits") ||
    reason.includes("daily_generation_limit_reached")
  ) {
    return "voiceQuotaExceeded"
  }
  if (status === 401 || status === 403) {
    return "voiceKeyInvalid"
  }
  if (status === 404 || reason.includes("voice_not_found")) {
    return "voiceNotFound"
  }
  if (
    status === 429 ||
    RATE_LIMIT_REASONS.some((code) => reason.includes(code))
  ) {
    return "voiceRateLimited"
  }
  return "voiceFailed"
}
