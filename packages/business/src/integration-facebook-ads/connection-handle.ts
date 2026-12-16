import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import {
  type FacebookAdsAuthValue,
  facebookAdsAuthSchema,
} from "@chatbotx.io/integration-facebook-ads"
import { logger } from "../logger"

/** Decrypts and validates a stored Facebook Ads auth blob; throws when it is undecryptable or malformed. */
export const decryptFacebookAdsAuth = (
  stored: unknown,
): Promise<FacebookAdsAuthValue> =>
  encryptUtils.decryptObject(
    encryptedDataSchema.parse(stored),
    facebookAdsAuthSchema,
  )

/** Flags the connection a context was built from `invalid`, only if it still holds the auth that context was built from. Never rejects. */
export type AdsConnectionHandle = {
  markInvalidIfUnchanged: () => Promise<void>
}

/**
 * Wraps a conditional invalidation so a DB/Redis failure while flagging is
 * logged instead of replacing the provider or decrypt error the caller is
 * about to rethrow.
 */
export const adsConnectionHandle = (
  markInvalidIfUnchanged: () => Promise<void>,
): AdsConnectionHandle => ({
  markInvalidIfUnchanged: async () => {
    try {
      await markInvalidIfUnchanged()
    } catch (err) {
      logger.error({ err }, "Failed to flag Ads connection invalid")
    }
  },
})
