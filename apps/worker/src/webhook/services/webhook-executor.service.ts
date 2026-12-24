import { errorCauseCode } from "@chatbotx.io/business/net/pinned-fetch"
import { checkSsrfSafety } from "@chatbotx.io/business/net/ssrf-guard"
import { webhookSigningSecretService } from "@chatbotx.io/business/webhook/signing-secret"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../../lib/logger"
import { postWebhook, signedWebhookHeaders } from "../signed-post"
import type { WebhookPayload, WebhookWithConditions } from "../types"

/** The legacy executor keeps its generous total time; only the delivery worker is held to 5s. */
const LEGACY_TIMEOUT_MS = 30_000
/** Legacy webhooks get a roomier connect phase than message deliveries (1s). */
const LEGACY_CONNECT_TIMEOUT_MS = 10_000

/**
 * Delivers an already-built payload to one webhook endpoint, with connection
 * retries. Every request is signed (Standard Webhooks) and sent over the
 * connection pinned to the validated address, like the message deliveries.
 * Building the payload is `buildWebhookPayload`'s job — keeping the two apart
 * is what lets one payload serve a whole fan-out, and it leaves a single source
 * of truth for what gets sent.
 */

/** The origin a redirect pointed to, or null when the header is missing or unparsable. */
const redirectOrigin = (
  location: string | null,
  base: string,
): string | null => {
  if (!location) {
    return null
  }
  try {
    return new URL(location, base).origin
  } catch {
    return null
  }
}

export class WebhookExecutor {
  private readonly MAX_RETRIES = 3
  private readonly RETRY_DELAY_MS = 1000

  private isConnectionError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false
    }

    const message =
      `${error.message} ${errorCauseCode(error) ?? ""}`.toLowerCase()
    const connectionErrors = [
      "econnrefused",
      "enotfound",
      "econnreset",
      "enetunreach",
      "ehostunreach",
      "und_err_connect_timeout",
    ]

    return connectionErrors.some((err) => message.includes(err))
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  private async executeRequest(
    webhook: WebhookWithConditions,
    payload: WebhookPayload,
    signing: { deliveryId: string; secrets: readonly string[] },
  ): Promise<{ status: number; location: string | null }> {
    const safety = await checkSsrfSafety(webhook.url)
    if (safety.unsafe) {
      throw new Error("Webhook URL is not a public address")
    }
    const body = JSON.stringify(payload)
    return await postWebhook({
      addresses: safety.resolvedIps,
      body,
      connectTimeoutMs: LEGACY_CONNECT_TIMEOUT_MS,
      headers: await signedWebhookHeaders({
        body,
        id: signing.deliveryId,
        secrets: signing.secrets,
      }),
      timeoutMs: LEGACY_TIMEOUT_MS,
      url: webhook.url,
    })
  }

  private async attemptRequest(
    webhook: WebhookWithConditions,
    payload: WebhookPayload,
    signing: { deliveryId: string; secrets: readonly string[] },
    attempt: number,
  ): Promise<boolean> {
    try {
      const { status, location } = await this.executeRequest(
        webhook,
        payload,
        signing,
      )

      if (status >= 300 && status < 400) {
        // Redirects are never followed (the target is not SSRF-checked). Only the
        // target's origin is logged: its path or query can carry a token.
        logger.warn(
          {
            webhookId: webhook.id,
            status,
            redirectOrigin: redirectOrigin(location, webhook.url),
          },
          "Webhook endpoint answered with a redirect, which is not followed",
        )
        return true
      }
      if (status < 200 || status >= 300) {
        logger.warn(
          {
            webhookId: webhook.id,
            url: webhook.url,
            status,
            attempt,
          },
          "Webhook endpoint returned non-2xx response",
        )
      }

      return true
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError")
      ) {
        logger.warn(
          { webhookId: webhook.id, url: webhook.url, attempt },
          "Webhook endpoint timed out",
        )
        return true
      }

      if (!this.isConnectionError(error)) {
        logger.warn(
          {
            err: error,
            webhookId: webhook.id,
            url: webhook.url,
            attempt,
          },
          "Webhook request failed without retry",
        )
        return true
      }

      logger.warn(
        {
          err: error,
          webhookId: webhook.id,
          url: webhook.url,
          attempt,
        },
        "Webhook connection failed",
      )

      return false
    }
  }

  /** Loaded once per execute; `null` when the webhook is gone or disabled (nothing is sent) or cannot be signed. */
  private async loadSecrets(
    webhook: WebhookWithConditions,
  ): Promise<readonly string[] | null> {
    try {
      const signing = await webhookSigningSecretService.loadForDelivery({
        webhookId: webhook.id,
        workspaceId: webhook.workspaceId,
      })
      if (!signing || signing.disabledAt) {
        logger.warn(
          { webhookId: webhook.id },
          "Webhook is deleted or disabled; not delivered",
        )
        return null
      }
      return signing.secrets
    } catch (err) {
      logger.error(
        { err, webhookId: webhook.id },
        "Webhook could not be signed",
      )
      return null
    }
  }

  async execute({
    webhook,
    payload,
  }: {
    webhook: WebhookWithConditions
    payload: WebhookPayload
  }): Promise<void> {
    const secrets = await this.loadSecrets(webhook)
    if (!secrets) {
      return
    }
    // One id for every retry, so a receiver can tell they are the same delivery.
    const signing = { deliveryId: createId(), secrets }
    for (let attempt = 1; attempt <= this.MAX_RETRIES; attempt++) {
      const shouldStop = await this.attemptRequest(
        webhook,
        payload,
        signing,
        attempt,
      )

      if (shouldStop) {
        return
      }

      if (attempt < this.MAX_RETRIES) {
        logger.warn(
          {
            webhookId: webhook.id,
            url: webhook.url,
            attempt,
            maxRetries: this.MAX_RETRIES,
          },
          "Retrying webhook after connection failure",
        )
        await this.delay(this.RETRY_DELAY_MS * attempt)
      }
    }

    logger.error(
      { webhookId: webhook.id, url: webhook.url },
      `Webhook failed after ${this.MAX_RETRIES} retries`,
    )
  }
}
