"use client"

import { PhoneOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepViewer } from "../base/viewer"

const VoiceHangUpStepViewer = () => {
  const t = useTranslations()

  return (
    <BaseStepViewer
      icon={PhoneOffIcon}
      title={t("flows.actions.voiceHangUp")}
    />
  )
}

export default VoiceHangUpStepViewer
