import {
  TwilioApiError,
  type TwilioCreds,
  toTwilioError,
  twilioRequest,
} from "./client"
import { TWILIO_API_BASE, TWILIO_MESSAGING_BASE } from "./constants"

// Edge-safe: no node:* imports.
export const TWILIO_ALREADY_IN_SERVICE = 21_710
export const TWILIO_IN_OTHER_SERVICE = 21_712
export const TWILIO_RECIPIENT_OPTED_OUT = 21_610

export class TwilioNumberInOtherServiceError extends Error {
  constructor() {
    super("Number belongs to another Twilio Messaging Service")
    this.name = "TwilioNumberInOtherServiceError"
  }
}

const servicesUrl = `${TWILIO_MESSAGING_BASE}/Services`

export async function createMessagingService(
  c: TwilioCreds,
  p: {
    friendlyName: string
    inboundRequestUrl: string
    statusCallback: string
  },
): Promise<{ sid: string }> {
  const res = await twilioRequest(c, servicesUrl, {
    form: {
      FriendlyName: p.friendlyName,
      InboundRequestUrl: p.inboundRequestUrl,
      InboundMethod: "POST",
      StatusCallback: p.statusCallback,
      UseInboundWebhookOnNumber: "false",
    },
  })
  if (!res.ok) {
    throw await toTwilioError(res)
  }
  const j = (await res.json()) as { sid: string }
  return { sid: j.sid }
}

export async function fetchMessagingService(
  c: TwilioCreds,
  serviceSid: string,
): Promise<{ sid: string } | null> {
  const res = await twilioRequest(c, `${servicesUrl}/${serviceSid}`)
  if (res.status === 404) {
    return null
  }
  if (!res.ok) {
    throw await toTwilioError(res)
  }
  const j = (await res.json()) as { sid: string }
  return { sid: j.sid }
}

export async function addNumberToMessagingService(
  c: TwilioCreds,
  serviceSid: string,
  numberSid: string,
): Promise<"added" | "alreadyInService"> {
  const res = await twilioRequest(
    c,
    `${servicesUrl}/${serviceSid}/PhoneNumbers`,
    {
      form: { PhoneNumberSid: numberSid },
    },
  )
  if (res.ok) {
    return "added"
  }
  const err = await toTwilioError(res)
  if (err instanceof TwilioApiError) {
    if (err.code === TWILIO_ALREADY_IN_SERVICE) {
      return "alreadyInService"
    }
    if (err.code === TWILIO_IN_OTHER_SERVICE) {
      throw new TwilioNumberInOtherServiceError()
    }
  }
  throw err
}

export async function removeNumberFromMessagingService(
  c: TwilioCreds,
  serviceSid: string,
  numberSid: string,
): Promise<void> {
  const res = await twilioRequest(
    c,
    `${servicesUrl}/${serviceSid}/PhoneNumbers/${numberSid}`,
    { method: "DELETE" },
  )
  if (!res.ok && res.status !== 404) {
    throw await toTwilioError(res)
  }
}

export async function deleteMessagingService(
  c: TwilioCreds,
  serviceSid: string,
): Promise<void> {
  const res = await twilioRequest(c, `${servicesUrl}/${serviceSid}`, {
    method: "DELETE",
  })
  if (!res.ok && res.status !== 404) {
    throw await toTwilioError(res)
  }
}

export async function sendTwilioMessage(
  c: TwilioCreds,
  p: {
    messagingServiceSid: string
    from: string
    to: string
    body?: string
    mediaUrls?: string[]
  },
): Promise<{ sid: string }> {
  const params = new URLSearchParams({
    MessagingServiceSid: p.messagingServiceSid,
    From: p.from,
    To: p.to,
  })
  if (p.body) {
    params.set("Body", p.body)
  }
  for (const url of p.mediaUrls ?? []) {
    params.append("MediaUrl", url)
  }
  const res = await twilioRequest(
    c,
    `${TWILIO_API_BASE}/Accounts/${c.accountSid}/Messages.json`,
    { form: params },
  )
  if (!res.ok) {
    throw await toTwilioError(res)
  }
  const j = (await res.json()) as { sid: string }
  return { sid: j.sid }
}
