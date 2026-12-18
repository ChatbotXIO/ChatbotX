import type { TwilioPreviousVoiceConfig } from "@chatbotx.io/database/schema"
import {
  TwilioApiError,
  type TwilioCreds,
  toTwilioError,
  twilioRequest,
} from "@chatbotx.io/twilio"
import { TWILIO_API_BASE, TWILIO_CALL_ENDED_CODE } from "../constants"
import { logger } from "../lib/logger"

export {
  fetchTwilioAccount,
  listTwilioIncomingNumbers,
  TwilioApiError,
  TwilioAuthError,
  type TwilioCreds,
  type TwilioIncomingNumber,
} from "@chatbotx.io/twilio"

const request = (c: TwilioCreds, path: string, form?: Record<string, string>) =>
  twilioRequest(c, `${TWILIO_API_BASE}${path}`, { form })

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
    throw await toTwilioError(res)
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
  const err = await toTwilioError(res)
  if (err instanceof TwilioApiError && err.code === TWILIO_CALL_ENDED_CODE) {
    return "callEnded"
  }
  logger.error({ err, callSid }, "Twilio call update failed")
  throw err
}
