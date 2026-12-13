"use client"

import Link from "next/link"
import { useTranslations } from "next-intl"
import { SettingsSection } from "./settings-section"

/** Inbox orders are switched on with the other ad platforms, in the store settings. */
export const OrderReportingLink = ({
  workspaceId,
}: {
  workspaceId: string
}) => {
  const t = useTranslations("googleAds.orderPurchase")
  return (
    <SettingsSection description={t("description")} title={t("title")}>
      <Link
        className="text-primary text-sm underline"
        href={`/space/${workspaceId}/ecommerce-settings/adSignals`}
      >
        {t("openAdSignals")}
      </Link>
    </SettingsSection>
  )
}
