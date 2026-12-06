"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import type { DateTimePickerProps } from "@chatbotx.io/ui/components/ui/date-picker"
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useState } from "react"
import type { ContactFilterCondition } from "../schema"
import {
  ContactFilterConditionDialog,
  getResetDraftForField,
} from "./contact-filter-condition-dialog"
import type {
  ConditionOption,
  ContactFilterConditionFormDraft,
  FieldConfig,
} from "./contact-filter-config"
import { getDefaultFilterConfig } from "./contact-filter-config"

type ContactFilterConditionFormProps = {
  onAdd: (data: ContactFilterCondition) => void
  configs: FieldConfig[]
  conditionOptions: ConditionOption[]
  enableVariables?: boolean
  hourCycle?: DateTimePickerProps["hourCycle"]
}

export const ContactFilterConditionForm = ({
  onAdd,
  configs,
  conditionOptions,
  enableVariables = false,
  hourCycle,
}: ContactFilterConditionFormProps) => {
  const t = useTranslations()
  const [open, setOpen] = useState(false)

  const getInitialDraft = useCallback((): ContactFilterConditionFormDraft => {
    const defaultConfig = getDefaultFilterConfig(configs)
    const resetDraft = getResetDraftForField(defaultConfig, conditionOptions)

    return {
      field: defaultConfig?.name ?? "",
      ...resetDraft,
    }
  }, [configs, conditionOptions])

  const title = t("actions.addFeature", {
    feature: t("fields.condition.label"),
  })

  return (
    <>
      <Button
        className="h-12 w-full justify-center rounded-md border border-dashed bg-background/60 text-muted-foreground hover:bg-primary/5 hover:text-primary"
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="ghost"
      >
        <PlusIcon size={16} />
        {title}
      </Button>

      <ContactFilterConditionDialog
        conditionOptions={conditionOptions}
        configs={configs}
        enableVariables={enableVariables}
        hourCycle={hourCycle}
        initialDraft={getInitialDraft()}
        key={String(open)}
        onOpenChange={setOpen}
        onSubmit={onAdd}
        open={open}
        title={title}
      />
    </>
  )
}
