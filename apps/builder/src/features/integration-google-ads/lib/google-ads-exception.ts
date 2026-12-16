import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"

/**
 * A platform support session carries a synthetic `superAdmin: true` membership
 * (AGENTS.md invariant 19), so the mutations that connect accounts or send
 * conversions to Google refuse it explicitly, after the `ads` permission.
 */
export async function assertNotGoogleAdsSupportSession(
  isSupportSession: boolean,
): Promise<void> {
  if (isSupportSession) {
    const t = await getTranslations()
    throw new ChatbotXException(
      t("googleAds.errors.supportSession"),
      "googleAdsSupportSession",
      403,
    )
  }
}

/** Typed, translated refusal shared by the googleAds actions. */
export async function googleAdsException(
  key:
    | "developerTokenMissing"
    | "notConnected"
    | "sessionNotFound"
    | "pickFailed"
    | "notRetryable"
    | "authorizationUnavailable",
  httpStatusCode = 400,
): Promise<ChatbotXException> {
  const t = await getTranslations()
  return new ChatbotXException(
    t(`googleAds.errors.${key}`),
    `googleAds.${key}`,
    httpStatusCode,
  )
}
