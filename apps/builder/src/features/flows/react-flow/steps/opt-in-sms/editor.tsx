"use client"

import { MessageSquareTextIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepEditor } from "../base/editor"

const OptInSmsStepEditor = () => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={MessageSquareTextIcon}
      title={t("flows.actions.optInSms")}
    >
      <p className="text-muted-foreground text-xs">
        {t("flows.actions.optInSmsHint")}
      </p>
    </BaseStepEditor>
  )
}

export default OptInSmsStepEditor
