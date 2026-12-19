import {
  contactInboxService,
  contactService,
  integrationSmsService,
  resolveWorkspaceFreezeReasonById,
} from "@chatbotx.io/business"
import {
  isSmsTwilioAction,
  type SmsTwilioRequestConfig,
  SmsTwilioSignatureError,
} from "@chatbotx.io/integration-sms"
// Node-only (`node:crypto`): route handlers are outside the router graph, so
// the subpath is safe here (AGENTS.md invariant 25).
import { twilioSignatureVerifier } from "@chatbotx.io/twilio/signature"
import { getPublicUrlFromRequest } from "@chatbotx.io/utils"
import { integrationQueue } from "@chatbotx.io/worker-config"
import type { NextRequest } from "next/server"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"

const EMPTY_TWIML = "<Response/>"

const xml = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/xml" } })

const notFound = () => new Response("Not found", { status: 404 })

const POSITIVE_INTEGER = /^[1-9]\d{0,18}$/
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n

/** Service row ids are bigint snowflakes; anything else would throw in the lookup. */
const isServiceId = (value: string): boolean =>
  POSITIVE_INTEGER.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX

/**
 * Twilio SMS webhooks for one Messaging Service row: `inbound` and `status`.
 * This route resolves the service and supplies the signature check; the rest
 * lives in `@chatbotx.io/integration-sms`. A frozen workspace stores and
 * automates nothing, but a consent keyword (STOP, START…) from an existing
 * contact is still recorded, so an opt-out is never lost while frozen.
 */
export const POST = async (
  req: NextRequest,
  { params }: { params: Promise<{ serviceId: string; action: string }> },
) => {
  const { serviceId, action } = await params
  if (!(isSmsTwilioAction(action) && isServiceId(serviceId))) {
    return notFound()
  }

  const service = await integrationSmsService.findServiceById({ id: serviceId })
  if (!service) {
    return notFound()
  }
  const { workspaceId } = service

  try {
    const { freezeReason } = await resolveWorkspaceFreezeReasonById(workspaceId)
    const authToken = await integrationSmsService.decryptAuthToken(service)
    const verifySignature = twilioSignatureVerifier({
      authToken,
      signature: req.headers.get("x-twilio-signature"),
      requestUrl: getPublicUrlFromRequest(req).toString(),
    })

    const config: SmsTwilioRequestConfig = {
      action,
      serviceId,
      workspaceId,
      baseUrl: service.webhookBaseUrl,
      verifySignature,
      resolveInboxId: async (phoneNumber) =>
        (
          await integrationSmsService.findByServiceAndPhone({
            serviceId,
            phoneNumber,
          })
        )?.inboxId ?? null,
      ...(freezeReason
        ? {
            frozen: {
              recordConsent: async ({ inboxId, sourceId, consent }) => {
                const contactInbox =
                  await contactInboxService.findLatestBySource({
                    inboxId,
                    sourceId,
                    workspaceId,
                  })
                // STOP from a phone stops every contact with that phone, as
                // the worker does when the workspace is not frozen: a flow may
                // text it from another contact (a Messenger contact's phone),
                // even when the number has no SMS contact on this inbox.
                let optedOut: string[] = []
                if (consent === "optOut") {
                  optedOut = await contactService.recordSmsOptOut({
                    workspaceId,
                    contactId: contactInbox?.contactId,
                    phoneNumber: sourceId,
                    source: "keyword",
                  })
                } else if (contactInbox) {
                  await contactService.setSmsOptIn({
                    workspaceId,
                    id: contactInbox.contactId,
                    value: true,
                    source: "keyword",
                  })
                }
                if (contactInbox || optedOut.length > 0) {
                  logger.info(
                    {
                      workspaceId,
                      contactId: contactInbox?.contactId,
                      optedOutCount: optedOut.length,
                      consent,
                    },
                    "SMS consent keyword recorded while the workspace is frozen",
                  )
                }
              },
            },
          }
        : {}),
    }
    const result = await integrations.sms.handleRequest({
      config: config as never,
      req,
      queue: integrationQueue,
    })
    return xml(String(result ?? EMPTY_TWIML))
  } catch (err: unknown) {
    if (err instanceof SmsTwilioSignatureError) {
      logger.warn({ serviceId, action }, "Twilio SMS webhook signature invalid")
      return new Response("Forbidden", { status: 403 })
    }
    logger.error({ err, serviceId, action }, "Twilio SMS webhook failed")
    return new Response("Internal error", { status: 500 })
  }
}
