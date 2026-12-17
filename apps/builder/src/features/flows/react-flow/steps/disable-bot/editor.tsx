"use client"

import { UserIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BotPauseDurationFormField } from "@/features/conversations/components/bot-pause-duration-form-field"
import { BaseStepEditor } from "../base/editor"

const DisableBotStepEditor = ({ parentName }: { parentName: string }) => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={UserIcon}
      title={t("flows.actions.transferConversationToHuman")}
    >
      <BotPauseDurationFormField name={`${parentName}.botPauseDuration`} />
    </BaseStepEditor>
  )
}

export default DisableBotStepEditor
