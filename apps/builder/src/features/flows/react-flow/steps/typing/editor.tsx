"use client"

import {
  TYPING_STEP_MAX_SECONDS,
  TYPING_STEP_MIN_SECONDS,
} from "@chatbotx.io/flow-config"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { useTranslations } from "next-intl"

type TypingStepEditorProps = {
  parentName: string
}

export default function TypingStepEditor(props: TypingStepEditorProps) {
  const { parentName } = props
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-3">
      <InputNumberField
        description={t("flows.fields.typingSecondsDescription")}
        label={t("flows.fields.typingSecondsLabel")}
        max={TYPING_STEP_MAX_SECONDS}
        min={TYPING_STEP_MIN_SECONDS}
        name={`${parentName}.seconds`}
        required
        stepper={1}
      />
    </div>
  )
}
