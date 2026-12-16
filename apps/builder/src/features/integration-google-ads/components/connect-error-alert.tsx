"use client"

import type { ConnectErrorQueryCode } from "@chatbotx.io/utils/connection"
import { useTranslations } from "next-intl"
import { ConnectErrorAlert as SharedConnectErrorAlert } from "@/components/connect-error-alert"
import { connectErrorKey } from "../lib/status"

type ConnectErrorAlertProps = {
  /** Why the connect attempt that just returned to this page did not finish. */
  code: ConnectErrorQueryCode
}

/** Explicit, translated reason a Google Ads connect failed, that can be dismissed (the Connect button on the page retries). */
export const ConnectErrorAlert = ({ code }: ConnectErrorAlertProps) => {
  const t = useTranslations()
  return (
    <SharedConnectErrorAlert
      dismissLabel={t("googleAds.picker.dismiss")}
      message={t(connectErrorKey[code])}
      title={t("googleAds.picker.connectErrorTitle")}
    />
  )
}
