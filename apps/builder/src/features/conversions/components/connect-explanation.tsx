"use client"

import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { useTranslations } from "next-intl"

const confirmationKey = {
  messenger: "conversions.connect.confirmationFacebook",
  instagram: "conversions.connect.confirmationFacebook",
  whatsapp: "conversions.connect.confirmationWhatsapp",
} as const satisfies Record<MetaCapiChannel, string>

/**
 * The one explanation of "Connect" shown wherever a destination can be connected
 * (the setup wizard, the Overview list, the Add destination dialog): what it does,
 * which confirmation follows, and that nothing already set up is lost. Without a
 * channel (a list that mixes channels) it names both confirmations.
 */
export function ConnectExplanation({
  channel = null,
}: {
  channel?: MetaCapiChannel | null
}) {
  const t = useTranslations()
  return (
    <p className="text-muted-foreground text-sm">
      {t("conversions.connect.what")}{" "}
      {t(
        channel
          ? confirmationKey[channel]
          : "conversions.connect.confirmationAny",
      )}
    </p>
  )
}
