"use client"

import { MessageSquareTextIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepViewer } from "../base/viewer"

const OptInSmsStepViewer = () => {
  const t = useTranslations()

  return (
    <BaseStepViewer
      icon={MessageSquareTextIcon}
      title={t("flows.actions.optInSms")}
    />
  )
}

export default OptInSmsStepViewer
