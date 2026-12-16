"use client"

import { CONNECT_ERROR_QUERY_PARAM } from "@chatbotx.io/utils/connection"
import { useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { ConnectErrorAlert } from "@/components/connect-error-alert"
import { parseConnectErrorParam } from "@/lib/connect-error-param"
import { adsConnectErrorKey } from "../lib/connect-error-key"

/**
 * Translated reason a Meta Ads connect that just returned to this page did not
 * finish (`?connect_error=`); nothing for a missing or unknown code.
 */
export const AdsConnectErrorAlert = () => {
  const t = useTranslations()
  const code = parseConnectErrorParam(
    useSearchParams()?.get(CONNECT_ERROR_QUERY_PARAM) ?? undefined,
  )
  if (!code) {
    return null
  }
  return (
    <ConnectErrorAlert
      dismissLabel={t("facebookAds.connectError.dismiss")}
      message={t(adsConnectErrorKey[code])}
      title={t("facebookAds.connectError.title")}
    />
  )
}
