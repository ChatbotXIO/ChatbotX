"use client"

import { MessageSquareOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepEditor } from "../base/editor"

const OptOutSmsStepEditor = () => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={MessageSquareOffIcon}
      title={t("flows.actions.optOutSms")}
    />
  )
}

export default OptOutSmsStepEditor
