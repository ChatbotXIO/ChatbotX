"use client"

import { WHATSAPP_APP_WEBHOOK_FIELDS } from "@chatbotx.io/integration-whatsapp/api/app-subscriptions"
import { WebhookSetupValues } from "@/features/channel-connect/components/manual-token-connect/webhook-setup-values"
import { useBrandedTranslator } from "@/features/channel-connect/hooks/use-manual-token-messages"
import type { listManualWhatsappWebhookSetups } from "../queries"

export type ManualWhatsappWebhook = Awaited<
  ReturnType<typeof listManualWhatsappWebhookSetups>
>[string]

const SUBSCRIBE_FIELDS = Object.values(WHATSAPP_APP_WEBHOOK_FIELDS)

/** A manually connected number's webhook values to copy again: nothing for any other number. */
export function WhatsappManualWebhook({
  setup,
}: {
  setup: ManualWhatsappWebhook | undefined
}) {
  const t = useBrandedTranslator()

  if (!(setup?.webhookUrl && setup.verifyToken)) {
    return null
  }
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-sm">
        {t("whatsapp.manualWebhook.title")}
      </h3>
      <WebhookSetupValues
        callbackUrl={setup.webhookUrl}
        fields={SUBSCRIBE_FIELDS}
        hint={t("whatsapp.manualOnboarding.description")}
        labels={{
          callbackUrl: t("whatsapp.manualOnboarding.webhookUrl"),
          verifyToken: t("whatsapp.manualOnboarding.verifyToken"),
          subscribeFields: t("whatsapp.manualWebhook.subscribeFields"),
        }}
        unsignedNotice={
          setup.hasAppSecret
            ? undefined
            : t("whatsapp.manualWebhook.unsignedNotice")
        }
        verifyToken={setup.verifyToken}
      />
    </section>
  )
}
