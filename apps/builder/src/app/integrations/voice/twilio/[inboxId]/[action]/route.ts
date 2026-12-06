import {
  conversationService,
  resolveWorkspaceFreezeReasonById,
  voiceIntegrationService,
} from "@chatbotx.io/business"
import {
  hangupTwiml,
  isVoiceTwilioAction,
  rejectTwiml,
  TwilioSignatureError,
  type VoiceTwilioRequestConfig,
  voiceWebhookBaseUrl,
} from "@chatbotx.io/integration-voice"
// Node-only (`node:crypto`): route handlers are outside the router graph, so
// the subpath is safe here (AGENTS.md invariant 25).
import { isValidTwilioSignature } from "@chatbotx.io/integration-voice/signature"
import { getPublicUrlFromRequest } from "@chatbotx.io/utils"
import { integrationQueue } from "@chatbotx.io/worker-config"
import type { NextRequest } from "next/server"
import { voiceWebhookBaseUrlForConnect } from "@/features/integration-voice/lib/webhook-base-url"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"

const xml = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/xml" } })

const notFound = () => new Response("Not found", { status: 404 })

const POSITIVE_INTEGER = /^[1-9]\d{0,18}$/
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n

/** Inbox ids are bigint snowflakes; anything else would throw in the lookup. */
const isInboxId = (value: string): boolean =>
  POSITIVE_INTEGER.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX

/**
 * Twilio voice webhooks for one voice inbox: `voice` (call start), `gather`,
 * `next`, `silence` and `status`. The state machine lives in
 * `@chatbotx.io/integration-voice` (`handleTwilioWebhook`); this route
 * resolves the inbox, refuses calls for a frozen workspace and supplies the
 * signature check.
 */
export const POST = async (
  req: NextRequest,
  { params }: { params: Promise<{ inboxId: string; action: string }> },
) => {
  const { inboxId, action } = await params
  if (!(isVoiceTwilioAction(action) && isInboxId(inboxId))) {
    return notFound()
  }

  const row = await voiceIntegrationService.findByInboxId({ inboxId })
  if (!row) {
    return notFound()
  }
  const { workspaceId } = row

  // A frozen workspace refuses new calls and ends live ones. The status
  // callback still runs (signed, enqueues nothing) so the session is cleared.
  const { freezeReason } = await resolveWorkspaceFreezeReasonById(workspaceId)
  if (freezeReason && action !== "status") {
    return xml(action === "voice" ? rejectTwiml() : hangupTwiml())
  }

  try {
    const authToken = await voiceIntegrationService.decryptTwilioAuthToken(row)
    const baseUrl = voiceWebhookBaseUrl(
      row.auth as { webhookBaseUrl?: unknown },
      voiceWebhookBaseUrlForConnect(),
    )
    const signature = req.headers.get("x-twilio-signature")
    const requestUrl = getPublicUrlFromRequest(req).toString()
    // Valid for the URL built from the row's webhook base, or for the URL
    // this request actually reached (behind a proxy: x-forwarded-*).
    const verifySignature = (url: string, form: Record<string, string>) =>
      isValidTwilioSignature({ authToken, url, params: form, signature }) ||
      (requestUrl !== url &&
        isValidTwilioSignature({
          authToken,
          url: requestUrl,
          params: form,
          signature,
        }))

    const config: VoiceTwilioRequestConfig = {
      action,
      inboxId,
      workspaceId,
      baseUrl,
      verifySignature,
      now: Date.now(),
      loadPendingChallenge: (conversationId) =>
        conversationService.hasPendingStepChallenge({
          conversationId,
          workspaceId,
        }),
    }
    const result = await integrations.voice.handleRequest({
      config: config as never,
      req,
      queue: integrationQueue,
    })
    return xml(String(result ?? ""))
  } catch (err: unknown) {
    if (err instanceof TwilioSignatureError) {
      logger.warn({ inboxId, action }, "Twilio voice webhook signature invalid")
      return new Response("Forbidden", { status: 403 })
    }
    logger.error({ err, inboxId, action }, "Twilio voice webhook failed")
    return new Response("Internal error", { status: 500 })
  }
}
