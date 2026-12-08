import type { TwilioPreviousVoiceConfig } from "@chatbotx.io/database/schema"
import { TWILIO_API_BASE, TWILIO_CALL_ENDED_CODE } from "../constants"
import { logger } from "../lib/logger"

export type TwilioCreds = { accountSid: string; authToken: string }

export type TwilioIncomingNumber = {
  sid: string
  phoneNumber: string
  friendlyName: string
  voiceCapable: boolean
  voiceUrl: string | null
  voiceMethod: string | null
  statusCallback: string | null
  statusCallbackMethod: string | null
  voiceApplicationSid: string | null
  trunkSid: string | null
}

export class TwilioAuthError extends Error {
  constructor() {
    super("Twilio rejected the credentials")
    this.name = "TwilioAuthError"
  }
}

export class TwilioApiError extends Error {
  readonly status: number
  readonly code: number | null
  constructor(status: number, code: number | null, message: string) {
    super(message)
    this.name = "TwilioApiError"
    this.status = status
    this.code = code
  }
}

const authHeader = (c: TwilioCreds) =>
  `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString("base64")}`

async function request(
  c: TwilioCreds,
  path: string,
  form?: Record<string, string>,
): Promise<Response> {
  const url = path.startsWith("http") ? path : `${TWILIO_API_BASE}${path}`
  return await fetch(url, {
    method: form ? "POST" : "GET",
    headers: {
      authorization: authHeader(c),
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form) : undefined,
  })
}

async function toError(res: Response): Promise<Error> {
  if (res.status === 401) {
    return new TwilioAuthError()
  }
  const body = (await res.json().catch(() => null)) as {
    code?: number
    message?: string
  } | null
  return new TwilioApiError(
    res.status,
    body?.code ?? null,
    body?.message ?? `Twilio API error ${res.status}`,
  )
}

export async function fetchTwilioAccount(
  c: TwilioCreds,
): Promise<{ sid: string; friendlyName: string; status: string }> {
  const res = await request(c, `/Accounts/${c.accountSid}.json`)
  if (!res.ok) {
    throw await toError(res)
  }
  const j = (await res.json()) as {
    sid: string
    friendly_name: string
    status: string
  }
  return { sid: j.sid, friendlyName: j.friendly_name, status: j.status }
}

type RawNumber = {
  sid: string
  phone_number: string
  friendly_name: string
  capabilities?: { voice?: boolean }
  voice_url?: string | null
  voice_method?: string | null
  status_callback?: string | null
  status_callback_method?: string | null
  voice_application_sid?: string | null
  trunk_sid?: string | null
}

export async function listTwilioIncomingNumbers(
  c: TwilioCreds,
): Promise<TwilioIncomingNumber[]> {
  const out: TwilioIncomingNumber[] = []
  let next: string | null =
    `/Accounts/${c.accountSid}/IncomingPhoneNumbers.json?PageSize=100`
  while (next) {
    const res = await request(
      c,
      next.startsWith("/2010-04-01") ? `https://api.twilio.com${next}` : next,
    )
    if (!res.ok) {
      throw await toError(res)
    }
    const j = (await res.json()) as {
      incoming_phone_numbers: RawNumber[]
      next_page_uri: string | null
    }
    for (const n of j.incoming_phone_numbers) {
      out.push({
        sid: n.sid,
        phoneNumber: n.phone_number,
        friendlyName: n.friendly_name,
        voiceCapable: n.capabilities?.voice === true,
        voiceUrl: n.voice_url || null,
        voiceMethod: n.voice_method || null,
        statusCallback: n.status_callback || null,
        statusCallbackMethod: n.status_callback_method || null,
        voiceApplicationSid: n.voice_application_sid || null,
        trunkSid: n.trunk_sid || null,
      })
    }
    next = j.next_page_uri
  }
  return out
}

async function updateNumber(
  c: TwilioCreds,
  numberSid: string,
  form: Record<string, string>,
): Promise<void> {
  const res = await request(
    c,
    `/Accounts/${c.accountSid}/IncomingPhoneNumbers/${numberSid}.json`,
    form,
  )
  if (!res.ok) {
    throw await toError(res)
  }
}

export async function configureTwilioNumber(
  c: TwilioCreds,
  numberSid: string,
  cfg: { voiceUrl: string; statusCallback: string },
): Promise<void> {
  await updateNumber(c, numberSid, {
    VoiceUrl: cfg.voiceUrl,
    VoiceMethod: "POST",
    StatusCallback: cfg.statusCallback,
    StatusCallbackMethod: "POST",
    VoiceApplicationSid: "",
  })
}

export async function restoreTwilioNumber(
  c: TwilioCreds,
  numberSid: string,
  prev: TwilioPreviousVoiceConfig | null,
): Promise<void> {
  // URLs and the app sid are cleared with "" when there was none; the
  // method fields are enums Twilio rejects empty, so an unknown previous
  // method is left out (the number keeps the POST we configured).
  await updateNumber(c, numberSid, {
    VoiceUrl: prev?.voiceUrl ?? "",
    ...(prev?.voiceMethod ? { VoiceMethod: prev.voiceMethod } : {}),
    StatusCallback: prev?.statusCallback ?? "",
    ...(prev?.statusCallbackMethod
      ? { StatusCallbackMethod: prev.statusCallbackMethod }
      : {}),
    VoiceApplicationSid: prev?.voiceApplicationSid ?? "",
  })
}

export async function updateTwilioCall(
  c: TwilioCreds,
  callSid: string,
  update: { twiml: string } | { status: "completed" },
): Promise<"ok" | "callEnded"> {
  const form: Record<string, string> =
    "twiml" in update ? { Twiml: update.twiml } : { Status: update.status }
  const res = await request(
    c,
    `/Accounts/${c.accountSid}/Calls/${callSid}.json`,
    form,
  )
  if (res.ok) {
    return "ok"
  }
  const err = await toError(res)
  if (err instanceof TwilioApiError && err.code === TWILIO_CALL_ENDED_CODE) {
    return "callEnded"
  }
  logger.error({ err, callSid }, "Twilio call update failed")
  throw err
}
