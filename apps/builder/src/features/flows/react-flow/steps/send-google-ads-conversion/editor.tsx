"use client"

import { MegaphoneIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { GoogleAdsConversionFields } from "@/features/integration-google-ads/components/google-ads-conversion-fields"
import { AdEventChannelEditorNotice } from "../ad-event-channel-notice"
import { BaseStepEditor } from "../base/editor"

type SendGoogleAdsConversionEditorProps = {
  parentName: string
}

export const SendGoogleAdsConversionEditor = ({
  parentName,
}: SendGoogleAdsConversionEditorProps) => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={MegaphoneIcon}
      title={t("flows.actions.sendGoogleAdsConversion")}
    >
      <div>
        <AdEventChannelEditorNotice stepType="sendGoogleAdsConversion" />
        <GoogleAdsConversionFields parentName={parentName} />
      </div>
    </BaseStepEditor>
  )
}
