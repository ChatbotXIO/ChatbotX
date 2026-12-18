import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { SdkException } from "@chatbotx.io/sdk"
import type { TwilioCreds } from "@chatbotx.io/twilio"
import type { SmsAuthValue } from "../schema"

/** Decrypts the Twilio credentials of a service row's auth. Never log the result. */
export async function twilioCredsFromSmsAuth(
  auth: Pick<SmsAuthValue, "accountSid" | "authTokenEncrypted">,
): Promise<TwilioCreds> {
  if (!(auth.accountSid && auth.authTokenEncrypted)) {
    throw new SdkException("SMS integration has no Twilio credentials")
  }
  const authToken = await encryptUtils.decryptText(
    JSON.parse(auth.authTokenEncrypted) as EncryptedData,
  )
  return { accountSid: auth.accountSid, authToken }
}
