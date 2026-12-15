"use client"

import { tiktokFlowEventNameValues } from "@chatbotx.io/flow-config"
import { MegaphoneIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { GoogleAdsSelectField } from "@/features/integration-google-ads/components/google-ads-select-field"
import { GoogleAdsTemplateField } from "@/features/integration-google-ads/components/google-ads-template-field"
import { useWorkspaceId } from "@/hooks/routing"
import { AdEventChannelEditorNotice } from "../ad-event-channel-notice"
import { BaseStepEditor } from "../base/editor"

type SendTiktokEventEditorProps = {
  parentName: string
}

/** Flow step "Send TikTok event": the event, an optional value and an order id. */
export const SendTiktokEventEditor = ({
  parentName,
}: SendTiktokEventEditorProps) => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const fieldName = (name: string) => `${parentName}.${name}`
  const eventOptions = tiktokFlowEventNameValues.map((eventName) => ({
    value: eventName,
    label: eventName,
  }))

  return (
    <BaseStepEditor
      icon={MegaphoneIcon}
      title={t("flows.actions.sendTiktokEvent")}
    >
      <div className="flex flex-col gap-4">
        <AdEventChannelEditorNotice stepType="sendTiktokEvent" />
        <p className="text-muted-foreground text-xs">
          {t("flows.sendTiktokEvent.description")}{" "}
          <Link
            className="text-primary underline"
            href={`/space/${workspaceId}/settings/integrations/tiktok-events`}
          >
            {t("flows.sendTiktokEvent.connectLink")}
          </Link>
        </p>
        <GoogleAdsSelectField
          ariaLabel={t("flows.sendTiktokEvent.eventName")}
          name={fieldName("eventName")}
          options={eventOptions}
          placeholder={t("flows.sendTiktokEvent.eventName")}
        />
        <div className="@container">
          <div className="grid @sm:grid-cols-[minmax(0,1fr)_8rem] grid-cols-1 gap-3">
            <GoogleAdsTemplateField
              label={t("metaConversions.fields.value")}
              name={fieldName("value")}
              placeholder="49.90"
            />
            <GoogleAdsTemplateField
              label={t("metaConversions.fields.currency")}
              name={fieldName("currency")}
              placeholder="VND"
            />
          </div>
        </div>
        <GoogleAdsTemplateField
          description={t("flows.sendTiktokEvent.orderIdHint")}
          label={t("flows.sendTiktokEvent.orderId")}
          name={fieldName("orderId")}
          placeholder="{{order_number}}"
        />
      </div>
    </BaseStepEditor>
  )
}
