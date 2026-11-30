import { integrationWhatsappService } from "@chatbotx.io/business"
import type { WhatsappAuthValue } from "@chatbotx.io/integration-whatsapp"
import { SdkException } from "@chatbotx.io/sdk"
import type { NextRequest } from "next/server"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import { createRouteScopedQueue } from "@/lib/provider-account-route-scope"
import { logWebhookRequestBody } from "@/lib/webhook-log"

const MAX_CHALLENGE_LENGTH = 256

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

const loadManualIntegration = async (integrationId: string) => {
  // must cache
  const row = await integrationWhatsappService.findByIdUnscoped(integrationId)
  if (!row) {
    return null
  }

  const auth = row.auth as WhatsappAuthValue
  if (!auth.metadata?.isManual) {
    return null
  }

  return { row, auth }
}

const handleGet = async (req: NextRequest, integrationId: string) => {
  const result = await loadManualIntegration(integrationId)
  if (!result) {
    return json({ message: "Integration not found" }, 404)
  }

  const { auth } = result
  const params = req.nextUrl.searchParams
  const mode = params.get("hub.mode")
  const token = params.get("hub.verify_token")
  const challenge = params.get("hub.challenge")

  if (mode !== "subscribe" || !challenge) {
    return json({ message: "Invalid handshake" }, 400)
  }

  if (challenge.length > MAX_CHALLENGE_LENGTH) {
    return json({ message: "Challenge too long" }, 400)
  }

  if (token !== auth.verifyToken) {
    logger.warn(
      { integrationId },
      "Whatsapp manual webhook verify_token mismatch",
    )
    return json({ message: "Forbidden" }, 403)
  }

  await integrationWhatsappService.markWebhookVerified(integrationId, auth)

  return new Response(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  })
}

/**
 * HMAC verification happens inside integration.handleRequest
 * (verifyPostSignature in integrations/whatsapp/src/handlers/webhook.ts).
 * This route only checks the orthogonal "completed a GET handshake" gate;
 * must not log the request body before that verification succeeds.
 */
const handlePost = async (req: NextRequest, integrationId: string) => {
  const result = await loadManualIntegration(integrationId)
  if (!result) {
    return json({ message: "Integration not found" }, 404)
  }

  const { row, auth } = result

  const verified =
    Boolean(auth.metadata?.webhookVerifiedAt) ||
    Boolean(auth.metadata?.subscribeOverrideOk)
  if (!verified) {
    return json({ message: "Webhook not verified" }, 403)
  }

  const integration = integrations.whatsapp
  if (!integration?.handleRequest) {
    return json({ message: "Method is not implemented" }, 400)
  }

  // handleRequest consumes req's body (raw bytes, one-shot stream) to verify
  // the signature - clone before that read so the post-auth log below still has
  // an unconsumed body. NextRequest#clone() is typed as returning the base
  // Request, even though it returns a real NextRequest at runtime.
  const bodyForLogging = req.clone() as NextRequest

  try {
    const handlerResult = await integration.handleRequest({
      config: {
        verifyToken: auth.verifyToken,
        clientSecret: auth.clientSecret,
        manualIntegration: true,
        integrationId,
        // Binds every parsed change to this integration's own number so an
        // unsigned manual endpoint cannot inject events for another
        // workspace's phone number (see `resolvePinnedPhoneNumberId`).
        phoneNumberId: row.phoneNumberId,
        // biome-ignore lint/suspicious/noExplicitAny: pass-through config
      } as any,
      req,
      // Account events carry only a WABA id; scope them to this integration.
      queue: createRouteScopedQueue({
        kind: "manualIntegration",
        integrationId,
        workspaceId: row.workspaceId,
      }),
    })

    // Same "Webhook request body" log every other channel gets via the
    // shared /integrations/[...integration] route — now logged only once
    // signature verification has succeeded.
    await logWebhookRequestBody(
      "whatsapp",
      bodyForLogging,
      integration.webhookEcho,
    )

    return new Response(handlerResult as BodyInit)
  } catch (e: unknown) {
    logger.warn({ integrationId, err: e }, "Whatsapp manual webhook rejected")
    const status = e instanceof SdkException ? e.httpStatusCode : 400
    return json({ message: (e as Error).message }, status)
  }
}

const handle = async (
  req: NextRequest,
  { params }: { params: Promise<{ integrationId: string }> },
) => {
  const { integrationId } = await params
  if (!integrationId) {
    return json({ message: "Missing integrationId" }, 400)
  }

  if (req.method === "GET") {
    return handleGet(req, integrationId)
  }

  return handlePost(req, integrationId)
}

export const GET = handle
export const POST = handle
