"use client"

import { MegaphoneIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { MetaCapiEventDialog } from "@/features/meta-conversions/components/meta-capi-event-dialog"
import { AdEventChannelEditorNotice } from "../ad-event-channel-notice"
import { BaseStepEditor } from "../base/editor"

type SendMetaCapiEventEditorProps = {
  parentName: string
}

export const SendMetaCapiEventEditor = ({
  parentName,
}: SendMetaCapiEventEditorProps) => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={MegaphoneIcon}
      title={t("flows.actions.sendMetaCapiEvent")}
    >
      <div>
        <AdEventChannelEditorNotice stepType="sendMetaCapiEvent" />
        <MetaCapiEventDialog parentName={parentName} />
      </div>
    </BaseStepEditor>
  )
}
