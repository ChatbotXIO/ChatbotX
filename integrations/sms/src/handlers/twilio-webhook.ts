import { type ContextQueue, SdkException } from "@chatbotx.io/sdk"
import { detectSmsConsent } from "../consent"
import { logger } from "../lib/logger"
import type { SmsInboundPayload, SmsStatusPayload } from "../schema"
import { type SmsTwilioAction, smsTwilioUrl } from "../twilio/urls"

const EMPTY_TWIML = "<Response/>"

/** `X-Twilio-Signature` did not match; the route answers 403. */
export class SmsTwilioSignatureError extends SdkException {
  constructor() {
    super("Invalid Twilio signature", "TWILIO_SIGNATURE_INVALID", 403)
    this.name = "SmsTwilioSignatureError"
  }
}

/** What the builder route passes as `handleRequest`'s `config`. */
export type SmsTwilioRequestConfig = {
  action: SmsTwilioAction
  /** The service row id (the URL's `[serviceId]`). */
  serviceId: string
  workspaceId: string
  /** The service row's `webhookBaseUrl`. */
  baseUrl: string
  /**
   * Injected by the route so `node:crypto`
   * (`@chatbotx.io/twilio/signature`) stays out of this module, which the
   * builder router graph reaches (AGENTS.md invariant 25).
   */
  verifySignature: (url: string, form: Record<string, string>) => boolean
  /** The inbox of one of the service's numbers, or null when it isn't ours. */
  resolveInboxId: (phoneNumber: string) => Promise<string | null>
  /**
   * Set when the workspace is frozen: nothing is stored, enqueued or
   * automated, but a consent keyword (STOP, START…) is still recorded through
   * `recordConsent`, so an opt-out sent while frozen is never lost.
   */
  frozen?: {
    recordConsent: (input: {
      inboxId: string
      /** The contact's number (`From`), the SMS contact-inbox source id. */
      sourceId: string
      consent: "optIn" | "optOut"
    }) => Promise<void>
  }
}

const mediaFrom = (
  params: Record<string, string>,
): SmsInboundPayload["media"] => {
  const count = Math.min(Number.parseInt(params.NumMedia ?? "0", 10) || 0, 10)
  const media: SmsInboundPayload["media"] = []
  for (let i = 0; i < count; i++) {
    const url = params[`MediaUrl${i}`]
    if (url) {
      media.push({
        url,
        contentType:
          params[`MediaContentType${i}`] ?? "application/octet-stream",
      })
    }
  }
  return media
}

async function handleInbound(
  config: SmsTwilioRequestConfig,
  params: Record<string, string>,
  queue: ContextQueue,
) {
  const { MessageSid: messageSid, From: from, To: to } = params
  if (!(messageSid && from && to)) {
    return
  }
  const inboxId = await config.resolveInboxId(to)
  if (!inboxId) {
    logger.warn(
      { serviceId: config.serviceId },
      "SMS inbound for a number that is not in this service",
    )
    return
  }
  const payload: SmsInboundPayload = {
    messageSid,
    from,
    to,
    body: params.Body ?? "",
    media: mediaFrom(params),
    optOutType: params.OptOutType || null,
  }
  // The MessageSid job id makes a Twilio retry a no-op.
  await queue.add(
    "incomingMessage",
    {
      type: "incomingMessage",
      data: {
        integrationType: "sms",
        integrationIdentifier: inboxId,
        payload,
      },
    },
    { jobId: `sms-inbound-${messageSid}` },
  )
}

/** A frozen workspace keeps only the consent change an inbound SMS asks for. */
async function handleFrozenInbound(
  config: SmsTwilioRequestConfig,
  recordConsent: NonNullable<SmsTwilioRequestConfig["frozen"]>["recordConsent"],
  params: Record<string, string>,
) {
  const { From: from, To: to } = params
  if (!(from && to)) {
    return
  }
  const consent = detectSmsConsent({
    body: params.Body ?? "",
    optOutType: params.OptOutType || null,
  })
  if (!consent) {
    return
  }
  const inboxId = await config.resolveInboxId(to)
  if (!inboxId) {
    return
  }
  await recordConsent({ inboxId, sourceId: from, consent })
}

async function handleStatus(
  config: SmsTwilioRequestConfig,
  params: Record<string, string>,
  queue: ContextQueue,
) {
  const {
    MessageSid: messageSid,
    MessageStatus: raw,
    From: from,
    To: to,
  } = params
  if (!(messageSid && from && to)) {
    return
  }
  let status: SmsStatusPayload["status"]
  if (raw === "delivered") {
    status = "delivered"
  } else if (raw === "failed" || raw === "undelivered") {
    status = "failed"
  } else {
    return
  }
  // A status callback's `From` is our number.
  const inboxId = await config.resolveInboxId(from)
  if (!inboxId) {
    logger.warn(
      { serviceId: config.serviceId },
      "SMS status for a number that is not in this service",
    )
    return
  }
  const code = Number(params.ErrorCode)
  const payload: SmsStatusPayload = {
    messageId: messageSid,
    to,
    status,
    // Epoch milliseconds: the worker ignores date strings.
    timestamp: Date.now(),
    error:
      status === "failed"
        ? {
            code: Number.isFinite(code) ? code : 0,
            message: `Twilio error ${params.ErrorCode ?? ""}`.trim(),
          }
        : null,
  }
  await queue.add(
    "messageStatus",
    {
      type: "messageStatus",
      data: {
        integrationType: "sms",
        integrationIdentifier: inboxId,
        payload,
      },
    },
    { jobId: `sms-status-${messageSid}-${status}` },
  )
}

/**
 * Twilio's SMS webhooks (`inbound`, `status`). Always answers empty TwiML;
 * everything else happens in the worker.
 */
export async function handleSmsTwilioWebhook(p: {
  config: SmsTwilioRequestConfig
  params: Record<string, string>
  queue: ContextQueue
}): Promise<string> {
  const { config, params, queue } = p
  const url = smsTwilioUrl(config.baseUrl, config.serviceId, config.action)
  if (!config.verifySignature(url, params)) {
    throw new SmsTwilioSignatureError()
  }
  if (config.frozen) {
    if (config.action === "inbound") {
      await handleFrozenInbound(config, config.frozen.recordConsent, params)
    }
    return EMPTY_TWIML
  }
  if (config.action === "inbound") {
    await handleInbound(config, params, queue)
  } else {
    await handleStatus(config, params, queue)
  }
  return EMPTY_TWIML
}
