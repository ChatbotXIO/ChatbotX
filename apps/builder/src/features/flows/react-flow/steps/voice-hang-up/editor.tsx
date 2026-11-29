"use client"

import { PhoneOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepEditor } from "../base/editor"

const VoiceHangUpStepEditor = () => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={PhoneOffIcon}
      title={t("flows.actions.voiceHangUp")}
    />
  )
}

export default VoiceHangUpStepEditor
