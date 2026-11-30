import { capText, logDiagnostic, redactSecrets } from "@chatbotx.io/logger"
import type { WebhookEchoDetector } from "@chatbotx.io/sdk"
import type { NextRequest } from "next/server"
import { logger } from "@/lib/log"

const MAX_REDACT_PARSE_CHARS = 65_536 // above this, skip parse to bound CPU

const ALL_CHANNELS = "*"

// Integration types whose echo webhooks are still logged, from
// `WEBHOOK_ECHO_LOG_CHANNELS` (comma-separated, `*` for all, empty for none).
// Fixed for the process lifetime, like LOG_DEBUG in @chatbotx.io/logger.
const echoLogChannels: ReadonlySet<string> = new Set(
  (process.env.WEBHOOK_ECHO_LOG_CHANNELS ?? "")
    .split(",")
    .map((channel) => channel.trim())
    .filter(Boolean),
)

const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return
  }
}

/**
 * True for an echo-only webhook whose channel is not listed in
 * `WEBHOOK_ECHO_LOG_CHANNELS`. A body without any of the channel's markers is
 * never parsed, and one above the parse limit is kept (bounded CPU).
 */
const isUnloggedEcho = (
  integrationType: string,
  body: string,
  echo?: WebhookEchoDetector,
): boolean => {
  if (
    !echo ||
    echoLogChannels.has(ALL_CHANNELS) ||
    echoLogChannels.has(integrationType) ||
    body.length > MAX_REDACT_PARSE_CHARS ||
    !echo.markers.some((marker) => body.includes(marker))
  ) {
    return false
  }
  return echo.isEchoOnly(parseJson(body))
}

const omittedBody = (reason: string, length: number): string =>
  `[body omitted for safety: ${reason}, ${length} chars]`

/**
 * Turn a raw webhook body (a JSON string) into a log-safe string, reusing the
 * shared `redactSecrets` + `capText` helpers from `@chatbotx.io/logger`. Only
 * JSON small enough to parse is shown; anything we cannot safely redact —
 * non-JSON, oversized, or a redaction failure — is OMITTED (with its length as
 * a hint) rather than logged raw, so a secret can never leak through a fallback
 * path. This wrapper holds only the webhook-specific glue (a raw HTTP body is a
 * string that must be parsed first); the redaction/capping logic itself is
 * generic and shared for any other place that needs to debug-log safely.
 */
export const sanitizeWebhookBody = (body: string): string => {
  if (body.length > MAX_REDACT_PARSE_CHARS) {
    return omittedBody("too large to redact", body.length)
  }
  try {
    return capText(JSON.stringify(redactSecrets(JSON.parse(body))))
  } catch {
    return omittedBody("not valid JSON", body.length)
  }
}

/**
 * Logs an inbound channel webhook ("Webhook request body") so every channel's
 * traffic is observable the same way. The body — which contains customer
 * message content — is redacted (secrets stripped by key name) and capped in
 * size, then emitted at `debug` normally, or promoted to `info` when
 * `LOG_DEBUG=true` (see `logDiagnostic`). The INFO line always carries
 * metadata (including the ORIGINAL, uncapped content length) so production
 * logs stay free of message PII by default. Reads a CLONE of the request, so
 * the caller's own body consumption is unaffected. Never throws.
 *
 * An echo-only webhook (the channel's `echo` detector) is not logged at all
 * unless its channel is listed in `WEBHOOK_ECHO_LOG_CHANNELS`.
 */
export const logWebhookRequestBody = async (
  integrationType: string,
  req: NextRequest,
  echo?: WebhookEchoDetector,
): Promise<void> => {
  try {
    const body = await req.clone().text()
    if (isUnloggedEcho(integrationType, body, echo)) {
      return
    }
    logger.info(
      { integrationType, contentLength: body.length },
      "Webhook request body",
    )
    logDiagnostic(
      logger,
      () => ({ integrationType, body: sanitizeWebhookBody(body) }),
      "Webhook request body payload",
    )
  } catch (e: unknown) {
    logger.info(
      { integrationType, err: e },
      "Failed to read webhook request body for logging",
    )
  }
}
