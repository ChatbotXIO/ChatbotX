import { type TwilioCreds, toTwilioError, twilioRequest } from "./client"
import { TWILIO_API_BASE } from "./constants"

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
  smsCapable: boolean
  mmsCapable: boolean
  smsUrl: string | null
  smsApplicationSid: string | null
}

type RawNumber = {
  sid: string
  phone_number: string
  friendly_name: string
  capabilities?: { voice?: boolean; sms?: boolean; mms?: boolean }
  voice_url?: string | null
  voice_method?: string | null
  status_callback?: string | null
  status_callback_method?: string | null
  voice_application_sid?: string | null
  trunk_sid?: string | null
  sms_url?: string | null
  sms_application_sid?: string | null
}

export async function listTwilioIncomingNumbers(
  c: TwilioCreds,
): Promise<TwilioIncomingNumber[]> {
  const out: TwilioIncomingNumber[] = []
  let next: string | null =
    `${TWILIO_API_BASE}/Accounts/${c.accountSid}/IncomingPhoneNumbers.json?PageSize=100`
  while (next) {
    const res = await twilioRequest(
      c,
      next.startsWith("/2010-04-01") ? `https://api.twilio.com${next}` : next,
    )
    if (!res.ok) {
      throw await toTwilioError(res)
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
        smsCapable: n.capabilities?.sms === true,
        mmsCapable: n.capabilities?.mms === true,
        smsUrl: n.sms_url || null,
        smsApplicationSid: n.sms_application_sid || null,
      })
    }
    next = j.next_page_uri
  }
  return out
}
