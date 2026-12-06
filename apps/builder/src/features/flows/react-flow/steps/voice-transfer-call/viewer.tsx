"use client"

import type { VoiceTransferCallStepSchema } from "@chatbotx.io/flow-config"
import { PhoneForwardedIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepViewer } from "../base/viewer"

const VoiceTransferCallStepViewer = ({
  data,
}: {
  data: VoiceTransferCallStepSchema
}) => {
  const t = useTranslations()

  return (
    <BaseStepViewer
      icon={PhoneForwardedIcon}
      title={t("flows.actions.voiceTransferCall")}
    >
      {data.phoneNumber ? (
        <p className="truncate text-muted-foreground text-xs" dir="ltr">
          {data.phoneNumber}
        </p>
      ) : undefined}
    </BaseStepViewer>
  )
}

export default VoiceTransferCallStepViewer
