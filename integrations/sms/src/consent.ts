import { TWILIO_RECIPIENT_OPTED_OUT } from "@chatbotx.io/twilio"

/**
 * Whether a send error code (number or string) is Twilio 21610: the recipient
 * replied STOP to the sending number, so the carrier refuses the send.
 */
export const isSmsCarrierOptOutCode = (code: unknown): boolean =>
  Number(code) === TWILIO_RECIPIENT_OPTED_OUT

const OPT_OUT_KEYWORDS: ReadonlySet<string> = new Set([
  "stop",
  "stopall",
  "unsubscribe",
  "cancel",
  "end",
  "revoke",
  "optout",
  "quit",
])
const OPT_IN_KEYWORDS: ReadonlySet<string> = new Set(["start", "yes", "unstop"])

/**
 * The consent change an inbound SMS asks for. Twilio's `OptOutType` (set when
 * it handled the keyword itself) wins; otherwise the whole trimmed body must
 * be a keyword, so "stop the car" is just a message. HELP is not consent.
 */
export function detectSmsConsent(p: {
  body: string
  optOutType: string | null
}): "optIn" | "optOut" | null {
  const type = p.optOutType?.trim().toUpperCase()
  if (type === "STOP") {
    return "optOut"
  }
  if (type === "START") {
    return "optIn"
  }
  if (type) {
    return null
  }
  const word = p.body.trim().toLowerCase()
  if (OPT_OUT_KEYWORDS.has(word)) {
    return "optOut"
  }
  if (OPT_IN_KEYWORDS.has(word)) {
    return "optIn"
  }
  return null
}
