"use client"

import { PhoneForwardedIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { BaseStepEditor } from "../base/editor"
import { PhoneNumberField } from "../call-phone-number/phone-number-field"

type VoiceTransferCallStepEditorProps = {
  parentName: string
}

const VoiceTransferCallStepEditor = ({
  parentName,
}: VoiceTransferCallStepEditorProps) => {
  const t = useTranslations()

  return (
    <BaseStepEditor
      icon={PhoneForwardedIcon}
      title={t("flows.actions.voiceTransferCall")}
    >
      <div className="flex flex-col gap-2">
        <PhoneNumberField
          label={t("fields.phoneNumber.label")}
          name={`${parentName}.phoneNumber`}
        />
        <p className="text-muted-foreground text-sm">
          {t("flows.actions.voiceTransferCallHint")}
        </p>
      </div>
    </BaseStepEditor>
  )
}

export default VoiceTransferCallStepEditor
