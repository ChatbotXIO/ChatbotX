"use client"

import { MessageSquareOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepViewer } from "../base/viewer"

const OptOutSmsStepViewer = () => {
  const t = useTranslations()

  return (
    <BaseStepViewer
      icon={MessageSquareOffIcon}
      title={t("flows.actions.optOutSms")}
    />
  )
}

export default OptOutSmsStepViewer
