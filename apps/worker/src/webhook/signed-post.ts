import { pinnedPost } from "@chatbotx.io/business/net/pinned-fetch"
import { signWebhookBody } from "@chatbotx.io/business/webhook/signing-secret"

/** Neutral on purpose: the product is white-labelled, so no brand name goes out. */
const USER_AGENT = "Webhook/1.0"

/**
 * Standard Webhooks headers, signed over the exact bytes of `body`. Signing is
 * its own step so a failure in it is never read as a transport failure; sign
 * again for every attempt (the timestamp is part of the signature).
 */
export async function signedWebhookHeaders(input: {
  body: string
  /** Stable across retries of the same delivery, so receivers can dedupe. */
  id: string
  secrets: readonly string[]
}): Promise<Record<string, string>> {
  const timestampSeconds = Math.floor(Date.now() / 1000)
  return {
    "content-type": "application/json",
    "user-agent": USER_AGENT,
    "webhook-id": input.id,
    "webhook-timestamp": String(timestampSeconds),
    "webhook-signature": await signWebhookBody({
      body: input.body,
      id: input.id,
      secrets: input.secrets,
      timestampSeconds,
    }),
  }
}

/**
 * The one way a webhook request leaves the worker: over a connection pinned to
 * an already-validated address (no second DNS lookup, so no rebinding),
 * redirects never followed. Used by the message delivery worker and the legacy
 * executor.
 */
export async function postWebhook(input: {
  addresses: readonly string[]
  body: string
  connectTimeoutMs: number
  headers: Record<string, string>
  timeoutMs: number
  url: string
}) {
  return await pinnedPost({
    addresses: input.addresses,
    body: input.body,
    connectTimeoutMs: input.connectTimeoutMs,
    headers: input.headers,
    signal: AbortSignal.timeout(input.timeoutMs),
    url: input.url,
  })
}
