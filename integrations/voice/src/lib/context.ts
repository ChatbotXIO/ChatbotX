import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { type Context, SdkException } from "@chatbotx.io/sdk"
import type { VoiceAuthValue } from "../schema"
import { twilioVoiceAuthSchema } from "../schema"
import type { TwilioCreds } from "../twilio/api"

/**
 * The voice inbox this context belongs to. `buildContext` passes the whole
 * `IntegrationVoice` row as `integrationDetail`, so `inboxId` is on it.
 */
export function getVoiceInboxId(ctx: Context<VoiceAuthValue>): string {
  const inboxId = ctx.integrationDetail?.inboxId
  if (typeof inboxId !== "string" || inboxId.length === 0) {
    throw new SdkException("Voice context has no inboxId")
  }
  return inboxId
}

/** The provider of a voice row; rows written before AudioCodes have none (Twilio). */
export const voiceProviderFromAuth = (
  auth: VoiceAuthValue,
): "twilio" | "audiocodes" => auth.provider ?? "twilio"

/** Decrypts the Twilio credentials stored on the integration's `auth`. */
export async function twilioCredsFromAuth(
  auth: VoiceAuthValue,
): Promise<TwilioCreds> {
  const parsed = twilioVoiceAuthSchema.safeParse(auth)
  if (!parsed.success) {
    throw new SdkException("Voice integration has no Twilio credentials")
  }
  const authToken = await encryptUtils.decryptText(
    JSON.parse(parsed.data.authTokenEncrypted) as EncryptedData,
  )
  return { accountSid: parsed.data.accountSid, authToken }
}
