import "server-only"

import { adsNetworkHiddenErrorCode } from "@chatbotx.io/business/ads-analytics/network-visibility"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"

/**
 * Runs a connect start; a new connection of an ad network the tenant hides is
 * refused in the person's language (the business layer refuses in English).
 */
export async function withTranslatedNetworkHidden<T>(
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (
      err instanceof ChatbotXException &&
      err.code === adsNetworkHiddenErrorCode
    ) {
      const t = await getTranslations()
      throw new ChatbotXException(
        t("ads.errors.networkHidden"),
        err.code,
        err.httpStatusCode,
      )
    }
    throw err
  }
}
